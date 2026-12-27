import { HTML_FRAME_THUMBNAIL_MAX_BYTES, HtmlFrameThumbnailCache } from './html-frame-preview-budget'

// A path is enough for a chat reference, not for a board: the same file can
// have several responsive layouts, historical snapshots and workspace roots.
export type ThumbnailVariant = { width: number; height: number; versionId?: string; updatedAt?: string }
const images = new HtmlFrameThumbnailCache()
const listeners = new Set<() => void>()
const pngDataUrl = /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/
const sourceKey = (root: string, path: string): string => JSON.stringify([root, path]) + ':'
export function thumbnailKey(root: string, path: string, variant?: ThumbnailVariant): string {
  return sourceKey(root, path) + (variant ? JSON.stringify([
    variant.width, variant.height, variant.versionId, variant.updatedAt
  ]) : '')
}

export function subscribeToHtmlFrameThumbnails(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function getHtmlFrameThumbnail(root: string, path: string, variant?: ThumbnailVariant): string | undefined {
  if (variant) return images.get(thumbnailKey(root, path, variant))
  return images.latestMatching(sourceKey(root, path))
}

export function shareHtmlFrameThumbnail(root: string, path: string, image: string, variant?: ThumbnailVariant): void {
  if (!root || !path || image.length > HTML_FRAME_THUMBNAIL_MAX_BYTES || !pngDataUrl.test(image)) return
  const id = thumbnailKey(root, path, variant)
  if (images.get(id) === image) return
  images.set(id, image)
  // A write can also evict a different path. Subscribers compare their own snapshot.
  for (const listener of listeners) listener()
}

export function invalidateSharedHtmlFrameThumbnail(root: string, path: string): void {
  if (images.deleteMatching(sourceKey(root, path))) for (const listener of listeners) listener()
}
