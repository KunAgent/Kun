import { describe, expect, it } from 'vitest'
import {
  encodeRgbaFramesToGif,
  exportCanvasMotionGifBlob,
  exportCanvasMotionGifBytes,
  sampleMotionTimelineTimestamps
} from './canvas-motion-gif-export'

function solidRgbaFrame(width: number, height: number, r: number, g: number, b: number, a = 255): Uint8ClampedArray {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let i = 0; i < data.length; i += 4) {
    data[i] = r
    data[i + 1] = g
    data[i + 2] = b
    data[i + 3] = a
  }
  return data
}

describe('canvas-motion-gif-export (gifenc)', () => {
  it('samples timestamps across timeline duration and supports ping-pong mode', () => {
    const linear = sampleMotionTimelineTimestamps({ durationMs: 500, playback: 'loop' }, 10)
    expect(linear.timestampsMs[0]).toBe(0)
    expect(linear.timestampsMs[linear.timestampsMs.length - 1]).toBe(500)
    expect(linear.timestampsMs.length).toBe(6)

    const pingPong = sampleMotionTimelineTimestamps({ durationMs: 500, playback: 'ping-pong' }, 10)
    expect(pingPong.timestampsMs.length).toBe(10)
    expect(pingPong.timestampsMs[5]).toBe(500)
    expect(pingPong.timestampsMs[9]).toBe(100)
  })

  it('encodes RGBA frames into a valid GIF89a byte stream', () => {
    const bytes = encodeRgbaFramesToGif({
      width: 4,
      height: 4,
      frames: [
        { rgba: solidRgbaFrame(4, 4, 240, 80, 60), delayMs: 80 },
        { rgba: solidRgbaFrame(4, 4, 40, 140, 240), delayMs: 80 }
      ]
    })
    const header = String.fromCharCode(...bytes.slice(0, 6))
    expect(header).toBe('GIF89a')
    expect(bytes[bytes.length - 1]).toBe(0x3b)
  })

  it('exports a motion timeline through renderFrameRgba into GIF bytes and Blob', async () => {
    const seenTimes: number[] = []
    const bytes = await exportCanvasMotionGifBytes({
      timeline: { durationMs: 200, playback: 'once' },
      width: 2,
      height: 2,
      fps: 10,
      renderFrameRgba: (timeMs, w, h) => {
        seenTimes.push(timeMs)
        const shade = Math.min(255, Math.round((timeMs / 200) * 255))
        return solidRgbaFrame(w, h, shade, 120, 255 - shade)
      }
    })
    expect(seenTimes).toEqual([0, 100, 200])
    expect(String.fromCharCode(...bytes.slice(0, 6))).toBe('GIF89a')

    const blob = await exportCanvasMotionGifBlob({
      timeline: { durationMs: 100, playback: 'loop' },
      width: 2,
      height: 2,
      fps: 10,
      renderFrameRgba: (_t, w, h) => solidRgbaFrame(w, h, 30, 200, 120)
    })
    expect(blob.type).toBe('image/gif')
    expect(blob.size).toBeGreaterThan(20)
  })
})
