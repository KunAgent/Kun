import { GIFEncoder, applyPalette, quantize } from 'gifenc'
import type { CanvasMotionTimeline } from './canvas-motion-types'

export const DEFAULT_MOTION_GIF_FPS = 24
export const MAX_MOTION_GIF_FPS = 60
export const MAX_MOTION_GIF_FRAMES = 300
export const MAX_MOTION_GIF_COLORS = 256

export type MotionGifRgbaFrame = {
  rgba: Uint8Array | Uint8ClampedArray
  delayMs: number
}

export type EncodeRgbaFramesToGifOptions = {
  width: number
  height: number
  frames: readonly MotionGifRgbaFrame[]
  /** 0 = loop forever, -1 = play once, N > 0 = repeat N times. Defaults to 0. */
  repeat?: number
  /** Palette size (2..256). Defaults to 256. */
  maxColors?: number
}

export type MotionGifSampleSchedule = {
  fps: number
  frameDelayMs: number
  timestampsMs: number[]
}

export type ExportCanvasMotionGifOptions = {
  timeline: Pick<CanvasMotionTimeline, 'durationMs' | 'playback'>
  width: number
  height: number
  fps?: number
  maxFrames?: number
  maxColors?: number
  renderFrameRgba: (timeMs: number, width: number, height: number) => Promise<Uint8Array | Uint8ClampedArray> | Uint8Array | Uint8ClampedArray
}

export function sampleMotionTimelineTimestamps(
  timeline: Pick<CanvasMotionTimeline, 'durationMs' | 'playback'>,
  fps = DEFAULT_MOTION_GIF_FPS,
  maxFrames = MAX_MOTION_GIF_FRAMES
): MotionGifSampleSchedule {
  const safeFps = Math.max(1, Math.min(MAX_MOTION_GIF_FPS, Math.round(fps)))
  const safeMaxFrames = Math.max(1, Math.min(MAX_MOTION_GIF_FRAMES, Math.round(maxFrames)))
  const durationMs = Math.max(0, Math.round(timeline.durationMs))

  if (durationMs === 0) {
    return { fps: safeFps, frameDelayMs: Math.round(1000 / safeFps), timestampsMs: [0] }
  }

  const rawCount = Math.max(2, Math.ceil((durationMs / 1000) * safeFps) + 1)
  const frameCount = Math.min(rawCount, safeMaxFrames)
  const stepMs = durationMs / Math.max(1, frameCount - 1)
  const forward: number[] = []
  for (let i = 0; i < frameCount; i += 1) {
    forward.push(i === frameCount - 1 ? durationMs : Math.round(i * stepMs))
  }

  const timestampsMs = timeline.playback === 'ping-pong' && forward.length > 2
    ? [...forward, ...forward.slice(1, -1).reverse()].slice(0, safeMaxFrames)
    : forward

  const effectiveDelayMs = Math.max(20, Math.round(stepMs))
  return {
    fps: safeFps,
    frameDelayMs: effectiveDelayMs,
    timestampsMs
  }
}

export function encodeRgbaFramesToGif(options: EncodeRgbaFramesToGifOptions): Uint8Array {
  const width = Math.max(1, Math.round(options.width))
  const height = Math.max(1, Math.round(options.height))
  if (options.frames.length === 0) {
    throw new Error('GIF export requires at least one frame')
  }
  const expectedLength = width * height * 4
  const maxColors = Math.max(2, Math.min(MAX_MOTION_GIF_COLORS, Math.round(options.maxColors ?? MAX_MOTION_GIF_COLORS)))
  const repeat = options.repeat ?? 0

  const gif = GIFEncoder()
  for (let i = 0; i < options.frames.length; i += 1) {
    const frame = options.frames[i]
    if (frame.rgba.length !== expectedLength) {
      throw new Error(`Frame ${i} RGBA byte length (${frame.rgba.length}) does not match ${width}x${height}x4 (${expectedLength})`)
    }
    const palette = quantize(frame.rgba, maxColors, { format: 'rgba4444' })
    const index = applyPalette(frame.rgba, palette, 'rgba4444')
    gif.writeFrame(index, width, height, {
      palette,
      delay: Math.max(20, Math.round(frame.delayMs)),
      repeat: i === 0 ? repeat : undefined
    })
  }
  gif.finish()
  return gif.bytes()
}

export async function exportCanvasMotionGifBytes(
  options: ExportCanvasMotionGifOptions
): Promise<Uint8Array> {
  const schedule = sampleMotionTimelineTimestamps(
    options.timeline,
    options.fps ?? DEFAULT_MOTION_GIF_FPS,
    options.maxFrames ?? MAX_MOTION_GIF_FRAMES
  )
  const width = Math.max(1, Math.round(options.width))
  const height = Math.max(1, Math.round(options.height))
  const frames: MotionGifRgbaFrame[] = []

  for (const timeMs of schedule.timestampsMs) {
    const rgba = await options.renderFrameRgba(timeMs, width, height)
    frames.push({ rgba, delayMs: schedule.frameDelayMs })
  }

  const repeat = options.timeline.playback === 'once' ? -1 : 0
  return encodeRgbaFramesToGif({
    width,
    height,
    frames,
    repeat,
    maxColors: options.maxColors
  })
}

export async function exportCanvasMotionGifBlob(
  options: ExportCanvasMotionGifOptions
): Promise<Blob> {
  const bytes = await exportCanvasMotionGifBytes(options)
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return new Blob([copy.buffer], { type: 'image/gif' })
}
