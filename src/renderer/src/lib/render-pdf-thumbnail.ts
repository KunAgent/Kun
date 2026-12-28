function bytesFromBase64(value: string): Uint8Array {
  const binary = atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}

/** Paint just one page, preserving the shared worker used by the main viewer. */
export async function renderPdfThumbnail(
  dataBase64: string, pageNumber: number, width: number, signal?: AbortSignal
): Promise<string> {
  if (signal?.aborted) return ''
  const [{ getDocument, GlobalWorkerOptions, PDFWorker }, worker, { acquireSharedPdfWorker }] = await Promise.all([
    import('pdfjs-dist/build/pdf.mjs'),
    import('pdfjs-dist/build/pdf.worker.mjs?url'),
    import('./pdf-worker-pool')
  ])
  if (signal?.aborted) return ''
  if (!GlobalWorkerOptions.workerSrc) GlobalWorkerOptions.workerSrc = worker.default
  const workerLease = acquireSharedPdfWorker(PDFWorker)
  let task: ReturnType<typeof getDocument> | undefined
  let rendering: { cancel(): void } | undefined
  // Destroying a loading task does not always settle its promise. Unblock the
  // queue even when a document is still waiting on the worker (e.g. password).
  let stop!: () => void
  const aborted = new Promise<undefined>((resolve) => { stop = () => resolve(undefined) })
  const cancel = (): void => {
    stop()
    rendering?.cancel()
  }
  try {
    task = getDocument({
      data: bytesFromBase64(dataBase64),
      worker: workerLease.worker,
      isEvalSupported: false
    })
    signal?.addEventListener('abort', cancel, { once: true })
    const pdf = await Promise.race([task.promise, aborted])
    if (!pdf || signal?.aborted) return ''
    const page = await Promise.race([pdf.getPage(Math.max(1, Math.min(pdf.numPages, pageNumber))), aborted])
    if (!page || signal?.aborted) return ''
    const base = page.getViewport({ scale: 1 })
    const viewport = page.getViewport({ scale: Math.min(width / base.width, 2 * width / base.height) })
    const canvas = document.createElement('canvas')
    canvas.width = Math.ceil(viewport.width)
    canvas.height = Math.ceil(viewport.height)
    const context = canvas.getContext('2d')
    if (!context) return ''
    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, canvas.width, canvas.height)
    const render = page.render({ canvasContext: context, viewport })
    rendering = render
    await Promise.race([render.promise, aborted])
    return signal?.aborted ? '' : canvas.toDataURL('image/webp', 0.82)
  } catch (error) {
    if (signal?.aborted) return ''
    throw error
  } finally {
    signal?.removeEventListener('abort', cancel)
    try {
      await task?.destroy()
    } finally {
      workerLease.release()
    }
  }
}
