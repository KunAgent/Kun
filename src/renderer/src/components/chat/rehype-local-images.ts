import { visit } from 'unist-util-visit'

/** Scheme that carries a workspace/local image reference past the sanitizer. */
export const LOCAL_IMAGE_SCHEME = 'kun-image:'

type HastNode = {
  type?: string
  tagName?: string
  properties?: Record<string, unknown>
  children?: HastNode[]
}

const REMOTE_IMAGE_RE = /^(https?:|blob:|data:)/i
const EXPLICIT_SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i
const WINDOWS_DRIVE_PATH_RE = /^[a-z]:[\\/]/i
const UNC_OR_PROTOCOL_RELATIVE_RE = /^[\\/]{2}/
function hasControlChar(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

function matchesDisallowedForm(value: string): boolean {
  if (!value || hasControlChar(value)) return true
  if (UNC_OR_PROTOCOL_RELATIVE_RE.test(value)) return true
  if (EXPLICIT_SCHEME_RE.test(value) && !WINDOWS_DRIVE_PATH_RE.test(value)) return true
  return false
}

function isDisallowedLocalImagePath(value: string): boolean {
  if (matchesDisallowedForm(value)) return true
  try {
    const decoded = decodeURIComponent(value).trim()
    if (decoded !== value && matchesDisallowedForm(decoded)) return true
  } catch {
    // Keep checking failed percent-encoding sequences for raw or encoded UNC prefixes.
    if (/^(?:[\\/]|%2f|%5c){2}/i.test(value)) return true
  }
  return false
}

/**
 * Chat markdown may point at images on disk (a generated cover, a chart saved
 * to the workspace). The sanitizer drops every non-http image, so those are
 * wrapped in a private scheme here and loaded through the workspace image
 * bridge by the `img` renderer, which resolves them against the workspace.
 * Explicit URL schemes (outside safe http/https/blob/data) and UNC or
 * protocol-relative paths (`//...`, `\\...`) are rejected rather than wrapped.
 */
export function rehypeLocalImages(): (tree: HastNode) => void {
  return (tree) => {
    visit(tree as never, 'element', (node: HastNode) => {
      if (node.tagName !== 'img' || !node.properties) return
      const src = node.properties.src
      if (typeof src !== 'string') return
      const trimmed = src.trim()
      if (!trimmed || REMOTE_IMAGE_RE.test(trimmed)) return
      if (isDisallowedLocalImagePath(trimmed)) {
        delete node.properties.src
        return
      }
      node.properties.src = `${LOCAL_IMAGE_SCHEME}${encodeURIComponent(trimmed)}`
    })
  }
}

export function localImageSource(src: string | undefined): string | null {
  if (!src?.startsWith(LOCAL_IMAGE_SCHEME)) return null
  try {
    const decoded = decodeURIComponent(src.slice(LOCAL_IMAGE_SCHEME.length)).trim()
    if (isDisallowedLocalImagePath(decoded)) return null
    return decoded
  } catch {
    return null
  }
}
