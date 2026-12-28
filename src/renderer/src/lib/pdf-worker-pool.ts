import type { PDFWorker } from 'pdfjs-dist/build/pdf.mjs'

export const PDF_WORKER_IDLE_DESTROY_MS = 30_000

type PdfWorkerConstructor = typeof import('pdfjs-dist/build/pdf.mjs').PDFWorker

let sharedWorker: PDFWorker | null = null
let activeLeases = 0
let idleTimer: ReturnType<typeof setTimeout> | null = null

function cancelIdleDestroy(): void {
  if (!idleTimer) return
  clearTimeout(idleTimer)
  idleTimer = null
}

function destroySharedWorkerNow(): boolean {
  cancelIdleDestroy()
  const worker = sharedWorker
  sharedWorker = null
  if (worker && !worker.destroyed) {
    try {
      worker.destroy()
      return true
    } catch {
      // Ignore worker teardown errors during unload or shutdown.
    }
  }
  return false
}

function scheduleIdleDestroy(): void {
  cancelIdleDestroy()
  if (activeLeases > 0 || !sharedWorker) return
  idleTimer = setTimeout(() => {
    idleTimer = null
    if (activeLeases === 0) destroySharedWorkerNow()
  }, PDF_WORKER_IDLE_DESTROY_MS)
}

export type PdfWorkerLease = {
  worker: PDFWorker
  release: () => void
}

/**
 * Borrows a shared PDF.js worker that destroys itself once all open documents
 * release it and stay idle for `PDF_WORKER_IDLE_DESTROY_MS`.
 */
export function acquireSharedPdfWorker(PDFWorkerCtor: PdfWorkerConstructor): PdfWorkerLease {
  cancelIdleDestroy()
  if (!sharedWorker || sharedWorker.destroyed) {
    sharedWorker = new PDFWorkerCtor()
  }
  const worker = sharedWorker
  activeLeases += 1
  let released = false
  return {
    worker,
    release: () => {
      if (released) return
      released = true
      activeLeases = Math.max(0, activeLeases - 1)
      if (activeLeases === 0) scheduleIdleDestroy()
    }
  }
}

export function disposeIdlePdfWorker(): boolean {
  return activeLeases === 0 && destroySharedWorkerNow()
}

export function hasActivePdfWorker(): boolean {
  return Boolean(sharedWorker && !sharedWorker.destroyed)
}
