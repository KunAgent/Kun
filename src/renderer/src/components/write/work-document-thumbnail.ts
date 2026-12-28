import type { ReadingPosition } from '../../write/work-reading-position'
import { renderPdfThumbnail } from '../../lib/render-pdf-thumbnail'
import { writeWorkspaceRootKey } from '../../write/write-workspace-store-helpers'

export type Thumbnail = { kind: 'pdf'; url: string } | { kind: 'text'; text: string; chapter?: string } | null
export type ThumbnailInput = {
  workspaceRoot: string
  path: string
  position?: ReadingPosition
  mtimeMs?: number
  size?: number
}

const PDF_LIMIT = 24 * 1024 * 1024
const MAX_RASTERS = 24

// Bound simultaneous reads and rasterization even when moving rapidly down a tree.
let running = 0
const queue: Array<() => void> = []
function schedule<T>(job: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const run = (): void => {
      running++
      void job().then(resolve, reject).finally(() => { running--; queue.shift()?.() })
    }
    if (running < 2) run()
    else queue.push(run)
  })
}

// Scroll position is approximate. Scan lines rather than parsing the entire document
// into an AST just to find the last heading before the bookmark.
function chapterAt(content: string, ratio: number): string | undefined {
  const offset = Math.floor(content.length * ratio)
  let fence = ''
  let chapter: string | undefined
  let previous = ''
  let yaml = false
  for (let start = 0; start <= offset && start < content.length;) {
    const end = content.indexOf('\n', start)
    const line = content.slice(start, end < 0 ? undefined : end).trimEnd()
    const first = start === 0
    start = end < 0 ? content.length : end + 1
    if (first && line === '---') { yaml = true; continue }
    if (yaml) { if (line === '---' || line === '...') yaml = false; continue }
    const delimiter = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1]
    if (fence) {
      if (delimiter?.startsWith(fence) && line.trim() === delimiter) fence = ''
      continue
    }
    if (delimiter) { fence = delimiter; previous = ''; continue }
    const heading = /^ {0,3}#{1,6}\s+(.+)/.exec(line)?.[1] ?? (/^ {0,3}(?:=+|-+)$/.test(line) ? previous : '')
    if (heading) chapter = heading.slice(0, 240).replace(/\s+#+$/, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[*`]/g, '').trim()
    previous = heading ? '' : line.trim()
  }
  return chapter || undefined
}

// A cover and its bookmark have different render lifetimes, but share one read.
// Source bytes live only while mounted. Only versioned PDF rasters survive release.
type Source = { users: number; read?: Promise<string>; stale?: boolean }
type Request = { users: number; result: Promise<Thumbnail>; controller: AbortController }
const sources = new Map<string, Source>()
const pending = new Map<string, Request>()
const rasters = new Map<string, string>()

export function requestThumbnail({ workspaceRoot, path, position, size, mtimeMs }: ThumbnailInput, draft?: string) {
  const pdf = /\.pdf$/i.test(path)
  const page = position?.page ?? 1
  const ratio = position?.ratio ?? 0
  const root = writeWorkspaceRootKey(workspaceRoot)
  const file = writeWorkspaceRootKey(path)
  const valid = root && file.startsWith(root.endsWith('/') ? root : `${root}/`) &&
    !file.split('/').includes('..') && /\.(md|mdx|markdown|pdf)$/i.test(file)
  const sourceKey = JSON.stringify([root, file, mtimeMs, size])
  const key = JSON.stringify([sourceKey, pdf ? page : ratio])
  const disk = draft == null
  const cacheable = disk && pdf && Number.isFinite(mtimeMs)
  const source: Source = (disk && sources.get(sourceKey)) || { users: 0 }
  if (disk) sources.set(sourceKey, source)
  source.users++

  const read = async (): Promise<string> => {
    if (pdf) {
      const result = await window.kunGui.readWorkspacePdf({ workspaceRoot, path, maxBytes: PDF_LIMIT })
      if (!result.ok || result.size > PDF_LIMIT) return ''
      // A directory listing can lag a write. Never associate new bytes with an old version.
      if ((mtimeMs != null && result.mtimeMs != null && result.mtimeMs !== mtimeMs) ||
          (size != null && result.size != null && result.size !== size)) source.stale = true
      return result.dataBase64
    }
    const result = await window.kunGui.readWorkspaceFile({ workspaceRoot, path })
    return result.ok ? result.content : ''
  }
  const load = async (): Promise<Thumbnail> => {
    const { signal } = current.controller
    if (!valid || signal.aborted || (disk && pdf && size != null && size > PDF_LIMIT)) return null
    const cached = cacheable && rasters.get(key)
    if (cached) return { kind: 'pdf', url: cached }
    const content = draft ?? await (source.read ??= read())
    if (!content || signal.aborted) return null
    if (pdf) {
      if (content.length > PDF_LIMIT * 4 / 3) return null
      const url = await renderPdfThumbnail(content, page, 400, signal)
      if (!url || signal.aborted) return null
      if (cacheable && !source.stale) {
        rasters.set(key, url)
        if (rasters.size > MAX_RASTERS) rasters.delete(rasters.keys().next().value!)
      }
      return { kind: 'pdf', url }
    }
    // Keep enough trailing content to fill a page even at the end.
    const offset = Math.floor(Math.max(0, content.length - 800) * ratio)
    const start = offset ? Math.max(offset - 128, content.lastIndexOf('\n', offset) + 1) : 0
    return { kind: 'text', text: content.slice(start, start + 4096), chapter: ratio ? chapterAt(content, ratio) : undefined }
  }
  // Never key a draft by its disk version or retain its contents in the cache.
  let request = disk ? pending.get(key) : undefined
  if (!request) {
    request = { users: 0, controller: new AbortController(), result: Promise.resolve().then(() => schedule(load)).catch(() => null) }
    if (disk) pending.set(key, request)
  }
  const current = request
  current.users++
  let released = false
  return {
    result: current.result,
    release: () => {
      if (released) return
      released = true
      if (--source.users === 0 && disk) sources.delete(sourceKey)
      if (--current.users === 0) {
        current.controller.abort()
        if (disk) pending.delete(key)
      }
    }
  }
}
