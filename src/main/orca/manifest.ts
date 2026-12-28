import { valid, satisfies } from 'semver'
import { z } from 'zod'
import type { OrcaInstalled, OrcaListing, OrcaTier } from '../../shared/orca'
import { checkPath, display, execution, slug } from './catalog'

// Compatibility ceiling, not a claim that Kun implements all Orca APIs at this version.
const baseline = '1.4.300'
const requiredProfile = new Map<string, number>([
  ...['themes', 'terminalThemes', 'iconThemes', 'fonts', 'syntaxes', 'languagePacks', 'newFiles'].map(
    (k) => [k, 0] as const
  ),
  ...['commands', 'keybindings', 'vmRecipes', 'statusBarItems', 'mcpServers'].map((k) => [k, 1] as const),
  ...['panels', 'customEditors', 'settings'].map((k) => [k, 2] as const),
  ...['events', 'hooks'].map((k) => [k, 3] as const)
])
const supported = new Set([
  'themes',
  'terminalThemes',
  'iconThemes',
  'commands',
  'panels',
  'statusBarItems',
  'settings',
  'events'
])
const roles = new Set(['workspace:read', 'agent:read', 'storage:own', 'settings:own', 'notifications:show'])
const unavailable = new Set([
  'workspace:write',
  'workspace:create',
  'agent:launch',
  'terminal:read',
  'terminal:send',
  'automation:read',
  'automation:write',
  'history:read',
  'appearance:write',
  'secrets:own'
])
const aliases = new Map([
  ['storage', ['storage:own']],
  ['secrets', ['secrets:own']],
  ['events:subscribe', ['workspace:read', 'agent:read']]
])
const actions = new Set(['sidebar.left.toggle', 'sidebar.right.toggle', 'workspace.openBoard'])
const identifier = display.regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]*$/)
const schema = z.strictObject({
  $schema: z.string().max(2048).optional(),
  author: z.strictObject({ name: display, url: z.string().max(2048).optional() }).optional(),
  license: display.optional(),
  homepage: z.string().max(2048).optional(),
  repository: z.string().max(2048).optional(),
  icon: display.optional(),
  cover: z.object({ path: display }).optional(),
  screenshots: z
    .array(z.object({ path: display }))
    .max(6)
    .optional(),
  manifestVersion: z.union([z.literal(1), z.literal(2)]),
  id: slug,
  publisher: slug.optional(),
  name: display,
  version: display.refine((v) => Boolean(valid(v))),
  engines: z.strictObject({ orca: display.regex(/^>=\d+\.\d+\.\d+$/) }),
  description: z.string().max(8192).optional(),
  execution: execution.optional(),
  main: display.optional(),
  pluginApi: z.literal(1).optional(),
  capabilities: z
    .array(z.strictObject({ kind: display }))
    .max(32)
    .default([]),
  contributes: z.record(identifier, z.array(z.record(z.string(), z.unknown())).max(512)).default({})
})
export type OrcaManifest = { listing: OrcaInstalled; main?: string; contributes: z.infer<typeof schema>['contributes'] }

