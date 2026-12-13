export const pngBytes = 32 * 1024 * 1024
export type PngSize = { width: number; height: number }

const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
const invalid = (): never => { throw new Error('SIMULATOR_INVALID_FRAME') }
function header(bytes: Buffer): PngSize {
  if (!bytes.subarray(0, 8).equals(signature) || bytes.readUInt32BE(8) !== 13 ||
      bytes.toString('latin1', 12, 16) !== 'IHDR') invalid()
  const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20)
  if (!width || !height || width > 8192 || height > 8192 || width * height > 16_777_216) invalid()
  return { width, height }
}

export function pngSize(bytes: Buffer) {
  if (bytes.length < 57 || bytes.length > pngBytes) return invalid()
  const size = header(bytes)
  let hasData = false
  for (let offset = 33; offset + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(offset), end = offset + length + 12
    if (end > bytes.length) break
    const type = bytes.toString('latin1', offset + 4, offset + 8)
    if (type === 'IDAT' && length > 0) hasData = true
    if (type === 'IEND') {
      if (hasData && length === 0 && end === bytes.length) return size
      break
    }
    offset = end
  }
  return invalid()
}

// Read by chunk length rather than scanning for a signature or IEND in compressed pixels.
// Only one in-progress frame and one owned completion need to be retained by the caller.
export class PngFrames {
  private bytes = Buffer.alloc(0)
  private length = 0
  private boundary = 33
  private phase: 'header' | 'chunk' | 'body' | 'end' = 'header'
  private hasData = false
  private dimensions?: PngSize

  push(bytes: Buffer): { bytes: Buffer; dimensions: PngSize } | undefined {
    let latest: { bytes: Buffer; dimensions: PngSize } | undefined
    for (let offset = 0; offset < bytes.length;) {
      const size = Math.min(this.boundary - this.length, bytes.length - offset)
      const end = this.length + size
      if (end > this.bytes.length) {
        const grown = Buffer.allocUnsafe(Math.max(end, 4096, Math.min(pngBytes, this.bytes.length * 2)))
        this.bytes.copy(grown, 0, 0, this.length)
        this.bytes = grown
      }
      bytes.copy(this.bytes, this.length, offset, offset + size)
      this.length = end
      offset += size
      if (this.length < this.boundary) continue
      if (this.phase === 'header') {
        this.dimensions = header(this.bytes)
        this.phase = 'chunk'
        this.boundary += 8
      } else if (this.phase === 'chunk') {
        const length = this.bytes.readUInt32BE(this.length - 8)
        const type = this.bytes.toString('latin1', this.length - 4, this.length)
        this.boundary += length + 4
        if (this.boundary > pngBytes) invalid()
        if (type === 'IDAT' && length > 0) this.hasData = true
        if (type === 'IEND' && (length !== 0 || !this.hasData)) invalid()
        this.phase = type === 'IEND' ? 'end' : 'body'
      } else if (this.phase === 'body') {
        this.phase = 'chunk'
        this.boundary += 8
        if (this.boundary > pngBytes) invalid()
      } else {
        latest = { bytes: Buffer.from(this.bytes.subarray(0, this.length)), dimensions: this.dimensions! }
        this.length = 0
        this.boundary = 33
        this.phase = 'header'
        this.hasData = false
      }
    }
    return latest
  }
}
