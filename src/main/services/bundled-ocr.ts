import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { Worker } from 'node:worker_threads'

const require = createRequire(import.meta.url)
const unpacked = (path: string) => path.replace(/([/\\])app\.asar([/\\])/, '$1app.asar.unpacked$2')
const unavailable = () => new Error('SIMULATOR_OBSERVATION_UNAVAILABLE')

// Callers validate encoded dimensions and size before starting this worker.
// Only the packaged LSTM model is used. No download, cache or model request.
export async function recognizeLocalImage(bytes: Buffer, current: () => boolean): Promise<string> {
  if (!current()) throw unavailable()
  const runtime = dirname(require.resolve('tesseract.js/package.json'))
  const model = join(dirname(require.resolve('@tesseract.js-data/eng/package.json')), '4.0.0')
  // Use the bundled Node worker protocol so that startup, not just recognition,
  // can be cancelled. The public createWorker promise exposes no startup handle.
  const worker = new Worker(unpacked(join(runtime, 'src/worker-script/node/index.js')), {
    stdout: true, stderr: true
  })
  worker.stdout.resume(); worker.stderr.resume()
  try {
    return await new Promise<string>((resolve, reject) => {
      const steps: [string, unknown][] = [
        // The v7 Node core loader checks for the numeric LSTM-only OEM (not a boolean).
        ['load', { options: { lstmOnly: 1 } }],
        ['loadLanguage', { langs: 'eng', options: { langPath: unpacked(model), cacheMethod: 'none', gzip: true } }],
        ['initialize', { langs: 'eng', oem: 1, config: {} }],
        ['recognize', { image: bytes, options: { tessedit_pageseg_mode: '11', user_defined_dpi: '150' }, output: { text: false, tsv: true } }]
      ]
      let step = 0, done = false
      const finish = (tsv?: string) => {
        if (done) return
        done = true
        clearTimeout(timeout); clearInterval(watch)
        if (tsv !== undefined && current()) resolve(tsv)
        else reject(unavailable())
      }
      const send = () => {
        if (!current()) { finish(); return }
        const [action, payload] = steps[step]
        try { worker.postMessage({ workerId: 'local-ocr', jobId: String(step), action, payload }) } catch { finish() }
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
        else finish(typeof message.data?.tsv === 'string' ? message.data.tsv : undefined)
      })
      send()
    })
  } finally { await worker.terminate() }
}
