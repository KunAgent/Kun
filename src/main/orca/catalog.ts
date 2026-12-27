import { createHash } from 'node:crypto'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createGunzip } from 'node:zlib'
import { extract } from 'tar-stream'
import { z } from 'zod'
import type { OrcaListing } from '../../shared/orca'

const MiB = 1024 ** 2
export const maxPackageBytes = 50 * MiB
const sources = {
  official: ['orca-plugins', 'orca-plugins'],
  community: ['orca-community-plugins', 'orca-community-mirror']
} as const
export type OrcaRelease = OrcaListing & {
  tier: keyof typeof sources
  commit: string
  contentHash: string
  sourcePath?: string
}
export const execution = z.enum(['data', 'declarative', 'sandboxed-ui', 'trusted-worker'])
export const slug = z
  .string()
  .max(64)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  .refine((s) => !['constructor', 'prototype'].includes(s))
export const display = z
  .string()
  .trim()
  .min(1)
  .max(256)
  .refine((s) => !/[\p{Cc}\p{Cf}]/u.test(s))
const commit = z.string().regex(/^[a-f0-9]{40}$/)
const releaseSchema = z.object({
  version: display,
  commit,
  contentHash: z.string().regex(/^[a-f0-9]{64}$/),
  execution,
  minimumOrca: display.regex(/^\d+\.\d+\.\d+$/).optional(),
  capabilities: z.array(display).max(32).optional(),
  license: display.optional(),
  name: display.optional(),
  contributes: z
    .array(z.object({ kind: display }))
    .max(4096)
    .optional()
})
const entrySchema = z.object({
  id: display,
  description: z.string().max(8192).optional(),
  source: z.object({ kind: z.literal('git'), url: z.string(), path: z.string().optional() }),
  releases: z.array(z.unknown()).min(1)
})

export function checkPath(path: string): string {
  const parts = path.split('/')
  if (
    !path ||
    Buffer.byteLength(path) > 1024 ||
    parts.length > 48 ||
    parts.some(
      (part) =>
        !part ||
        /[. ]$|[<>:"|?*\\\p{Cc}\p{Cf}\ufffd]/u.test(part) ||
        /^(?:\.git|con|nul|aux|prn|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part) ||
        /\.asar$/i.test(part)
    )
  )
    throw Error('Unsafe Orca package path')
  return path
}

// Orca walks directories depth first and sorts each directory separately. Lengths are UTF-8 bytes.
export function orcaContentHash(files: Map<string, Buffer>): string {
  const seen = new Map<string, string>()
  let bytes = 0
  const sorted = [...files]
    .map(([path, data]) => {
      const parts = checkPath(path).split('/')
      let part = ''
      for (const [index, segment] of parts.entries()) {
        part = part ? `${part}/${segment}` : segment
        const key = part.normalize('NFC').toUpperCase()
        const value = index === parts.length - 1 ? part : part + '/'
        if (seen.has(key) && seen.get(key) !== value) throw Error('Conflicting Orca paths')
        seen.set(key, value)
      }
      bytes += data.length
      if (seen.size > 2000 || bytes > maxPackageBytes) throw Error('Orca package too large')
      return { path, data, parts }
    })
    .sort((a, b) => {
      for (let i = 0; i < a.parts.length; i++) {
        if (a.parts[i] !== b.parts[i]) return a.parts[i] < b.parts[i] ? -1 : 1
      }
      return 0
    })
  const hash = createHash('sha256').update('orca-plugin-tree-v1\0')
  for (const { path, data } of sorted) {
    for (const frame of [Buffer.from(path), data]) {
      const size = Buffer.alloc(8)
      size.writeBigUInt64BE(BigInt(frame.length))
      hash.update(size).update(frame)
    }
  }
  return hash.digest('hex')
}

async function response(url: string) {
  const result = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(60000) })
  if (!result.ok || !result.body) throw Error(`Orca download HTTP ${result.status}`)
  return Readable.fromWeb(result.body as Parameters<typeof Readable.fromWeb>[0])
}
function bounded(limit: number) {
  return new Transform({
    transform(chunk, _encoding, done) {
      limit -= chunk.length
      done(limit < 0 ? Error('Orca download exceeds limit') : null, chunk)
    }
  })
}

