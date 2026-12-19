import { recognizeLocalImage } from '../services/bundled-ocr'
import { SIMULATOR_LIMITS } from '@kun/remote-protocol'
import type { LocalSimulatorFrame, MobileNode } from '../../shared/local-simulator'
import { check } from './ios-tools'
import { hasSensitiveName, isSensitiveText, maxNodes, maxReply, normalized, safeText, type Size } from './observe-tree'
import type { Current } from './backend'

const unavailable = () => new Error('SIMULATOR_OBSERVATION_UNAVAILABLE')
const maxPixels = 8_000_000

export function ocrNodes(tsv: string, size: Size): MobileNode[] {
  if (Buffer.byteLength(tsv) > maxReply) return []
  const out: MobileNode[] = []
  let words: string[] = [], rect: ReturnType<typeof normalized>, visited = 0, sensitiveScreen = false
  const line = () => {
    const text = words.join(' '), compact = words.join('')
    // OCR lacks field semantics. If a credential heading is visible, adjacent
    // values may be separate lines (even unrelated OCR blocks); fail closed.
    if (hasSensitiveName(text) || hasSensitiveName(compact)) sensitiveScreen = true
    const label = !isSensitiveText(text) && !isSensitiveText(compact) ? safeText(text) : ''
    if (rect && label && out.length < maxNodes) out.push({ ...rect, label, identifier: '', role: 'text', enabled: true })
    rect = undefined; words = []
  }
  for (const row of tsv.split(/\r?\n/)) {
    if (++visited > 4_000) return []
    const [level, , , , , , x, y, width, height, confidence, ...text] = row.split('\t')
    if (level === '4') {
      line()
      rect = normalized({ x: Number(x), y: Number(y), width: Number(width), height: Number(height) }, size)
    } else if (level === '5' && confidence && Number(confidence) >= 0 && text.length) words.push(text.join(' '))
  }
  line()
  return sensitiveScreen ? [] : out
}

function encodedDimensions(bytes: Buffer): Size | undefined {
  if (bytes.length >= 24 && bytes.subarray(0, 16).equals(Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'))) {
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
  }
  if (bytes.length < 4 || bytes.readUInt16BE(0) !== 0xffd8) return
  // Bound the decoded image by its own dimensions, not only frame metadata.
  for (let i = 2; i + 4 <= bytes.length;) {
    if (bytes[i++] !== 0xff) return
    while (bytes[i] === 0xff) i++
    const marker = bytes[i++]
    if (marker === 0xda || marker === 0xd9 || i + 2 > bytes.length) return
    const size = bytes.readUInt16BE(i)
    if (size < 2 || i + size > bytes.length) return
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      if (size >= 8) return { width: bytes.readUInt16BE(i + 5), height: bytes.readUInt16BE(i + 3) }
      return
    }
    i += size
  }
}

export async function observeOcr(frame: LocalSimulatorFrame, current: Current): Promise<MobileNode[]> {
  check(current)
  if (frame.width * frame.height > maxPixels || frame.image.length > SIMULATOR_LIMITS.frameBytes) throw unavailable()
  const image = /^data:image\/(?:png|jpeg);base64,([A-Za-z0-9+/]+={0,2})$/.exec(frame.image)
  if (!image || image[1].length % 4) throw unavailable()
  const bytes = Buffer.from(image[1], 'base64')
  const dimensions = encodedDimensions(bytes)
  if (dimensions?.width !== frame.width || dimensions?.height !== frame.height) throw unavailable()
  const tsv = await recognizeLocalImage(bytes, current)
  return ocrNodes(tsv, frame)
}