export function analyzeOrcaListing<T extends OrcaListing>(item: T): T {
  const missing = item.kinds.filter((k) => !supported.has(k))
  const issues = [...item.issues]
  const denied = item.capabilities?.filter((cap) => !roles.has(cap)) ?? []
  if (denied.length) issues.push({ zh: `未开放权限：${denied.join('、')}`, en: `Unavailable permissions: ${denied.join(', ')}` })
  const tooNew = !!item.minimumOrca && !satisfies(baseline, `>=${item.minimumOrca}`)
  if (tooNew) issues.push({
    zh: `要求 Orca ${item.minimumOrca} 或更高版本，超出兼容基线 ${baseline}。`,
    en: `Requires Orca >=${item.minimumOrca}, beyond the supported baseline ${baseline}.`
  })
  if (missing.length) issues.push({ zh: `暂不支持：${missing.join('、')}`, en: `Unsupported: ${missing.join(', ')}` })
  if (item.execution === 'trusted-worker')
    issues.push({ zh: '仅运行可信的 Node 代码，宿主 API 仅部分兼容。', en: 'Only run trusted Node code. Host API support is partial.' })
  return {
    ...item,
    issues,
    blocked:
      item.blocked ||
      tooNew ||
      denied.length > 0 ||
      (item.execution !== 'trusted-worker' && item.kinds.length > 0 && missing.length === item.kinds.length)
  }
}
export function parseOrcaManifest(files: Map<string, Buffer>, tier: OrcaTier, expectedId?: string): OrcaManifest {
  const bytes = files.get('orca-plugin.json')
  if (!bytes || bytes.length > 1024 * 1024) throw Error('Missing or oversized orca-plugin.json')
  const raw = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''))
  const m = (raw?.manifestVersion === 1 ? schema.strip() : schema).parse(raw)
  const legacy = m.manifestVersion === 1
  const publisher = m.publisher ?? expectedId?.split('.')[0] ?? 'local'
  const id = `${slug.parse(publisher)}.${m.id}`
  if (
    (expectedId && expectedId !== id) ||
    (tier === 'official' && publisher !== 'stablyai') ||
    (tier === 'community' && publisher === 'stablyai')
  )
    throw Error('Orca publisher mismatch')
  if (
    tier === 'community' &&
    (/^(?:official|anthropic|openai|github)$|^orca/.test(publisher) || m.id.startsWith('orca-'))
  )
    throw Error('Reserved Orca identity')
  if ((!legacy && !m.execution) || (legacy && (!m.publisher || !m.pluginApi || m.execution)))
    throw Error('Incomplete Orca manifest')
  const kinds = Object.keys(m.contributes).filter((k) => m.contributes[k].length)
  const c = m.contributes
  const capabilities = [...new Set(m.capabilities.flatMap(({ kind }) => (legacy && aliases.get(kind)) || [kind]))]
  const issues: OrcaListing['issues'] = []
  for (const cap of capabilities) {
    if (unavailable.has(cap)) throw Error(`Capability not available / 未开放权限: ${cap}`)
    if (!roles.has(cap)) throw Error(`Unknown capability: ${cap}`)
  }
  let required = m.main ? 3 : capabilities.length ? 1 : 0
  for (const kind of kinds) {
    const level = requiredProfile.get(kind)
    if (level === undefined) throw Error(`Unknown Orca contribution: ${kind}`)
    required = Math.max(required, level)
  }
  const profile = m.execution ?? execution.options[required]
  if (
    execution.options.indexOf(profile) < required ||
    (profile === 'trusted-worker') !== !!m.main ||
    (!m.main && (c.events?.length || c.hooks?.length)) ||
    (!legacy && m.pluginApi && ['data', 'declarative'].includes(profile))
  )
    throw Error('Invalid Orca execution level')
  const resource = (path: unknown) => {
    const p = checkPath(display.parse(path).replace(/^\.\//, ''))
    if (!files.has(p)) throw Error(`Missing Orca file: ${p}`)
    return p
  }
  if (m.icon) resource(m.icon)
  if (m.cover) resource(m.cover.path)
  for (const image of m.screenshots ?? []) resource(image.path)
  const main = m.main && resource(m.main)
  if (main && !/\.m?[jt]s$/.test(main)) throw Error('Unsupported worker entry')
  const presets: string[] = []
  for (const kind of ['themes', 'terminalThemes', 'iconThemes', 'syntaxes', 'languagePacks']) {
    for (const row of c[kind] ?? []) row.path = resource(row.path)
    if (c[kind]?.length > 1 && supported.has(kind)) presets.push(kind)
  }
  if (presets.length) {
    const names: Record<string, string> = { themes: '界面主题', terminalThemes: '终端主题', iconThemes: '图标主题' }
    const labels: Record<string, string> = { themes: 'UI themes', terminalThemes: 'terminal themes', iconThemes: 'icon themes' }
    issues.push({
      zh: `${presets.map((kind) => names[kind]).join('、')}仅应用第一个预设。`,
      en: `Only the first preset is applied for: ${presets.map((kind) => labels[kind]).join(', ')}.`
    })
  }
  if (
    (c.settings?.length ?? 0) > 64 ||
    (c.statusBarItems?.length ?? 0) > 8 ||
    (c.panels?.length ?? 0) > 64 ||
    (c.commands?.length ?? 0) > 256
  )
    throw Error('Too many Orca contributions')
  const keys = new Set<string>()
  for (const row of c.settings ?? []) {
    const key = identifier.parse(row.key)
    if (!capabilities.includes('settings:own') || keys.has(key) || ['prototype', 'constructor'].includes(key))
      throw Error('Invalid setting or missing settings:own')
    keys.add(key)
    settingSchema.parse(row)
    if (row.default !== undefined) checkSettingValue(row, row.default)
    if (Array.isArray(row.enum)) for (const v of row.enum) checkSettingValue(row, v)
  }
  const panels: OrcaInstalled['panels'] = [],
    commands: OrcaInstalled['commands'] = []
  for (const kind of ['commands', 'panels', 'statusBarItems']) {
    const ids = new Set<string>()
    for (const row of c[kind] ?? []) {
      const key = identifier.parse(row.id)
      if (ids.has(key)) throw Error(`Duplicate ${kind} id`)
      ids.add(key)
      if (kind === 'statusBarItems') {
        if (row.text !== undefined && row.text !== '') display.max(64).parse(row.text)
        if (row.command !== undefined && !commands.some((cmd) => cmd.id === row.command))
          issues.push({ zh: `状态栏命令不可用：${key}`, en: `Unavailable status command: ${key}` })
        continue
      }
      const title = display.parse(row.title ?? (legacy ? row.label : undefined))
      if (kind === 'panels') {
        row.entry = resource(row.entry)
        if ((row.ui && row.ui !== 'html') || !/\.html?$/.test(String(row.entry))) {
          issues.push({ zh: `不支持非 HTML 面板：${key}`, en: `Unsupported panel: ${key}` })
          continue
        }
        panels.push({ id: key, title })
      } else {
        if (row.action === undefined && !main) throw Error('Worker command missing main')
        if (row.action !== undefined && !actions.has(identifier.parse(row.action))) {
          issues.push({ zh: `未适配操作：${row.action}`, en: `Unknown action: ${row.action}` })
          continue
        }
        if (row.replaces !== undefined) issues.push({ zh: `不替换内置命令：${key}`, en: `Cannot replace built-in commands: ${key}` })
        if (legacy && row.context !== undefined) row.when = row.context === 'worktree' ? 'workspace' : row.context
        if (row.when !== undefined && row.when !== 'global' && row.when !== 'workspace')
          throw Error('Invalid command scope')
        commands.push({ id: key, title })
      }
    }
  }
  for (const row of c.events ?? []) {
    const event = identifier.parse(row.on)
    if (!['workspace.changed', 'agent.status.changed'].includes(event))
      issues.push({ zh: `未适配事件：${event}`, en: `Unsupported event: ${event}` })
    else if (!capabilities.includes(event.startsWith('agent') ? 'agent:read' : 'workspace:read'))
      throw Error('Event without scope')
  }
  const minimumOrca = m.engines.orca.slice(2)
  if (!valid(minimumOrca)) throw Error('Invalid engines.orca')
  const blocked = !(
    panels.length ||
    commands.length ||
    main ||
    c.statusBarItems?.some((item) => item.text) ||
    c.themes?.length ||
    c.terminalThemes?.length ||
    c.iconThemes?.length
  )
  return {
    main,
    contributes: c,
    listing: analyzeOrcaListing({
      id,
      name: m.name,
      version: m.version,
      description: m.description ?? '',
      tier,
      kinds,
      execution: profile,
      panels,
      commands,
      capabilities,
      minimumOrca,
      license: m.license,
      issues,
      blocked,
      enabled: false
    })
  }
}

const settingSchema = z.object({
  type: z.enum(['string', 'integer', 'number', 'boolean']),
  enum: z
    .array(z.union([z.string(), z.number(), z.boolean()]))
    .max(64)
    .optional(),
  minimum: z.number().optional(),
  maximum: z.number().optional(),
  maxLength: z.number().int().min(1).max(10000).optional()
})
// The same constraints apply to defaults, restored values, and calls from either bridge.
export function checkSettingValue(row: Record<string, unknown>, value: unknown) {
  const rule = settingSchema.parse(row)
  const correctType = rule.type === 'integer' ? Number.isSafeInteger(value) : typeof value === rule.type
  if (
    !correctType ||
    (rule.enum && !rule.enum.some((v) => v === value)) ||
    (typeof value === 'number' &&
      (!Number.isFinite(value) || value < (rule.minimum ?? -Infinity) || value > (rule.maximum ?? Infinity))) ||
    (typeof value === 'string' && value.length > (rule.maxLength ?? 10000))
  )
    throw Error(`Invalid value for setting ${row.key}`)
}
