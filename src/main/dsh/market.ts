import { createHash } from 'node:crypto'
import { valid, rcompare, prerelease } from 'semver'
import { z } from 'zod'
import type { DshRelease, DshResult } from '../../shared/dsh-market'
import { download } from './network'
import { inspectBundle, unpack } from './resources'

const npm = 'https://registry.npmjs.org'
const name = z
  .string()
  .max(214)
  .regex(/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/)
const version = z
  .string()
  .max(128)
  .refine((v) => valid(v) === v)
const source = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('npm'), registry: z.string().max(512).optional() }),
  z.strictObject({
    type: z.literal('git'),
    url: z.string().max(512),
    commit: z.string().regex(/^[0-9a-f]{40}$/),
    path: z.string().max(256).optional()
  })
])
const release = z.object({
  name,
  version,
  title: z.string().max(256),
  description: z.string().max(1024),
  source,
  engine: z.string().max(256).optional()
})
const query = z.strictObject({
  op: z.literal('search'),
  query: z.string().trim().max(128),
  offset: z.number().int().min(0).max(100000),
  index: z.string().max(2048).optional(),
  locale: z.enum(['en', 'zh'])
})
const registryUrl = (id: string) => `${npm}/${id.replace('/', '%2f')}`
const page = 24
const MiB = 1024 * 1024
const json = async (url: string, max = 3 * MiB) => JSON.parse((await download(url, max)).toString('utf8')) as unknown
const record = z.record(z.string(), z.unknown())
const localized = (value: unknown, lang: string) => {
  const v = record.safeParse(value)
  const text = v.success ? (v.data[lang] ?? v.data.en ?? Object.values(v.data)[0]) : value
  return typeof text === 'string' ? text.replace(/[\p{Cc}\p{Cf}]/gu, ' ').slice(0, 1024) : ''
}
export function parseIndex(data: unknown, options: z.infer<typeof query>) {
  const { plugins } = z.object({ format: z.literal(1), plugins: z.array(z.unknown()).max(20000) }).parse(data)
  const items: DshRelease[] = []
  let skipped = 0,
    total = 0
  for (const raw of plugins) {
    const entry = record.safeParse(raw)
    if (
      !entry.success ||
      !name.safeParse(entry.data.name).success ||
      !Array.isArray(entry.data.versions) ||
      entry.data.versions.length > 500
    ) {
      skipped++
      continue
    }
    const p = entry.data
    const title = localized(p.title, options.locale).slice(0, 256) || String(p.name),
      description = localized(p.description, options.locale)
    if (
      !`${p.name} ${title} ${description} ${localized(p.author, options.locale)}`
        .toLowerCase()
        .includes(options.query.toLowerCase())
    )
      continue
    const releases: DshRelease[] = []
    for (const v of entry.data.versions) {
      const parsed = release.safeParse({
        name: p.name,
        title,
        description,
        version: v?.version,
        source: v?.source,
        engine: v?.engines?.dsh
      })
      if (parsed.success) releases.push(parsed.data)
      else skipped++
    }
    releases.sort(
      (a, b) => Number(!!prerelease(a.version)) - Number(!!prerelease(b.version)) || rcompare(a.version, b.version)
    )
    for (const item of releases) {
      if (total++ >= options.offset && items.length < page) items.push(item)
    }
  }
  return { items, total, skipped }
}
export function originOf(item: DshRelease) {
  const s = item.source
  if (s.type === 'npm') {
    if (s.registry !== undefined && ![npm, npm + '/'].includes(s.registry))
      throw Error('Only registry.npmjs.org is supported')
    return `${registryUrl(item.name)}/${item.version}`
  }
  const repo = /^https:\/\/github\.com\/([a-z0-9_-]+)\/([a-z0-9_.-]+?)(?:\.git)?$/i.exec(s.url)
  if (
    !repo ||
    /^\.+$/.test(repo[2]) ||
    (s.path && s.path.split('/').some((x) => !x || /^\.+$/.test(x) || !/^[\w.-]+$/.test(x)))
  )
    throw Error('Expected a pinned public GitHub repository and safe subdirectory')
  return `https://codeload.github.com/${repo[1]}/${repo[2]}/tar.gz/${s.commit}`
}
export async function dshMarket(payload: unknown): Promise<DshResult> {
  const req = z.discriminatedUnion('op', [query, z.strictObject({ op: z.literal('inspect'), release })]).parse(payload)
  if (req.op === 'search') {
    if (req.index) return parseIndex(await json(req.index, 12 * MiB), req)
    const params = new URLSearchParams({
      text: `keywords:dsh-plugin ${req.query}`,
      from: String(req.offset),
      size: String(page)
    })
    const result = z
      .object({ total: z.number().int().nonnegative(), objects: z.array(z.object({ package: record })).max(page) })
      .parse(await json(`${npm}/-/v1/search?${params}`))
    const items = result.objects.flatMap(({ package: p }) => {
      const parsed = release.safeParse({
        name: p.name,
        title: p.name,
        description: localized(p.description, req.locale),
        version: p.version,
        source: { type: 'npm' }
      })
      return parsed.success ? [parsed.data] : []
    })
    return { items, total: result.total, skipped: result.objects.length - items.length }
  }
  const item = req.release
  let origin = originOf(item)
  let integrity: string
  let prefix: string
  if (item.source.type === 'npm') {
    const metadata = z
      .object({
        name,
        version,
        dist: z.object({ integrity: z.string().regex(/^sha512-[A-Za-z0-9+/]{86}==$/), tarball: z.string() })
      })
      .parse(await json(origin))
    const url = new URL(metadata.dist.tarball)
    if (
      metadata.name !== item.name ||
      metadata.version !== item.version ||
      url.origin !== npm ||
      decodeURIComponent(url.pathname) !== `/${item.name}/-/${item.name.split('/').pop()}-${item.version}.tgz` ||
      url.search
    )
      throw Error('Registry identity mismatch')
    origin = url.href
    integrity = metadata.dist.integrity
    prefix = 'package/'
  } else {
    integrity = item.source.commit
    prefix = `${origin.split('/')[4]}-${integrity}/` + (item.source.path ? item.source.path + '/' : '')
  }
  const bytes = await download(origin, 16 * MiB)
  if (item.source.type === 'npm' && `sha512-${createHash('sha512').update(bytes).digest('base64')}` !== integrity)
    throw Error('npm integrity mismatch')
  const files = await unpack(bytes, prefix)
  return { report: { origin, integrity, ...(await inspectBundle(item, files)) } }
}
