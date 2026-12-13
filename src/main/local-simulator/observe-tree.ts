import type { MobileNode } from '../../shared/local-simulator'
import { record } from './ios-tools'

export const maxReply = 2 * 1024 * 1024
export const maxNodes = 240
const maxVisited = 4000
const maxDepth = 32
const maxFieldLength = 1024
export type Size = { width: number; height: number }
type Rect = Size & { x: number; y: number }
type Tree = {
  role: string; label: string; identifier: string; rect?: Rect; enabled: boolean; hidden?: boolean
  secure?: boolean; children: Tree[]
}

const asText = (v: unknown) => typeof v === 'string' ? v : ''
const first = (...values: unknown[]) => values.map(asText).find(value => value.trim()) ?? ''
const isTrue = (v: unknown) => v === true || v === 1 || (typeof v === 'string' && /^(?:true|1|yes)$/i.test(v))
const isFalse = (v: unknown) => v === false || v === 0 || (typeof v === 'string' && /^(?:false|0|no)$/i.test(v))
const sensitiveName = /(?:passw(?:or)?d|passcode|passphrase|one[\W_]*time[\W_]*(?:code|password)|(?:^|[^\p{L}])(?:otp|pin|cvv|cvc|ssn)(?:$|[^\p{L}])|(?:verification|security|recovery|auth|backup)[\W_]*code|(?:access|refresh|auth|session|api)[\W_]*token|(?:api|private|secret)[\W_]*key|credit[\W_]*card|card[\W_]*number|social[\W_]*security|密码|口令|验证码|动态码|银行卡号|安全码)/iu
const sensitiveValue = /(?:[•●◦▪*]{3,}|\b(?:bearer\s+\S+|eyJ[\w-]+\.[\w-]+\.[\w-]+|sk-[\w-]{12,}|gh[pousr]_[\w]{16,})|(?:^|\D)(?:\d[ -]?){9,19}(?:$|\D)|^[\d -]{4,}$|[\w.%+-]+@[\w.-]+\.[a-z]{2,})/iu
const comparisonText = (value: string) => value.normalize('NFKC').replace(/\p{Cf}/gu, '')
export const hasSensitiveName = (value: string) => value.length > maxFieldLength || sensitiveName.test(comparisonText(value)
  .replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/([A-Z])([A-Z][a-z])/g, '$1 $2'))
export const isSensitiveText = (value: string) => hasSensitiveName(value) || sensitiveValue.test(comparisonText(value))
function clean(value: string) {
  // Don't truncate before inspection: a sensitive suffix must not leave its prefix visible.
  if (value.length > maxFieldLength) return ''
  return value.replace(/\p{Cf}/gu, '').replace(/\p{Cc}/gu, ' ').replace(/\s+/g, ' ').trim()
}
export function safeText(value: string) {
  const text = clean(value)
  return isSensitiveText(text) ? '' : Array.from(text).slice(0, 160).join('')
}

export function validSize(size: Size) {
  return Number.isFinite(size.width) && Number.isFinite(size.height) &&
    size.width > 0 && size.height > 0 && size.width <= 10_000 && size.height <= 10_000
}
export function matchesFrame(size: Size, frame: Size) {
  return validSize(size) && Math.abs(size.width / size.height / (frame.width / frame.height) - 1) <= 0.04
}
export function normalized(rect: Rect, size: Size): Rect | undefined {
  const { x, y, width, height } = rect
  const right = x + width, bottom = y + height
  if (!validSize(size) || ![x, y, width, height, right, bottom].every(Number.isFinite) || width <= 0 || height <= 0) return
  const clip = (value: number) => Math.max(0, Math.min(1, value))
  const left = clip(x / size.width), top = clip(y / size.height)
  const w = clip(right / size.width) - left, h = clip(bottom / size.height) - top
  if (w > 0 && h > 0) return { x: left, y: top, width: w, height: h }
}

const num = (value: unknown) => typeof value === 'number' || (typeof value === 'string' && /^-?\d+(?:\.\d+)?$/.test(value)) ? Number(value) : NaN
function rectangle(x: unknown, y: unknown, width: unknown, height: unknown) {
  const rect = { x: num(x), y: num(y), width: num(width), height: num(height) }
  return validSize(rect) && Number.isFinite(rect.x) && Number.isFinite(rect.y) ? rect : undefined
}
function iosRect(value: unknown): Rect | undefined {
  if (typeof value === 'string') {
    if (value.length > 160 || /[^\d.\-\s{},()]/.test(value)) return
    const values = value.match(/-?\d+(?:\.\d+)?/g)
    if (values?.length === 4) return rectangle(values[0], values[1], values[2], values[3])
    return
  }
  const rect = record(value), origin = record(rect.origin), size = record(rect.size)
  return rectangle(rect.x ?? origin.x, rect.y ?? origin.y, rect.width ?? size.width, rect.height ?? size.height)
}
function androidRect(value: unknown) {
  if (typeof value !== 'string') return
  const points = /^\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]$/.exec(value)
  if (points) return rectangle(points[1], points[2], Number(points[3]) - Number(points[1]), Number(points[4]) - Number(points[2]))
}

