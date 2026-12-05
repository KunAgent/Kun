import { ClipboardItem, clipboard, nativeImage } from 'electron'

const PREFERRED_IMAGE_MIME_TYPES = ['image/png', 'image/jpeg'] as const

function isPreferredImageMimeType(type: string): boolean {
  return type === 'image/png' || type === 'image/jpeg'
}

/**
 * Electron 44 replaced synchronous clipboard image/object helpers with the
 * async W3C-aligned Clipboard API (`clipboard.read()` / `clipboard.write()`).
 */
export async function readClipboardNativeImage(): Promise<Electron.NativeImage> {
  const items = await clipboard.read()
  const candidates: Array<{ item: Electron.ClipboardItem; type: string }> = []

  for (const preferred of PREFERRED_IMAGE_MIME_TYPES) {
    for (const item of items) {
      if (item.types.includes(preferred)) candidates.push({ item, type: preferred })
    }
  }
  for (const item of items) {
    for (const type of item.types) {
      if (type.startsWith('image/') && !isPreferredImageMimeType(type)) {
        candidates.push({ item, type })
      }
    }
  }

  for (const { item, type } of candidates) {
    const payload = await item.getType(type)
    if (!payload || typeof (payload as Blob).arrayBuffer !== 'function') continue
    const buffer = Buffer.from(await (payload as Blob).arrayBuffer())
    if (!buffer.length) continue
    const decoded = nativeImage.createFromBuffer(buffer)
    if (!decoded.isEmpty()) return decoded
  }

  return nativeImage.createEmpty()
}

export async function writeClipboardNativeImage(image: Electron.NativeImage): Promise<void> {
  const png = image.toPNG()
  if (!png.length) throw new Error('Clipboard image could not be encoded as PNG.')
  await clipboard.write([
    new ClipboardItem({
      'image/png': new Blob([new Uint8Array(png)], { type: 'image/png' })
    })
  ])
}

export async function writeClipboardRichText(data: { html: string; text: string }): Promise<void> {
  await clipboard.write([
    new ClipboardItem({
      'text/html': data.html,
      'text/plain': data.text
    })
  ])
}
