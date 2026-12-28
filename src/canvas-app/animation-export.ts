import { APP_SANDBOX_MAX_MESSAGE_BYTES } from '../shared/app-sandbox'

export type MotionFormat = 'svg' | 'gif' | 'mp4'
export type ExportJob = {
  svg: SVGSVGElement
  duration: number
  format: MotionFormat
  compact: boolean
  signal: AbortSignal
  progress: (percent: number) => void
}

// The JSON-RPC relay limits the whole message, not just the base64 payload.
export const MAX_EXPORT_BYTES = Math.floor((APP_SANDBOX_MAX_MESSAGE_BYTES - 8192) / 4) * 3
export class ExportLimitError extends Error {}
export class UnsupportedCodecError extends Error {}

function checkSize(size: number): void {
  if (size > MAX_EXPORT_BYTES) throw new ExportLimitError()
}

export function samplingPlan(width: number, height: number, duration: number, gif: boolean, compact: boolean) {
  if (![width, height, duration].every(v => Number.isFinite(v) && v > 0)) throw new RangeError('Invalid recording dimensions')
  if (duration > 120_000) throw new ExportLimitError()
  const edge = gif ? (compact ? 480 : 800) : (compact ? 854 : 1280)
  const scale = Math.min(edge / Math.max(width, height), edge * 9 / 16 / Math.min(width, height))
  const even = (value: number) => Math.max(16, Math.round(value * scale / 2) * 2)
  const fps = gif ? (compact ? 8 : 12) : (compact ? 15 : 24)
  const frames = Math.max(3, Math.min(gif ? (compact ? 160 : 360) : 2880, Math.ceil(duration * fps / 1000)))
  return { width: even(width), height: even(height), frames, fps }
}

/** XML serialization omits SMIL's animated values. Seek the paused player and
 * freeze each animated property onto a detached copy, never the board itself. */
function frameSampler(svg: SVGSVGElement, width: number, height: number): (ms: number) => Blob {
  const copy = svg.cloneNode(true) as SVGSVGElement
  copy.setAttribute('width', String(width))
  copy.setAttribute('height', String(height))
  const animations = svg.querySelectorAll('animate, animateMotion')
  const setters: (() => void)[] = []
  copy.querySelectorAll('animate, animateMotion').forEach((animation, index) => {
    const target = animation.parentElement!
    const source = animations[index].parentNode as SVGGraphicsElement
    const attr = animation.getAttribute('attributeName')
    if (attr === 'viewBox') {
      setters.push(() => {
        const b = svg.viewBox.animVal
        copy.setAttribute('viewBox', `${b.x} ${b.y} ${b.width} ${b.height}`)
      })
    } else if (attr === 'opacity' || attr === 'stroke-dashoffset') {
      setters.push(() => target.setAttribute(attr, getComputedStyle(source).getPropertyValue(attr)))
    } else if (animation.localName === 'animateMotion') {
      setters.push(() => {
        const parent = source.parentNode as SVGGraphicsElement
        const local = parent.getCTM()!.inverse().multiply(source.getCTM()!)
        target.setAttribute('transform', `translate(${local.e} ${local.f})`)
      })
    }
    animation.remove()
  })
  const serializer = new XMLSerializer()
  return ms => {
    const previous = svg.getCurrentTime()
    try {
      svg.setCurrentTime(ms / 1000)
      for (const set of setters) set()
    } finally {
      // Restore before yielding to the browser, including on cancelled exports.
      svg.setCurrentTime(previous)
    }
    return new Blob([serializer.serializeToString(copy)], { type: 'image/svg+xml' })
  }
}

async function draw(ctx: CanvasRenderingContext2D, frame: Blob, signal: AbortSignal): Promise<void> {
  const image = new Image()
  const url = URL.createObjectURL(frame)
  try {
    image.src = url
    await image.decode()
    signal.throwIfAborted()
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height)
    ctx.drawImage(image, 0, 0)
  } finally {
    URL.revokeObjectURL(url)
  }
}