export function readCatalog(input: unknown, tier: keyof typeof sources) {
  const { plugins } = z
    .object({ catalogVersion: z.literal(2), owner: z.literal('stablyai'), plugins: z.array(z.unknown()).max(20000) })
    .parse(input)
  const entries: OrcaRelease[] = []
  for (const value of plugins) {
    const entry = entrySchema.safeParse(value)
    if (!entry.success) continue
    const { id, source, description, releases } = entry.data
    const parts = id.split('.')
    if (parts.length !== 2 || !parts.every((p) => slug.safeParse(p).success)) continue
    if ((tier === 'official') !== (parts[0] === 'stablyai')) continue
    const parsed = releaseSchema.safeParse(releases[0])
    if (!parsed.success) continue
    const {
      version,
      contentHash,
      execution: profile,
      name,
      contributes,
      commit,
      minimumOrca,
      capabilities,
      license
    } = parsed.data
    const blocked = source.url !== `https://github.com/stablyai/${sources[tier][1]}.git`
    if (source.path !== undefined) {
      try {
        checkPath(source.path)
      } catch {
        continue
      }
    }
    entries.push({
      id,
      name: name ?? id,
      tier,
      description: description ?? '',
      version,
      contentHash,
      execution: profile,
      commit,
      minimumOrca,
      capabilities,
      license,
      kinds: [...new Set(contributes?.map((c) => c.kind))],
      sourcePath: source.path,
      blocked,
      issues: blocked ? [{ zh: '不支持的下载源', en: 'Unsupported source' }] : []
    })
  }
  return { entries, skipped: plugins.length - entries.length }
}
export async function fetchOrcaCatalog() {
  const releases: OrcaRelease[] = []
  const warnings: string[] = []
  const ids = new Set<string>()
  const duplicates = new Set<string>()
  let failedSources = 0
  await Promise.all(
    (['official', 'community'] as const).map(async (tier) => {
      try {
        const stream = await response(
          `https://raw.githubusercontent.com/stablyai/${sources[tier][0]}/main/orca-catalog.json`
        )
        const data = await pipeline(stream, bounded(24 * MiB), async (chunks) => {
          const parts: Buffer[] = []
          for await (const chunk of chunks) parts.push(chunk)
          return JSON.parse(Buffer.concat(parts).toString()) as unknown
        })
        const { entries, skipped } = readCatalog(data, tier)
        if (skipped) warnings.push(`${tier}: ${skipped} invalid entries skipped / 条记录未通过校验`)
        for (const release of entries) {
          if (ids.has(release.id)) {
            duplicates.add(release.id)
            warnings.push(`Duplicate: ${release.id}`)
            continue
          }
          releases.push(release)
          ids.add(release.id)
        }
      } catch (error) {
        failedSources++
        warnings.push(`${tier}: ${String(error).slice(0, 300)}`)
      }
    })
  )
  // Keep the last usable snapshot in the service when neither index could be read.
  if (failedSources === 2) throw Error(warnings.join('\n'))
  return {
    releases: releases.filter((r) => !duplicates.has(r.id)).sort((a, b) => b.tier.localeCompare(a.tier)),
    warnings
  }
}

export async function downloadOrcaRelease(release: OrcaRelease): Promise<Map<string, Buffer>> {
  if (release.blocked) throw Error('Blocked Orca release')
  const repo = sources[release.tier][1]
  const ref = commit.parse(release.commit)
  const prefix = `${repo}-${ref}/` + (release.sourcePath ? `${checkPath(release.sourcePath)}/` : '')
  const files = new Map<string, Buffer>()
  const unpack = extract()
  let count = 0,
    bytes = 0
  unpack.on('entry', (header, stream, next) => {
    if (++count > 50000) return next(Error('Too many archive entries'))
    if (!header.name.startsWith(prefix) || header.type === 'directory') {
      stream.on('end', next)
      stream.resume()
      return
    }
    const path = header.name.slice(prefix.length)
    try {
      checkPath(path)
    } catch {
      return next(Error('Unsafe Orca archive'))
    }
    bytes += header.size ?? 0
    if (header.type !== 'file' || bytes > maxPackageBytes || files.size >= 2000 || files.has(path))
      return next(Error('Invalid Orca file or size'))
    const chunks: Buffer[] = []
    stream.on('data', (chunk) => {
      if (Buffer.isBuffer(chunk)) chunks.push(chunk)
      else unpack.destroy(Error('Invalid tar chunk'))
    })
    stream.on('end', () => {
      files.set(path, Buffer.concat(chunks))
      next()
    })
  })
  await pipeline(
    await response(`https://codeload.github.com/stablyai/${repo}/tar.gz/${ref}`),
    bounded(128 * MiB),
    createGunzip(),
    bounded(384 * MiB),
    unpack
  )
  if (!files.has('orca-plugin.json') || orcaContentHash(files) !== release.contentHash)
    throw Error('Orca package integrity check failed / 内容校验失败')
  return files
}
