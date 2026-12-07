import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  class MockClipboardItem {
    readonly items: Record<string, unknown>
    readonly types: string[]

    constructor(items: Record<string, unknown>) {
      this.items = items
      this.types = Object.keys(items)
    }

    async getType(type: string) {
      if (!(type in this.items)) throw new Error(`Missing type: ${type}`)
      return this.items[type]
    }
  }

  return {
    ClipboardItem: MockClipboardItem,
    clipboard: {
      read: vi.fn(),
      write: vi.fn()
    },
    nativeImage: {
      createEmpty: vi.fn(() => ({ isEmpty: () => true })),
      createFromBuffer: vi.fn()
    }
  }
})

vi.mock('electron', () => ({
  ClipboardItem: mocks.ClipboardItem,
  clipboard: mocks.clipboard,
  nativeImage: mocks.nativeImage
}))

import {
  readClipboardNativeImage,
  writeClipboardNativeImage,
  writeClipboardRichText
} from './electron-clipboard'

describe('electron-clipboard helpers', () => {
  beforeEach(() => {
    mocks.clipboard.read.mockReset()
    mocks.clipboard.write.mockReset()
    mocks.clipboard.write.mockResolvedValue(undefined)
    mocks.nativeImage.createEmpty.mockClear()
    mocks.nativeImage.createFromBuffer.mockReset()
  })

  it('prefers image/png over other image MIME types when reading clipboard images', async () => {
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47])
    const jpegBytes = Buffer.from([0xff, 0xd8, 0xff])
    const expectedImage = { isEmpty: () => false, toPNG: () => pngBytes }
    mocks.clipboard.read.mockResolvedValue([
      new mocks.ClipboardItem({
        'image/jpeg': new Blob([jpegBytes], { type: 'image/jpeg' }),
        'image/png': new Blob([pngBytes], { type: 'image/png' })
      })
    ])
    mocks.nativeImage.createFromBuffer.mockReturnValue(expectedImage)

    const result = await readClipboardNativeImage()

    expect(result).toBe(expectedImage)
    expect(mocks.nativeImage.createFromBuffer).toHaveBeenCalledWith(pngBytes)
  })

  it('falls back to other image MIME types when preferred types are absent or empty', async () => {
    const webpBytes = Buffer.from('RIFFwebp')
    const decoded = { isEmpty: () => false, toPNG: () => Buffer.from('png') }
    mocks.clipboard.read.mockResolvedValue([
      new mocks.ClipboardItem({
        'image/jpeg': new Blob([Buffer.from('bad-jpeg')], { type: 'image/jpeg' }),
        'image/webp': new Blob([webpBytes], { type: 'image/webp' })
      })
    ])
    mocks.nativeImage.createFromBuffer
      .mockReturnValueOnce({ isEmpty: () => true })
      .mockReturnValueOnce(decoded)

    const result = await readClipboardNativeImage()

    expect(result).toBe(decoded)
    expect(mocks.nativeImage.createFromBuffer).toHaveBeenNthCalledWith(2, webpBytes)
  })

  it('returns an empty NativeImage when the clipboard contains no decodable image', async () => {
    mocks.clipboard.read.mockResolvedValue([
      new mocks.ClipboardItem({ 'text/plain': new Blob(['hello'], { type: 'text/plain' }) })
    ])

    const result = await readClipboardNativeImage()

    expect(result.isEmpty()).toBe(true)
    expect(mocks.nativeImage.createEmpty).toHaveBeenCalledOnce()
  })

  it('writes a PNG ClipboardItem without mixing in text or HTML formats', async () => {
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a])
    await writeClipboardNativeImage({
      toPNG: () => pngBytes
    } as Electron.NativeImage)

    expect(mocks.clipboard.write).toHaveBeenCalledOnce()
    const [items] = mocks.clipboard.write.mock.calls[0] as [Array<InstanceType<typeof mocks.ClipboardItem>>]
    expect(items).toHaveLength(1)
    expect(items[0]?.types).toEqual(['image/png'])
    const blob = await items[0]?.getType('image/png') as Blob
    expect(blob).toBeInstanceOf(Blob)
    expect(Buffer.from(await blob.arrayBuffer())).toEqual(pngBytes)
  })

  it('throws when trying to copy an image with empty PNG bytes', async () => {
    await expect(
      writeClipboardNativeImage({ toPNG: () => Buffer.alloc(0) } as Electron.NativeImage)
    ).rejects.toThrow('Clipboard image could not be encoded as PNG.')
    expect(mocks.clipboard.write).not.toHaveBeenCalled()
  })

  it('writes HTML and plain text together as a single ClipboardItem', async () => {
    await writeClipboardRichText({ html: '<p>Hello</p>', text: 'Hello' })

    expect(mocks.clipboard.write).toHaveBeenCalledOnce()
    const [items] = mocks.clipboard.write.mock.calls[0] as [Array<InstanceType<typeof mocks.ClipboardItem>>]
    expect(items).toHaveLength(1)
    expect(items[0]?.types).toEqual(['text/html', 'text/plain'])
    expect(await items[0]?.getType('text/html')).toBe('<p>Hello</p>')
    expect(await items[0]?.getType('text/plain')).toBe('Hello')
  })
})
