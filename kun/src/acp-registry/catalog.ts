import { createHash } from 'node:crypto'
import { z } from 'zod'
import {
  RegistryId, RegistryVersion, type RegistryIndex, type RegistryAgent, type RegistryOption
} from '../contracts/acp-registry.js'

// Stable v1 subset: https://github.com/agentclientprotocol/registry/blob/main/agent.schema.json
const text = z.string().trim().min(1).refine(value => !/[\p{Cc}\p{Cf}]/u.test(value))
const link = z.string().max(1024).url().refine(value => {
  const url = URL.parse(value)
  return url?.protocol === 'https:' && !url.username && !url.password && !/[\s\p{Cc}\p{Cf}]/u.test(value)
})
const common = {
  args: z.array(z.string().max(1024)).max(32).default([]),
  env: z.record(z.string(), z.string()).optional()
}
const pkg = z.object({ ...common, package: z.string().min(1).max(214) }).strict()
const binary = z.object({
  ...common, archive: z.string().max(1024), cmd: z.string().max(256), sha256: z.string().max(128).optional()
}).strict()
const manifest = z.object({
  id: RegistryId, name: text.max(64), version: RegistryVersion, description: text.max(2048),
  repository: link.optional(), license_url: link.optional(),
  distribution: z.object({
    binary: z.record(z.string().regex(/^(?:(?:darwin|windows)-(?:aarch64|x86_64)|linux-(?:aarch64|x86_64)(?:-musl)?)$/), z.unknown()).optional(),
    npx: z.unknown().optional(), uvx: z.unknown().optional()
  }).strict()
}).refine(entry => entry.id === 'dimcode' || entry.license_url)
const index = z.object({ version: z.string().regex(/^1\.\d+\.\d+$/), agents: z.array(z.unknown()).max(512) }).strict()

export function registryPlatform(os: string = process.platform, arch: string = process.arch, musl?: boolean): string {
  const cpu = arch === 'arm64' ? 'aarch64' : arch === 'x64' ? 'x86_64' : arch
  if (os === 'linux' && musl === undefined) {
    const report = process.report.getReport() as { header?: { glibcVersionRuntime?: string } }
    musl = !report.header?.glibcVersionRuntime
  }
  return `${os === 'win32' ? 'windows' : os}-${cpu}${os === 'linux' && musl ? '-musl' : ''}`
}

export function sha256(bytes: Buffer | string): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function safeLaunch(value: z.infer<typeof pkg> | z.infer<typeof binary>): boolean {
  // Do not let registry metadata set loader/credential variables, pass paths or supply shell syntax.
  return !Object.keys(value.env ?? {}).length && value.args.length <= 20 &&
    value.args.every(arg => /^[a-zA-Z0-9_=-][a-zA-Z0-9_.=-]{0,127}$/.test(arg) && !arg.includes('..'))
}

function packageOption(kind: 'npx' | 'uvx', raw: unknown, version: string): RegistryOption {
  const parsed = pkg.safeParse(raw)
  const invalid: RegistryOption = { kind, source: '', command: kind, args: [], unsupported: 'pin' }
  if (!parsed.success) return invalid
  const { package: source, args } = parsed.data
  const match = kind === 'npx'
    ? /^((?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*)@([\d.]+)$/.exec(source)
    : /^([a-zA-Z0-9](?:[a-zA-Z0-9._-]*[a-zA-Z0-9])?)(?:==|@)([\d.]+)$/.exec(source)
  if (!match || source.includes('..') || match[2] !== version) return { ...invalid, source }
  if (!safeLaunch(parsed.data)) return { ...invalid, source, unsupported: 'launch' }
  // These are argv arrays, never a shell command. Resolution is deferred to the explicit handshake.
  const prefix = kind === 'npx'
    ? ['--yes', '--ignore-scripts', '--registry=https://registry.npmjs.org/', '--', source]
    : ['--no-config', '--isolated', '--default-index', 'https://pypi.org/simple', '--from', `${match[1]}==${version}`, match[1]]
  return { kind, source, command: kind, args: [...prefix, ...args] }
}

function binaryOption(raw: unknown, repository: string | undefined, platform: string): RegistryOption {
  const parsed = binary.safeParse(raw)
  if (!parsed.success) return { kind: 'binary', source: '', command: '', args: [], unsupported: raw === undefined ? 'platform' : 'format' }
  const { archive: source, cmd, args, sha256 } = parsed.data
  const command = cmd.replace(/^\.\//, '')
  const result: RegistryOption = { kind: 'binary', source, command, args, sha256: sha256?.toLowerCase() }
  const repo = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/?$/.exec(repository ?? '')?.[1]
  const asset = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/releases\/download\/[\w.-]+\/[\w.-]+$/.exec(source)
  if (!asset || !repo || repo !== asset[1] || new URL(source).href !== source) result.unsupported = 'source'
  else if (!sha256 || !/^[a-fA-F0-9]{64}$/.test(sha256)) result.unsupported = 'digest'
  else if (!/\.(?:zip|tgz|tar\.gz)$/.test(source)) result.unsupported = 'format'
  else if (!safeLaunch(parsed.data) || !/^[a-zA-Z0-9_][\w.-]*$/.test(command) || command.includes('..') ||
    (platform.startsWith('windows-') && !command.endsWith('.exe'))) result.unsupported = 'launch'
  return result
}

export function parseRegistry(input: unknown, platform = registryPlatform()): RegistryIndex {
  const agents: RegistryAgent[] = []
  const seen = new Set<string>()
  for (const raw of index.parse(input).agents) {
    const parsed = manifest.safeParse(raw)
    if (!parsed.success) continue
    const { id, name, description, version, repository, license_url: licenseUrl, distribution } = parsed.data
    if (seen.has(id)) throw new Error('Duplicate ACP Registry id')
    seen.add(id)
    const options: RegistryOption[] = []
    if (distribution.binary) options.push(binaryOption(distribution.binary[platform], repository, platform))
    for (const kind of ['npx', 'uvx'] as const) {
      if (distribution[kind] !== undefined) options.push(packageOption(kind, distribution[kind], version))
    }
    if (!options.length) continue
    const targets = Object.keys(distribution.binary ?? {})
    const agent = { id, name, version, description, repository, licenseUrl, targets, options }
    agents.push({ ...agent, fingerprint: sha256(JSON.stringify({ platform, agent })) })
  }
  return { platform, agents }
}
