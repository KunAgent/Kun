export const colorMap: Record<string, string[]> = {
  '--background': ['--bg-app', '--bg-canvas', '--kun-dark-ui-background'],
  '--foreground': ['--text-primary'],
  '--card': ['--surface-1', '--ds-card-soft', '--kun-dark-ui-panel'],
  '--popover': ['--surface-2'],
  '--border': ['--border-soft', '--border-strong', '--kun-dark-ui-border'],
  '--muted-foreground': ['--text-secondary', '--text-tertiary'],
  '--editor-surface': ['--ds-code-bg', '--ds-pre-bg'],
  '--primary': ['--ds-accent', '--ds-control'],
  '--primary-foreground': ['--ds-control-foreground'],
  '--secondary': ['--surface-3', '--ds-bubble-user'],
  '--secondary-foreground': ['--ds-bubble-user-fg'],
  '--accent': ['--ds-surface-hover', '--ds-card-hover'],
  '--sidebar': ['--bg-sidebar'],
  '--sidebar-border': ['--ds-sidebar-border'],
  '--sidebar-accent': ['--ds-sidebar-row-active'],
  '--ring': ['--ds-focus-ring']
}
const ansi = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white']
const terminalKeys = [
  'background',
  'foreground',
  'cursor',
  'cursorAccent',
  'selectionBackground',
  'selectionForeground',
  ...ansi,
  ...ansi.map((k) => 'bright' + k[0].toUpperCase() + k.slice(1))
]
type Glyph = { d: string; stroke: string; tile?: string }
export type OrcaTheme = {
  app?: { base: 'dark' | 'light'; tokens: Record<string, string> }
  terminal?: Record<string, string>
  icons?: Record<string, Glyph>
}
function dict(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Invalid Orca theme object')
  return value as Record<string, unknown>
}
function colors(input: unknown, keys: string[]) {
  const src = dict(input),
    result: Record<string, string> = {}
  for (const key of keys) {
    const v = src[key]
    if (typeof v === 'string' && /^#(?:[a-f0-9]{3,4}|[a-f0-9]{6}|[a-f0-9]{8})$/i.test(v)) result[key] = v
  }
  if (!Object.keys(result).length) throw Error('No supported Orca colors')
  return result
}
// Extract geometry only; never send untrusted SVG markup to the DOM.
function glyph(text: string): Glyph | undefined {
  if (text.length > 8192) return
  const path =
    /<path\s+d="([Mm][MmLlHhVvCcSsQqTtAaZz0-9.,+\s-]{1,2048})"(?: fill="none")? stroke="(currentColor|#[a-fA-F0-9]{6})"/.exec(
      text
    )
  if (!path) return
  return { d: path[1], stroke: path[2], tile: /<rect [^>]*fill="(#[a-fA-F0-9]{6})"/.exec(text)?.[1] }
}
export function parseOrcaTheme(contributes: Record<string, unknown>, read: (path: string) => string): OrcaTheme {
  const result: OrcaTheme = {}
  function preset(key: string) {
    const rows = contributes[key]
    if (!Array.isArray(rows) || !rows.length) return
    const path = dict(rows[0]).path
    if (typeof path !== 'string') throw Error('Invalid theme path')
    const text = read(path)
    if (text.length > 512 * 1024) throw Error('Oversized Orca theme')
    return dict(JSON.parse(text.replace(/^\uFEFF/, '')))
  }
  const app = preset('themes'),
    terminal = preset('terminalThemes'),
    icons = preset('iconThemes')
  if (app) {
    if (app.base !== 'dark' && app.base !== 'light') throw Error('Invalid theme mode')
    result.app = { base: app.base, tokens: colors(app.tokens, Object.keys(colorMap)) }
  }
  if (terminal) result.terminal = colors(terminal.terminal, terminalKeys)
  if (icons) {
    const map: Record<string, Glyph> = {}
    const cache = new Map<string, Glyph | undefined>()
    for (const [section, prefix] of [
      ['icons', ''],
      ['fileExtensions', 'ext:'],
      ['fileNames', 'name:']
    ]) {
      for (const [name, path] of Object.entries(dict(icons[section] ?? {})).slice(0, 512)) {
        if (!prefix && !['file', 'folder', 'folder-open'].includes(name)) continue
        if (typeof path !== 'string' || !path.endsWith('.svg') || name.length > 128) continue
        if (!cache.has(path) && cache.size < 128) cache.set(path, glyph(read(path)))
        const shape = cache.get(path)
        if (shape) map[prefix + name.toLowerCase()] = shape
      }
    }
    if (!Object.keys(map).length) throw Error('Unsupported icon theme / 不支持的图标格式')
    result.icons = map
  }
  return result
}
