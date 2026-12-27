import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { app } from 'electron'
import { WebCapabilityConfig } from '../../kun/src/contracts/capabilities.js'
import type { DesktopReadJob } from '../../kun/src/adapters/tool/web-reader-worker.js'
import type { AppSettingsV1 } from '../shared/app-settings'
import type { ReaderPage } from '../shared/web-reader'
import { resolveSettingsDataDir } from './legacy-provider-settings-migration'

export async function readerPolicy(settings: AppSettingsV1): Promise<WebCapabilityConfig> {
  // Read only the managed runtime's effective network policy. Never pass the rest
  // of config.json, provider keys, or the renderer's idea of policy to a worker.
  const path = join(resolveSettingsDataDir(settings), 'config.json')
  const config = JSON.parse(await readFile(path, 'utf8'))
  const web = WebCapabilityConfig.parse(config?.capabilities?.web)
  if (!web.enabled || !web.fetchEnabled) throw new Error('Web reading is disabled')
  return web
}

export function runReaderJob(job: DesktopReadJob, signal: AbortSignal): Promise<ReaderPage> {
  signal.throwIfAborted()
  const root = app.isPackaged ? app.getAppPath().replace(/app\.asar$/, 'app.asar.unpacked') : app.getAppPath()
  const entry = join(root, 'kun/dist/adapters/tool/web-reader-worker.js')
  return new Promise((resolve, reject) => {
    const worker = new Worker(entry, {
      workerData: { kind: 'kun-reader', job }, env: {}, execArgv: [],
      resourceLimits: { maxOldGenerationSizeMb: 192 }
    })
    const abort = (): void => finish(new Error('Web reading cancelled or timed out'))
    const timer = setTimeout(abort, job.html === undefined ? 25_000 : 8_000)
    let done = false
    function finish(error?: Error, page?: ReaderPage): void {
      if (done) return
      done = true
      signal.removeEventListener('abort', abort)
      clearTimeout(timer)
      void worker.terminate()
      if (error || !page?.text.trim()) reject(error ?? new Error('No readable content'))
      else resolve(page)
    }
    signal.addEventListener('abort', abort, { once: true })
    worker.once('message', ({ page, error }) => finish(error ? new Error(error) : undefined, page))
    worker.once('error', error => finish(error instanceof Error ? error : new Error('Reader worker failed')))
    worker.once('exit', () => finish(new Error('Reader worker exited without a result')))
  })
}