function decodeXml(value: string) {
  return value.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (entity, key: string) => {
    if (key[0] !== '#') return ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" })[key as 'amp'] ?? entity
    const code = key[1].toLowerCase() === 'x' ? parseInt(key.slice(2), 16) : Number(key.slice(1))
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : '\uFFFD'
  })
}

// UIAutomator and WDA emit attribute-only trees. No DTDs, external entities, or recovery parsing.
function xmlTree(xml: string, platform: 'android' | 'ios') {
  if (Buffer.byteLength(xml) > maxReply) return
  const declaration = /^\uFEFF?\s*(?:<\?xml\s+[^<>]*\?>\s*)?/.exec(xml)![0]
  const tag = /\s*<(\/)?([\w.:-]+)((?:\s+[\w.:-]+\s*=\s*(?:"[^"<]*"|'[^'<]*')){0,64})\s*(\/?)>/y
  const attribute = /([\w.:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
  const stack: { name: string; tree?: Tree }[] = []
  const roots: Tree[] = []
  let offset = declaration.length, count = 0, rotation = ''
  while (offset < xml.length) {
    tag.lastIndex = offset
    const match = tag.exec(xml)
    if (!match) { if (xml.slice(offset).trim()) return; break }
    offset = tag.lastIndex
    const [, closing, name, attributes, selfClosing] = match
    if (closing) {
      if (attributes || selfClosing || stack.pop()?.name !== name) return
      continue
    }
    if (++count > maxVisited || stack.length > 96 || (!stack.length && roots.length)) return
    if (count === 1 && (platform === 'android' ? name !== 'hierarchy' : name !== 'AppiumAUT' && !name.startsWith('XCUIElementType'))) return
    let tree: Tree | undefined
    if (stack.length < maxDepth) {
      const a: Record<string, string> = Object.create(null)
      for (const attr of attributes.matchAll(attribute)) {
        if (Object.hasOwn(a, attr[1])) return
        a[attr[1]] = decodeXml(attr[2] ?? attr[3])
      }
      if (count === 1) rotation = a.rotation ?? ''
      tree = platform === 'android'
        ? { role: a.class ?? name, label: first(a['content-desc'], a.text), identifier: a['resource-id'] ?? '',
            rect: androidRect(a.bounds), enabled: !isFalse(a.enabled), hidden: isFalse(a['visible-to-user']),
            secure: isTrue(a.password) || isTrue(a.secure) || hasSensitiveName(first(a.text)) || hasSensitiveName(first(a['content-desc'])), children: [] }
        : { role: a.type ?? name, label: first(a.label, a.title), identifier: first(a.identifier, a.name),
            rect: rectangle(a.x, a.y, a.width, a.height), enabled: !isFalse(a.enabled), hidden: isFalse(a.visible),
            secure: isTrue(a.secure) || isTrue(a.password), children: [] }
      const parent = stack.at(-1)?.tree
      if (parent) parent.children.push(tree)
      else roots.push(tree)
    }
    if (!selfClosing) stack.push({ name, tree })
  }
  if (!stack.length && roots.length) return { roots, rotation }
}

function iosJson(value: unknown, kind: 'axe' | 'wda'): Tree[] {
  const envelope = record(value)
  const data = record(envelope.data)
  const result = kind === 'axe' ? (data.result ?? envelope.result ?? envelope.data ?? value) : (envelope.value ?? value)
  const root = record(result)
  const entries = root.elements ?? root.nodes ?? root.tree ?? root.hierarchy ?? result
  let visited = 0
  function convert(value: unknown, depth: number): Tree[] {
    if (depth >= maxDepth || visited >= maxVisited) return []
    const trees: Tree[] = []
    for (const entry of Array.isArray(value) ? value : [value]) {
      if (++visited > maxVisited) break
      const node = record(entry)
      trees.push({ role: first(node.type, node.role, node.AXRole),
        label: first(node.AXLabel, node.label, node.title, node.AXTitle),
        identifier: first(node.AXUniqueId, node.AXIdentifier, node.identifier, kind === 'wda' ? node.name : undefined),
        rect: iosRect(node.frame ?? node.rect ?? node.AXFrame ?? node), enabled: !isFalse(node.enabled ?? node.isEnabled ?? node.AXEnabled),
        hidden: isFalse(node.visible ?? node.isVisible) || isTrue(node.hidden ?? node.isHidden),
        secure: isTrue(node.password ?? node.secure ?? node.isSecure) || /secure|password/i.test(first(node.subrole, node.AXSubrole)),
        children: Array.isArray(node.children ?? node.AXChildren) ? convert(node.children ?? node.AXChildren, depth + 1) : [] })
    }
    return trees
  }
  return convert(entries, 0)
}

const tailRole = (role: string) => role.split('.').at(-1)?.replace(/^(?:XCUIElementType|UIAccessibilityTrait|AX)/, '').replace(/[ _-]/g, '').toLowerCase() ?? ''
const listRoles = new Set(['list', 'listview', 'table', 'tableview', 'collectionview', 'recyclerview', 'expandablelistview', 'grid', 'gridview'])
const cellRoles = new Set(['row', 'cell', 'listitem', 'collectionviewcell', 'tableviewcell'])
const headerRoles = new Set(['section', 'header', 'footer', 'sectionheader', 'statictext'])
function flatten(roots: Tree[], size: Size) {
  const nodes: MobileNode[] = []
  let row = 0
  function visit(n: Tree, inheritedRow?: number, listChild = false, inheritedEnabled = true) {
    if (nodes.length >= maxNodes || n.hidden || n.role.length > maxFieldLength) return
    const role = tailRole(n.role)
    if (n.secure || /secure|password/.test(role) || hasSensitiveName(n.identifier) || hasSensitiveName(n.label)) return
    const box = n.rect && normalized(n.rect, size)
    const list = listRoles.has(role)
    const isRow = cellRoles.has(role) || (listChild && !list && !headerRoles.has(role))
    // IDs are 1-based within this snapshot and inherited by all controls in the row.
    const rowId = isRow && inheritedRow === undefined && box ? ++row : inheritedRow
    const enabled = inheritedEnabled && n.enabled
    const editable = /edittext|textfield|textinput|textarea|searchfield/.test(role) || (role === 'textview' && !n.role.startsWith('android.'))
    // WDA may use a label as its fallback `name` instead of a real identifier.
    const identifier = editable && n.identifier === n.label ? '' : safeText(n.identifier)
    const label = editable ? '' : safeText(n.label)
    if (box && (label || identifier || isRow || list)) {
      nodes.push({ ...box, label, identifier, role: safeText(n.role) || 'element', enabled, ...(rowId !== undefined && { row: rowId }) })
    }
    if (!editable) for (const child of n.children) visit(child, list ? undefined : rowId,
      list || (listChild && role === 'section'), enabled)
  }
  for (const n of roots) visit(n)
  return nodes
}

export function androidTree(output: string, frame: Size) {
  if (Buffer.byteLength(output) > maxReply) return
  const declaration = output.indexOf('<?xml')
  const start = declaration >= 0 ? declaration : output.indexOf('<hierarchy')
  const end = output.lastIndexOf('</hierarchy>')
  if (start < 0 || end < start || /<!/.test(output.slice(0, start))) return
  const parsed = xmlTree(output.slice(start, end + '</hierarchy>'.length), 'android')
  if (!parsed) return
  const sizes = output.slice(0, start)
  const dimensions = /(?:^|\n)Override size: (\d+)x(\d+)\r?(?:\n|$)/.exec(sizes) ?? /(?:^|\n)Physical size: (\d+)x(\d+)\r?(?:\n|$)/.exec(sizes)
  if (!dimensions || !/^[0-3]$/.test(parsed.rotation)) return
  const rotated = parsed.rotation === '1' || parsed.rotation === '3'
  const size = { width: Number(dimensions[rotated ? 2 : 1]), height: Number(dimensions[rotated ? 1 : 2]) }
  if (matchesFrame(size, frame)) return flatten(parsed.roots, size)
}

function displayRect(trees: Tree[], frame: Size): Size | undefined {
  // A full-screen root uses the same unit as the tree (usually points).
  for (const n of trees) {
    if (n.rect?.x === 0 && n.rect?.y === 0 && /^(application|screen|display)$/.test(tailRole(n.role)) && matchesFrame(n.rect, frame)) return n.rect
    if (n.children.length && (!n.role || /^(appiumaut|application|window|screen|display|group|other)$/.test(tailRole(n.role)))) {
      const size = displayRect(n.children, frame)
      if (size) return size
    }
  }
}
export function iosTree(source: unknown, kind: 'axe' | 'wda', frame: Size, display?: Size) {
  const roots = kind === 'wda' && typeof source === 'string' ? xmlTree(source, 'ios')?.roots : iosJson(source, kind)
  if (!roots?.length) return
  const size = display ? (matchesFrame(display, frame) ? display : undefined) : displayRect(roots, frame)
  if (size) return flatten(roots, size)
}
