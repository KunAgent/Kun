import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createGunzip } from 'node:zlib'
import { extract } from 'tar-stream'
import { parseDocument } from 'yaml'
import { valid, validRange, satisfies } from 'semver'
import { z } from 'zod'
import type { DshRelease, DshResource } from '../../shared/dsh-market'
import { DEEPSEEK_HARNESS_MIN_VERSION as baseline } from '../../../kun/src/harness/deepseek-harness-definition'
import { checkPath } from '../orca/catalog'

// Never extract package files onto disk or import their modules.
export async function unpack(bytes: Buffer, prefix: string) {
  const tar = extract(),
    files = new Map<string, Buffer>()
  let remaining = 48 * 1024 * 1024,
    count = 0
  tar.on('entry', (header, stream, next) => {
    stream.on('error', (error) => tar.destroy(error as Error))
    try {
      if (++count > 5000) throw Error('Too many files')
      if (header.type === 'directory' || !header.name.startsWith(prefix)) {
        stream.on('end', () => next()).resume()
        return
      }
      const path = checkPath(header.name.slice(prefix.length))
      if (header.type !== 'file' || files.has(path)) throw Error('Link or duplicate file')
      const chunks: Buffer[] = []
      stream
        .on('data', (chunk) => {
          if (Buffer.isBuffer(chunk)) chunks.push(chunk)
        })
        .on('end', () => {
          files.set(path, Buffer.concat(chunks))
          next()
        })
    } catch (e) {
      next(e as Error)
    }
  })
  await pipeline(
    Readable.from([bytes]),
    createGunzip(),
    new Transform({
      transform(chunk, _, done) {
        remaining -= chunk.length
        done(remaining < 0 ? Error('Archive too large') : null, chunk)
      }
    }),
    tar
  )
  return files
}
const record = z.record(z.string(), z.unknown())
const deps = z.record(z.string().max(214), z.string().max(256)).optional()
const manifest = z.object({
  name: z.string(),
  version: z.string(),
  engines: deps,
  dependencies: deps,
  peerDependencies: deps,
  optionalDependencies: deps,
  scripts: record.optional(),
  dsh: z.object({ bundle: z.object({ patch: z.string().max(512) }), client: record.optional() })
})
function yaml(text: string): unknown {
  const doc = parseDocument(text, { schema: 'core', uniqueKeys: true, strict: true })
  if (doc.errors.length || doc.warnings.length) throw Error('Invalid YAML')
  return doc.toJS({ maxAliasCount: 0 })
}
function read(files: Map<string, Buffer>, path: string) {
  const file = files.get(path)
  if (!file || file.length > 256 * 1024) throw Error(`Missing or oversized ${path}`)
  return new TextDecoder('utf-8', { fatal: true }).decode(file)
}
const idPattern = /^[a-z0-9][a-z0-9_-]{0,62}$/
const mcp = z.union([
  z.strictObject({
    url: z.string().max(1024),
    type: z.literal('http').optional(),
    transport: z.literal('streamable-http').optional()
  }),
  z.strictObject({ command: z.literal('npx'), args: z.array(z.string().max(256)).min(1).max(2) })
])
async function serverConfig(raw: unknown) {
  const server = mcp.parse(raw)
  if ('url' in server) {
    const url = new URL(server.url)
    if (
      url.search ||
      url.hash ||
      url.username ||
      url.password ||
      url.protocol !== 'https:' ||
      url.port ||
      !url.hostname.includes('.')
    )
      throw Error('Unsupported URL')
    return { url: url.href }
  }
  const args = server.args,
    spec = args[args.length - 1]
  const at = spec.lastIndexOf('@')
  if (
    (args.length === 2 && args[0] !== '-y') ||
    at < 1 ||
    !/^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/.test(spec.slice(0, at)) ||
    valid(spec.slice(at + 1)) !== spec.slice(at + 1)
  )
    throw Error('Expected pinned npx spec')
  return { command: 'npx' as const, args }
}
export async function inspectBundle(item: DshRelease, files: Map<string, Buffer>) {
  const pkg = manifest.parse(JSON.parse(read(files, 'package.json')))
  if (pkg.name !== item.name || pkg.version !== item.version) throw Error('Package identity mismatch')
  if (item.engine && pkg.engines?.dsh !== item.engine) throw Error('DSH engine mismatch')
  const path = checkPath(pkg.dsh.bundle.patch.replace(/^\.\//, ''))
  if (!/\.ya?ml$/i.test(path)) throw Error('Expected a YAML patch')
  const rows = z
    .array(record)
    .max(512)
    .parse(yaml(read(files, path)))
  const resources: DshResource[] = [],
    requirements: string[] = [],
    dependencies: string[] = [],
    plugins: string[] = [],
    issues: string[] = []
  const candidates: { path: string; value: unknown }[] = []
  function visit(row: Record<string, unknown>, depth: number) {
    if (depth > 10 || plugins.length > 512) throw Error('Patch too complex')
    if (typeof row.name === 'string' || typeof row.id === 'string')
      plugins.push(String(row.name ?? row.id).slice(0, 160))
    const config = record.safeParse(row.config)
    if (config.success && config.data.mcpServers) candidates.push({ path, value: config.data.mcpServers })
    if (Array.isArray(row.insert)) for (const child of row.insert) visit(record.parse(child), depth + 1)
  }
  for (const row of rows) visit(row, 0)
  if (pkg.dsh.client) issues.push('DSH Web UI · 依赖 DSH 客户端')
  if (['preinstall', 'install', 'postinstall', 'prepare'].some((key) => pkg.scripts?.[key]))
    issues.push('Lifecycle scripts ignored · 已忽略安装脚本')
  function check(key: string, range: string, current: string) {
    requirements.push(`${key} ${range}`)
    if (!satisfies(current, range)) issues.push(`${key} ${range} ≠ ${current} · 基线不满足 / incompatible baseline`)
  }
  if (pkg.engines?.dsh) check('DSH', pkg.engines.dsh, baseline)
  if (pkg.engines?.node) check('Node', pkg.engines.node, process.versions.node)
  for (const group of ['dependencies', 'optionalDependencies', 'peerDependencies'] as const)
    for (const [key, range] of Object.entries(pkg[group] ?? {})) {
      if (dependencies.length >= 500) throw Error('Too many dependencies')
      const pinned = valid(range) === range
      dependencies.push(`${group}: ${key} ${validRange(range) ? range : '[non-semver]'}${pinned ? '' : ' · unpinned'}`)
      if (!validRange(range)) issues.push(`External dependency / 非标准版本: ${key}`)
      if (!pkg.engines?.dsh && group === 'peerDependencies' && /^@deepseek-ai\/dsh(?:-|$)/.test(key))
        check(key, range, baseline)
    }
  if (!requirements.some((v) => !v.startsWith('Node '))) issues.push('No DSH range · 未声明 DSH 版本')
  let size = 0
  for (const key of files.keys()) {
    if (/(?:^|\/)(?:node_modules|examples?|fixtures?|tests?|vendor)\//i.test(key)) continue
    if (!/(?:^|\/)(?:SKILL\.md|\.?mcp\.json)$/.test(key)) continue
    size += files.get(key)!.length
    if (size > 1024 * 1024 || resources.length + candidates.length >= 64) throw Error('Too many resources')
    try {
      const text = read(files, key)
      if (key.endsWith('.json')) {
        const config = record.parse(JSON.parse(text))
        candidates.push({ path: key, value: config.mcpServers ?? config.servers })
        continue
      }
      const front = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]+)$/.exec(text)
      if (
        !front ||
        !front[2].trim() ||
        /\]\((?:\.\.?\/|scripts\/|references\/|assets\/)|\b(?:scripts|references|assets)\//i.test(text)
      )
        throw Error('Not standalone')
      const meta = z
        .object({ name: z.string().regex(idPattern), description: z.string().trim().min(1) })
        .parse(yaml(front[1]))
      resources.push({ kind: 'skill', path: key, id: meta.name, content: text })
    } catch {
      issues.push(`Skipped / 非独立或无效资源: ${key}`)
    }
  }
  let servers = 0
  for (const candidate of candidates) {
    const parsed = record.safeParse(candidate.value)
    if (!parsed.success) {
      issues.push(`Invalid MCP: ${candidate.path}`)
      continue
    }
    for (const [id, value] of Object.entries(parsed.data)) {
      if (++servers > 48) throw Error('Too many MCP servers')
      try {
        if (!idPattern.test(id) || id === 'constructor' || id === 'prototype') throw Error('Invalid ID')
        const server = await serverConfig(value)
        resources.push({ kind: 'mcp', id: `dsh-${id}`, path: candidate.path, server })
      } catch {
        issues.push(`Skipped MCP / 需手动配置: ${candidate.path} · ${id.slice(0, 64)}`)
      }
    }
  }
  return { baseline, resources, requirements, dependencies, plugins, issues }
}
