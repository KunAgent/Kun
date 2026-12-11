export type FileReferenceTarget = {
  path: string
  line?: number
  column?: number
}

export type FileReferenceMatch = {
  start: number
  end: number
  text: string
  target: FileReferenceTarget
}

type HastPoint = { line?: number; column?: number; offset?: number }
type HastPosition = { start: HastPoint; end: HastPoint }

type HastNode = {
  type?: string
  value?: string
  tagName?: string
  properties?: Record<string, unknown>
  children?: HastNode[]
  position?: HastPosition
}

const FILE_REFERENCE_SCHEME = 'deepseek-file:'
const PATH_PREFIX_BOUNDARY = String.raw`(?<![\p{L}\p{N}_@.~\/\\-])`

const EXTENSIONS = [
  'astro',
  'avif',
  'bash',
  'bmp',
  'c',
  'cc',
  'cjs',
  'cpp',
  'cs',
  'css',
  'dart',
  'env',
  'fish',
  'gif',
  'go',
  'h',
  'heic',
  'heif',
  'hpp',
  'html?',
  'ico',
  'ini',
  'java',
  'jpe?g',
  'jsx?',
  'json',
  'kt',
  'less',
  'lock',
  'log',
  'mdx?',
  'mjs',
  'php',
  'png',
  'py',
  'rb',
  'rs',
  'sass',
  'scss',
  'sh',
  'sql',
  'svelte',
  'svg',
  'swift',
  'tiff?',
  'toml',
  'tsx?',
  'txt',
  'vue',
  'webp',
  'ya?ml',
  'xml',
  'zsh'
].join('|')

