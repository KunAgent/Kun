import { Interpolant, Quaternion, QuaternionKeyframeTrack, type KeyframeTrack, type TypedArray } from 'three'

// glTF stores [incoming tangent, value, outgoing tangent] per key. Three's built-in
// InterpolateSmooth computes different tangents, so use the format's Hermite curve.
class GltfSpline extends Interpolant {
  private readonly rotation?: Quaternion

  constructor(track: KeyframeTrack, result?: TypedArray) {
    super(track.times, track.values, track.getValueSize() / 3, result)
    if (track instanceof QuaternionKeyframeTrack) this.rotation = new Quaternion()
  }

  override copySampleValue_(index: number) {
    return super.copySampleValue_(index * 3 + 1)
  }

  override interpolate_(next: number, start: number, time: number, end: number) {
    const { valueSize: width, sampleValues: values, resultBuffer: result } = this
    const dt = end - start
    const t = (time - start) / dt
    const right = t * t * (3 - 2 * t)
    const outgoing = t * (1 - t) ** 2 * dt
    const incoming = t * t * (t - 1) * dt
    const b = (next * 3 + 1) * width
    const a = b - 3 * width
    for (let i = 0; i < width; i++) {
      result[i] = (1 - right) * values[a + i] + right * values[b + i]
        + outgoing * values[a + width + i] + incoming * values[b - width + i]
    }
    this.rotation?.fromArray(result).normalize().toArray(result)
    return result
  }
}

// Match GLTFLoader's factory marker; Three copies this method when cloning a track.
const createInterpolant = Object.assign(function (this: KeyframeTrack, result?: TypedArray) {
  return new GltfSpline(this, result)
}, { isInterpolantFactoryMethodGLTFCubicSpline: true })

export function applyGltfSpline(track: KeyframeTrack) {
  Object.assign(track, { createInterpolant })
}
