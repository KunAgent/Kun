import { HTML_FRAME_THUMBNAIL_MAX_BYTES, HtmlFrameThumbnailCache } from './html-frame-preview-budget'

// Keep only existing canvas captures, in memory and bounded across all workspaces.
const images = new HtmlFrameThumbnailCache()
const listeners = new Set<() => void>()
const pngDataUrl = /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/

function key(workspaceRoot: string, path: string): string {
  return JSON.stringify([workspaceRoot, path])
}

function notify(): void {
  for (const listener of listeners) listener()
}

export function subscribeToHtmlFrameThumbnails(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function getHtmlFrameThumbnail(workspaceRoot: string, path: string): string | undefined {
  return images.get(key(workspaceRoot, path))
}

export function shareHtmlFrameThumbnail(workspaceRoot: string, path: string, image: string): void {
  if (!workspaceRoot || !path || image.length > HTML_FRAME_THUMBNAIL_MAX_BYTES || !pngDataUrl.test(image)) return
  const id = key(workspaceRoot, path)
  if (images.get(id) === image) return
  images.set(id, image)
  // A write can also evict a different path. Subscribers compare their own snapshot.
  notify()
}

export function invalidateSharedHtmlFrameThumbnail(workspaceRoot: string, path: string): void {
  const id = key(workspaceRoot, path)
  if (!images.get(id)) return
  images.delete(id)
  notify()
}