const MAX_PATH_PREFIX_CHARS = 128
const MAX_PATH_TAIL_CHARS = 260
const MAX_PATH_WINDOW_BEFORE_EXT = MAX_PATH_PREFIX_CHARS + 1 + MAX_PATH_TAIL_CHARS
const PATH_CHARS = String.raw`[\p{L}\p{N}\p{M}_@.()+=[\]{} $,;!%#~\/\\-]`
const PATH_END = String.raw`(?=$|[\s(),.;:!?\]\u3001\u3002\uff0c\uff1b\uff08\uff09]|#L)`
const EXTENSION_TOKEN = new RegExp(String.raw`\.(?:${EXTENSIONS})${PATH_END}`, 'giu')
const PATH_WITH_SEPARATOR = new RegExp(
  String.raw`${PATH_PREFIX_BOUNDARY}(?:~|\/|\.{1,2}\/|[A-Za-z]:[\\/]|[\p{L}\p{N}_@.-]{1,${MAX_PATH_PREFIX_CHARS}}[\\/])${PATH_CHARS}{0,${MAX_PATH_TAIL_CHARS}}?\.(?:${EXTENSIONS})${PATH_END}`,
  'giu'
)
const LINE_SUFFIX = /(?::(\d+)(?::(\d+))?|#L(\d+)(?:-L\d+)?|\s*[（(](?:line|lines)\s+(\d+)[）)]|\s*[（(]第\s*(\d+)\s*行[）)]|\s+line\s+(\d+)|\s+第\s*(\d+)\s*行)/iy
const TRAILING_PUNCTUATION = /[.,;!?]+$/
const BLOCKED_PARENTS = new Set(['a', 'button', 'script', 'style', 'textarea'])

function lineFromSuffix(match: RegExpExecArray): { line?: number; column?: number } {
  const lineText = match[1] ?? match[3] ?? match[4] ?? match[5] ?? match[6] ?? match[7]
  const columnText = match[2]
  const line = lineText ? Number.parseInt(lineText, 10) : undefined
  const column = columnText ? Number.parseInt(columnText, 10) : undefined
  return {
    ...(line && Number.isFinite(line) && line > 0 ? { line } : {}),
    ...(column && Number.isFinite(column) && column > 0 ? { column } : {})
  }
}

function tokenBefore(text: string, index: number): string {
  const prefix = text.slice(0, index)
  const tokenStart = Math.max(
    prefix.lastIndexOf(' '),
    prefix.lastIndexOf('\n'),
    prefix.lastIndexOf('\t'),
    prefix.lastIndexOf('('),
    prefix.lastIndexOf('['),
    prefix.lastIndexOf('{')
  )
  return prefix.slice(tokenStart + 1)
}

function isProbablyUrl(text: string, index: number): boolean {
  return tokenBefore(text, index).includes('://')
}

function trimPathMatch(raw: string): string {
  return raw.replace(TRAILING_PUNCTUATION, '')
}

function extensionScanRanges(text: string): Array<{ start: number; end: number }> {
  const ranges: Array<{ start: number; end: number }> = []
  EXTENSION_TOKEN.lastIndex = 0
  let extMatch: RegExpExecArray | null
  while ((extMatch = EXTENSION_TOKEN.exec(text)) !== null) {
    const start = Math.max(0, extMatch.index - MAX_PATH_WINDOW_BEFORE_EXT)
    const end = extMatch.index + extMatch[0].length
    const previous = ranges.at(-1)
    if (previous && start <= previous.end) {
      previous.end = Math.max(previous.end, end)
    } else {
      ranges.push({ start, end })
    }
  }
  return ranges
}

function collectMatches(text: string, regex: RegExp, requireLineSuffix: boolean): FileReferenceMatch[] {
  const ranges = extensionScanRanges(text)
  if (ranges.length === 0) return []
  const matches: FileReferenceMatch[] = []

  for (const range of ranges) {
    // Include one leading character so PATH_PREFIX_BOUNDARY lookbehind sees context,
    // and one trailing character (or #L) so PATH_END lookahead sees the real boundary.
    const sliceStart = Math.max(0, range.start - 1)
    const sliceEnd = Math.min(text.length, range.end + 2)
    const windowText = text.slice(sliceStart, sliceEnd)
    const minLocalIndex = range.start - sliceStart
    regex.lastIndex = minLocalIndex

    let match: RegExpExecArray | null
    while ((match = regex.exec(windowText)) !== null) {
      const matched = match[0]
      const absIndex = sliceStart + match.index
      if (!matched || match.index < minLocalIndex || absIndex + matched.length > range.end) continue
      if (isProbablyUrl(text, absIndex)) continue

      const path = trimPathMatch(matched)
      const pathEnd = absIndex + path.length
      LINE_SUFFIX.lastIndex = pathEnd
      const suffix = LINE_SUFFIX.exec(text)
      const lineInfo = suffix ? lineFromSuffix(suffix) : {}
      if (requireLineSuffix && !lineInfo.line) continue

      const end = suffix ? suffix.index + suffix[0].length : pathEnd
      matches.push({
        start: absIndex,
        end,
        text: text.slice(absIndex, end),
        target: {
          path,
          ...lineInfo
        }
      })
    }
  }

  return matches
}

function mergeMatches(matches: FileReferenceMatch[]): FileReferenceMatch[] {
  const sorted = [...matches].sort((a, b) => a.start - b.start || b.end - a.end)
  const merged: FileReferenceMatch[] = []
  let lastEnd = -1
  for (const match of sorted) {
    if (match.start < lastEnd) continue
    merged.push(match)
    lastEnd = match.end
  }
  return merged
}

export function findFileReferences(text: string): FileReferenceMatch[] {
  if (!text.trim()) return []
  return mergeMatches(collectMatches(text, PATH_WITH_SEPARATOR, false))
}

export function createFileReferenceHref(target: FileReferenceTarget): string {
  const params = new URLSearchParams({ path: target.path })
  if (target.line) params.set('line', String(target.line))
  if (target.column) params.set('column', String(target.column))
  return `${FILE_REFERENCE_SCHEME}//open?${params.toString()}`
}

export function parseFileReferenceHref(href: string | undefined): FileReferenceTarget | null {
  if (!href?.startsWith(FILE_REFERENCE_SCHEME)) return null
  try {
    const url = new URL(href)
    const path = url.searchParams.get('path')?.trim()
    if (!path) return null
    const line = Number.parseInt(url.searchParams.get('line') ?? '', 10)
    const column = Number.parseInt(url.searchParams.get('column') ?? '', 10)
    return {
      path,
      ...(Number.isFinite(line) && line > 0 ? { line } : {}),
      ...(Number.isFinite(column) && column > 0 ? { column } : {})
    }
  } catch {
    return null
  }
}

/**
 * Source position of `text.slice(from, to)` when the node maps 1:1 onto its
 * source span; the streaming fade locates characters through these offsets.
 */
function slicePosition(node: HastNode, from: number, to: number): HastPosition | undefined {
  const start = node.position?.start.offset
  const end = node.position?.end.offset
  if (typeof start !== 'number' || typeof end !== 'number') return undefined
  if (end - start !== (node.value ?? '').length) return undefined
  return { start: { offset: start + from }, end: { offset: start + to } }
}

function textSlice(node: HastNode, text: string, from: number, to: number): HastNode {
  const position = slicePosition(node, from, to)
  return position
    ? { type: 'text', value: text.slice(from, to), position }
    : { type: 'text', value: text.slice(from, to) }
}

function linkifyTextNode(node: HastNode): HastNode[] {
  const text = node.value ?? ''
  const matches = findFileReferences(text)
  if (matches.length === 0) return [node]

  const next: HastNode[] = []
  let cursor = 0
  for (const match of matches) {
    if (match.start > cursor) {
      next.push(textSlice(node, text, cursor, match.start))
    }
    next.push({
      type: 'element',
      tagName: 'a',
      properties: {
        href: createFileReferenceHref(match.target),
        className: ['ds-file-reference-link'],
        title: match.target.line
          ? `${match.target.path}:${match.target.line}`
          : match.target.path
      },
      children: [textSlice(node, text, match.start, match.end)]
    })
    cursor = match.end
  }
  if (cursor < text.length) {
    next.push(textSlice(node, text, cursor, text.length))
  }
  return next
}

function fileUrlAnchorTarget(href: unknown): FileReferenceTarget | null {
  if (typeof href !== 'string' || !/^file:\/\//i.test(href.trim())) return null
  try {
    const parsed = new URL(href.trim())
    if (parsed.protocol !== 'file:' || (parsed.hostname && parsed.hostname !== 'localhost')) {
      return null
    }
    const rawPathname = decodeURIComponent(parsed.pathname)
    const path = /^\/[A-Za-z]:\//.test(rawPathname) ? rawPathname.slice(1) : rawPathname
    if (!path) return null
    const hashLine = /^#L(\d+)(?:-L\d+)?$/i.exec(parsed.hash)
    const line = hashLine ? Number.parseInt(hashLine[1], 10) : undefined
    return {
      path,
      ...(line && Number.isFinite(line) && line > 0 ? { line } : {})
    }
  } catch {
    return null
  }
}

function visit(node: HastNode, blocked: boolean): void {
  if (!blocked && node.tagName === 'a' && node.properties) {
    const target = fileUrlAnchorTarget(node.properties.href)
    if (target) {
      node.properties = {
        ...node.properties,
        href: createFileReferenceHref(target)
      }
    }
  }
  const children = node.children
  if (!children?.length) return

  const nextBlocked = blocked || (node.tagName ? BLOCKED_PARENTS.has(node.tagName) : false)
  for (let index = 0; index < children.length; index += 1) {
    const child = children[index]
    if (!nextBlocked && child.type === 'text') {
      const replacement = linkifyTextNode(child)
      if (replacement.length !== 1 || replacement[0] !== child) {
        children.splice(index, 1, ...replacement)
        index += replacement.length - 1
      }
      continue
    }
    visit(child, nextBlocked)
  }
}

function rewriteLocalFileAnchors(node: HastNode): void {
  if (node.tagName === 'a' && node.properties) {
    const target = fileUrlAnchorTarget(node.properties.href)
    if (target) {
      node.properties = {
        ...node.properties,
        href: createFileReferenceHref(target)
      }
    }
  }
  const children = node.children
  if (!children?.length) return
  for (const child of children) {
    rewriteLocalFileAnchors(child)
  }
}

/**
 * Rewrites local `file://` anchor hrefs to `deepseek-file://` so they survive
 * HTML sanitization while remote/UNC `file://host/...` hrefs remain dropped.
 */
export function rehypeFileUrlAnchors() {
  return (tree: HastNode): void => rewriteLocalFileAnchors(tree)
}

export function rehypeFileReferences() {
  return (tree: HastNode): void => visit(tree, false)
}
