export type PublishDocument = {
  path: string
  relative: string
  content: string
  dirty: boolean
}

export type PublishInput = {
  workspaceRoot: string
  documents: ReadonlyArray<PublishDocument>
  files: ReadonlySet<string>
  ignored: ReadonlySet<string>
  untracked?: ReadonlySet<string>
}

type Target =
  | { kind: 'external' | 'local' | 'unsupported' | 'missing' | 'ignored' | 'anchor' }
  | { kind: 'file'; relative: string; fragment: string }

function decode(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    // A literal '%' can also occur in a Git filename.
    return value
  }
}

function networkTarget(url: string): Target {
  try {
    const { hostname } = new URL(url, 'https://github.com')
    if (/^(?:localhost|.*\.(?:localhost|local)|127\..*|0\.0\.0\.0|10\..*|192\.168\..*|172\.(?:1[6-9]|2\d|3[01])\..*|\[::1\])\.?$/i.test(hostname)) {
      return { kind: 'local' }
    }
    return { kind: 'external' }
  } catch {
    return { kind: 'unsupported' }
  }
}

/** GitHub interprets a leading slash relative to the repository, not the OS. */
export function publishIndex({ workspaceRoot, files, ignored, documents }: PublishInput) {
  const root = workspaceRoot.replace(/\/+$/, '')
  const docs = new Map(documents.map((doc) => [doc.relative, doc]))
  const directories = new Set([''])
  function addParents(path: string): void {
    for (let i = path.lastIndexOf('/'); i > 0; i = path.lastIndexOf('/', i - 1)) {
      const parent = path.slice(0, i)
      if (directories.has(parent)) break
      directories.add(parent)
    }
  }
  files.forEach(addParents)
  docs.forEach((_, path) => addParents(path))

  function isIgnored(path: string): boolean {
    for (let p = path; p; p = p.slice(0, Math.max(0, p.lastIndexOf('/')))) {
      if (ignored.has(p) || ignored.has(`${p}/`)) return true
    }
    return false
  }

  function resolve(raw: string, from: string, image: boolean): Target {
    const url = raw.trim()
    if (!url) return { kind: 'missing' }
    if (/^(?:https?:|\/\/)/i.test(url)) return networkTarget(url)
    if (/^(?:mailto|tel):/i.test(url)) return { kind: 'external' }

    // Split first: `%23` and `%3F` inside a path are filename characters.
    const hash = url.indexOf('#')
    const fragment = hash < 0 ? '' : decode(url.slice(hash + 1))
    if (!image && hash >= 0 && !fragment.trim()) return { kind: 'anchor' }
    const path = decode(url.split(/[?#]/, 1)[0])
    if (!path) return image ? { kind: 'missing' } : { kind: 'file', relative: from, fragment }
    if (/^(?:[a-z]:|file:|vscode:|obsidian:|deepseek-file:|~\/|\/\/)/i.test(path) || path.includes('\\')) {
      return { kind: 'local' }
    }
    if (/\p{Cc}|:/u.test(path)) return { kind: 'unsupported' }
    const parts = path.startsWith('/') ? [] : from.split('/').slice(0, -1)
    for (const part of path.split('/')) {
      if (!part || part === '.') continue
      if (part === '..') {
        if (!parts.length) return { kind: 'local' }
        parts.pop()
      } else parts.push(part)
    }
    const relative = parts.join('/')
    if (isIgnored(relative)) return { kind: 'ignored' }
    if (!path.endsWith('/') && (files.has(relative) || docs.has(relative))) {
      return { kind: 'file', relative, fragment }
    }
    if (!image && directories.has(relative)) return { kind: 'file', relative, fragment }
    if ((root && path.startsWith(`${root}/`)) || /^\/(?:Users|home|private|tmp|var|etc|opt|mnt|Volumes|Applications|usr|root|Desktop|storage|sdcard)\//i.test(path)) {
      return { kind: 'local' }
    }
    return { kind: 'missing' }
  }

  return { docs, isIgnored, resolve }
}

// Only the main process reads bytes and checks the canonical path (including
// symlinks). Never use the editor's file:/remote fallback for a publish preview.
export async function readPublishImage(workspaceRoot: string, relative: string): Promise<string | undefined> {
  if (!/^(?:\/(?!\/)|[a-z]:\/)/i.test(workspaceRoot) || !/\.(?:png|jpe?g|webp|gif|avif|bmp|ico)$/i.test(relative) ||
      /[\\:]|\p{Cc}/u.test(relative) || relative.split('/').some((part) => !part || part === '.' || part === '..')) return
  try {
    const path = `${workspaceRoot.replace(/\/+$/, '')}/${relative}`
    const result = await window.kunGui?.readWorkspaceImage?.({ workspaceRoot, path })
    if (result?.ok && /^data:image\/(?:png|jpeg|webp|gif|avif|bmp|x-icon);base64,[a-z0-9+/]+=*$/i.test(result.dataUrl)) {
      return result.dataUrl
    }
  } catch {
    // Deleted, oversized, inaccessible, or outside the canonical workspace.
  }
}
