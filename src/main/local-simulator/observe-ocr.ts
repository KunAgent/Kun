import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { SIMULATOR_LIMITS } from '@kun/remote-protocol'
import type { LocalSimulatorFrame, MobileNode } from '../../shared/local-simulator'
import { check } from './ios-tools'
import { hasSensitiveName, isSensitiveText, maxNodes, maxReply, normalized, safeText, type Size } from './observe-tree'
import type { Current } from './backend'

const require = createRequire(import.meta.url)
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

const unpacked = (path: string) => path.replace(/([/\\])app\.asar([/\\])/, '$1app.asar.unpacked$2')
export async function observeOcr(frame: LocalSimulatorFrame, current: Current): Promise<MobileNode[]> {
  check(current)
  if (frame.width * frame.height > maxPixels || frame.image.length > SIMULATOR_LIMITS.frameBytes) throw unavailable()
  const image = /^data:image\/(?:png|jpeg);base64,([A-Za-z0-9+/]+={0,2})$/.exec(frame.image)
  if (!image || image[1].length % 4) throw unavailable()
  const bytes = Buffer.from(image[1], 'base64')
  const dimensions = encodedDimensions(bytes)
  if (dimensions?.width !== frame.width || dimensions?.height !== frame.height) throw unavailable()
  const runtime = dirname(require.resolve('tesseract.js/package.json'))
  const model = join(dirname(require.resolve('@tesseract.js-data/eng/package.json')), '4.0.0')
  // Use the bundled Node worker protocol so that startup, not just recognition,
  // can be cancelled. The public createWorker promise exposes no startup handle.
  const worker = new Worker(unpacked(join(runtime, 'src/worker-script/node/index.js')), {
    stdout: true, stderr: true
  })
  worker.stdout.resume(); worker.stderr.resume()
  try {
    return await new Promise<MobileNode[]>((resolve, reject) => {
      const steps: [string, unknown][] = [
        // The v7 Node core loader checks for the numeric LSTM-only OEM (not a boolean).
        ['load', { options: { lstmOnly: 1 } }],
        ['loadLanguage', { langs: 'eng', options: { langPath: unpacked(model), cacheMethod: 'none', gzip: true } }],
        ['initialize', { langs: 'eng', oem: 1, config: {} }],
        ['recognize', { image: bytes, options: { tessedit_pageseg_mode: '11', user_defined_dpi: '150' }, output: { text: false, tsv: true } }]
      ]
      let step = 0, done = false
      const finish = (nodes?: MobileNode[]) => {
        if (done) return
        done = true
        clearTimeout(timeout); clearInterval(watch)
        if (nodes && current()) resolve(nodes)
        else reject(unavailable())
      }
      const send = () => {
        if (!current()) { finish(); return }
        const [action, payload] = steps[step]
        try { worker.postMessage({ workerId: 'mobile-ocr', jobId: String(step), action, payload }) } catch { finish() }
      }
      const timeout = setTimeout(finish, 20_000)
      const watch = setInterval(() => { if (!current()) finish() }, 50)
      timeout.unref(); watch.unref()
      worker.once('error', () => finish())
      worker.once('exit', () => finish())
      worker.on('message', (message: { jobId?: string; status?: string; data?: { tsv?: string } }) => {
        if (done) return
        if (!current() || message.jobId !== String(step)) { finish(); return }
        if (message.status === 'progress') return
        if (message.status !== 'resolve') { finish(); return }
        if (++step < steps.length) send()
        else finish(typeof message.data?.tsv === 'string' ? ocrNodes(message.data.tsv, frame) : undefined)
      })
      send()
    })
  } finally { await worker.terminate() }
}
