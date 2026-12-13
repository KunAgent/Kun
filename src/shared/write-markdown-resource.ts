function normalizePath(value: string): string {
  return value.replaceAll('\\', '/')
}

const WINDOWS_DRIVE_ABSOLUTE_RE = /^[a-zA-Z]:[\\/]/
const WINDOWS_DRIVE_SEGMENT_RE = /^[a-zA-Z]:$/
const ALLOWED_EXPLICIT_RESOURCE_PROTOCOLS = new Set(['http:', 'https:', 'blob:'])
const ALLOWED_DATA_IMAGE_URL_RE = /^data:image\/(?:png|jpe?g|gif|webp|avif|bmp|ico|x-icon|tiff?|heic|heif)\s*(?:;|,)/i

function isWindowsDriveAbsolutePath(value: string): boolean {
  return WINDOWS_DRIVE_ABSOLUTE_RE.test(value.trim())
}

function isUncSharePath(value: string): boolean {
  return /^(?:\\\\|\/\/)[^\\/]+[\\/][^\\/]+/.test(value.trim())
}

function isUncPath(value: string): boolean {
  const trimmed = value.trim()
  if (/^[\\/]{2}/.test(trimmed) || /^(?:[\\/]|%2f|%5c){2}/i.test(trimmed)) return true
  try {
    const decoded = decodeURIComponent(trimmed).trim()
    return /^[\\/]{2}/.test(decoded)
  } catch {
    return false
  }
}

function dirnamePortable(filePath: string): string {
  const normalized = normalizePath(filePath)
  const slash = normalized.lastIndexOf('/')
  if (slash < 0) return ''
  if (slash === 0) return '/'
  return normalized.slice(0, slash)
}

function normalizeJoinedPath(pathname: string): string {
  const normalized = normalizePath(pathname)
  const prefix = normalized.startsWith('/') ? '/' : ''
  const parts: string[] = []
  for (const part of normalized.slice(prefix.length).split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (parts.length > 0) parts.pop()
      continue
    }
    parts.push(part)
  }
  return `${prefix}${parts.join('/')}`
}

function normalizeUncPath(pathname: string): string {
  return `//${normalizeJoinedPath(normalizePath(pathname).replace(/^\/+/, ''))}`
}

function normalizeAbsolutePath(pathname: string): string {
  return isUncSharePath(pathname) ? normalizeUncPath(pathname) : normalizeJoinedPath(pathname)
}

function encodePathSegment(part: string): string {
  if (WINDOWS_DRIVE_SEGMENT_RE.test(part)) return part
  return encodeURIComponent(part).replaceAll('~', '%7E')
}

export function writePathToFileUrl(pathname: string): string {
  if (isUncSharePath(pathname)) {
    const normalized = normalizeUncPath(pathname)
    const [host = '', ...parts] = normalized.replace(/^\/\//, '').split('/')
    const encodedPath = parts.map(encodePathSegment).join('/')
    return `file://${host}${encodedPath ? `/${encodedPath}` : ''}`
  }
  const normalized = normalizeJoinedPath(pathname)
  const encoded = normalized.split('/').map(encodePathSegment).join('/')
  return `file://${encoded.startsWith('/') ? encoded : `/${encoded}`}`
}

export function isExplicitWriteResourceUrl(value: string): boolean {
  const trimmed = value.trim()
  if (isWindowsDriveAbsolutePath(trimmed) || isUncPath(trimmed)) return false
  return /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)
}

function explicitResourceProtocol(value: string): string | null {
  try {
    return new URL(value).protocol
  } catch {
    return null
  }
}

function isAllowedExplicitResourceUrl(value: string): boolean {
  const protocol = explicitResourceProtocol(value)
  if (!protocol) return false
  if (protocol === 'data:') return ALLOWED_DATA_IMAGE_URL_RE.test(value)
  return ALLOWED_EXPLICIT_RESOURCE_PROTOCOLS.has(protocol)
}

export function resolveWriteMarkdownResource(
  src: string | undefined,
  filePath?: string | null
): string | undefined {
  const resolvedPath = resolveWriteMarkdownResourcePath(src, filePath)
  if (resolvedPath) return writePathToFileUrl(resolvedPath)
  if (!src?.trim()) return src
  const value = src.trim()
  if (value.startsWith('#')) return src
  if (isUncPath(value)) return undefined
  return isAllowedExplicitResourceUrl(value) ? src : undefined
}

export function resolveWriteMarkdownResourcePath(
  src: string | undefined,
  filePath?: string | null
): string | undefined {
  if (!src?.trim() || !filePath) return undefined
  const value = src.trim()
  if (isExplicitWriteResourceUrl(value) || isUncPath(value) || value.startsWith('#')) return undefined
  const [pathname, suffix = ''] = value.split(/([?#].*)/, 2)
  const baseDir = dirnamePortable(filePath)
  if (!baseDir || suffix) return undefined
  const resolved = pathname.startsWith('/') || isWindowsDriveAbsolutePath(pathname)
    ? normalizeAbsolutePath(pathname)
    : normalizeJoinedPath(`${baseDir}/${pathname}`)
  return resolved
}