async function videoConfig(width: number, height: number, fps: number, duration: number) {
  if (typeof VideoEncoder === 'undefined') throw new UnsupportedCodecError()
  const bitrate = Math.min(2_500_000, Math.floor(MAX_EXPORT_BYTES * 6000 / duration), width * height * 4)
  const common = { width, height, framerate: fps, bitrate: Math.max(160_000, bitrate), latencyMode: 'realtime' as const }
  const avc = { ...common, codec: 'avc1.42001f', avc: { format: 'avc' as const } }
  const vp9 = { ...common, codec: 'vp09.00.31.08' }
  if ((await VideoEncoder.isConfigSupported(avc)).supported) return { codec: 'avc' as const, config: avc }
  if ((await VideoEncoder.isConfigSupported(vp9)).supported) return { codec: 'vp9' as const, config: vp9 }
  throw new UnsupportedCodecError()
}

export async function exportMotion({ svg, duration, format, compact, signal, progress }: ExportJob): Promise<Blob> {
  signal.throwIfAborted()
  if (format === 'svg') {
    const blob = new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml' })
    checkSize(blob.size)
    return blob
  }
  const gif = format === 'gif'
  const box = svg.viewBox.baseVal
  const { width, height, frames, fps } = samplingPlan(box.width, box.height, duration, gif, compact)
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: gif })!
  const sample = frameSampler(svg, width, height)
  const render = async (i: number) => {
    signal.throwIfAborted()
    await draw(ctx, sample(duration * i / (frames - 1)), signal)
    progress(Math.floor(99 * (i + 1) / frames))
  }
  try {
    if (gif) {
      const { GIFEncoder, quantize, applyPalette } = await import('gifenc')
      const encoder = GIFEncoder()
      // Quantize and release each frame instead of retaining an RGBA movie.
      const at = (i: number) => Math.round(i * duration / frames / 10) * 10
      for (let i = 0; i < frames; i++) {
        await render(i)
        const pixels = ctx.getImageData(0, 0, width, height).data
        const palette = quantize(pixels, compact ? 64 : 128, { format: 'rgb565' })
        encoder.writeFrame(applyPalette(pixels, palette), width, height, { palette, delay: at(i + 1) - at(i), repeat: 0 })
        checkSize(encoder.bytesView().byteLength)
      }
      encoder.finish()
      checkSize(encoder.bytesView().byteLength)
      return new Blob([new Uint8Array(encoder.bytesView())], { type: 'image/gif' })
    }
    const { codec, config } = await videoConfig(width, height, fps, duration)
    const { Muxer, ArrayBufferTarget } = await import('mp4-muxer')
    const target = new ArrayBufferTarget()
    const muxer = new Muxer({ target, video: { codec, width, height }, fastStart: 'in-memory' })
    let failure: Error | undefined
    let bytes = 0
    const encoder = new VideoEncoder({
      output(chunk, metadata) {
        try {
          bytes += chunk.byteLength
          checkSize(bytes)
          muxer.addVideoChunk(chunk, metadata)
        } catch (error) { failure = error as Error }
      },
      error(error) { failure = error }
    })
    try {
      encoder.configure(config)
      const at = (i: number) => Math.round(i * duration * 1000 / frames)
      for (let i = 0; i < frames; i++) {
        await render(i)
        if (failure) throw failure
        const frame = new VideoFrame(canvas, { timestamp: at(i), duration: at(i + 1) - at(i) })
        try {
          encoder.encode(frame, { keyFrame: i % (fps * 2) === 0 })
        } finally { frame.close() }
        if (encoder.encodeQueueSize >= 6) await encoder.flush()
      }
      await encoder.flush()
      if (failure) throw failure
      signal.throwIfAborted()
      muxer.finalize()
      checkSize(target.buffer.byteLength)
      return new Blob([target.buffer], { type: 'video/mp4' })
    } finally {
      if (encoder.state !== 'closed') encoder.close()
    }
  } finally {
    canvas.width = canvas.height = 0
  }
}
