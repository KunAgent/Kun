import * as THREE from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadDesignModel } from '../../../design/model-3d/load-model'
import { bufferSize, captureThumbnail, mountViewer } from './model-viewer'

vi.mock('../../../design/model-3d/load-model', () => ({ loadDesignModel: vi.fn() }))

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})

it('limits DPR, pixel count and the longest framebuffer edge independently', () => {
  expect(bufferSize(100, 50, 4)).toEqual([200, 100])
  expect(bufferSize(5000, 5000, 2)).toEqual([2048, 2048])
  expect(bufferSize(100, 10000, 2)).toEqual([30, 3072])
  expect(bufferSize(10000, 1, 2)).toEqual([3072, 1])
})

it('captures PNG synchronously at <=768px, shrinking or declining oversized results', () => {
  const source = { width: 2048, height: 1024 } as HTMLCanvasElement
  const prefix = 'data:image/png;base64,'
  const tooLong = prefix + 'a'.repeat(1_048_576)
  const valid = prefix + 'abcd'
  const drawImage = vi.fn()
  const toDataURL = vi.fn().mockReturnValue(tooLong).mockReturnValueOnce(tooLong).mockReturnValueOnce(valid)
  vi.stubGlobal('document', { createElement: () => ({ getContext: () => ({ drawImage }), toDataURL }) })
  expect(captureThumbnail(source)).toBe(valid)
  expect(drawImage).toHaveBeenNthCalledWith(1, source, 0, 0, 768, 384)
  expect(drawImage).toHaveBeenNthCalledWith(2, source, 0, 0, 512, 256)
  expect(toDataURL).toHaveBeenCalledWith('image/png')
  expect(captureThumbnail(source)).toBeNull()
  toDataURL.mockImplementation(() => { throw new Error('readback failed') })
  expect(captureThumbnail(source)).toBeNull()
})

describe('async preview lifecycle without a browser', () => {
  const scene = { version: 1, model: 'parts/assembly.glb' } as const
  const host = {} as HTMLDivElement

  function stubRead() {
    const bytes = new ArrayBuffer(8)
    const readDesignModel = vi.fn().mockResolvedValue({ ok: true, bytes })
    vi.stubGlobal('window', { kunGui: { readDesignModel }, removeEventListener: vi.fn() })
    return { bytes, readDesignModel }
  }

  it('reports missing preload support without invoking the parser', async () => {
    vi.stubGlobal('window', { kunGui: {}, removeEventListener: vi.fn() })
    const status = vi.fn()
    const thumbnail = vi.fn()
    const viewer = mountViewer(host, scene, '/workspace', status, thumbnail)
    await Promise.resolve()
    expect(status).toHaveBeenCalledExactlyOnceWith('read')
    expect(thumbnail).toHaveBeenCalledExactlyOnceWith(null)
    expect(loadDesignModel).not.toHaveBeenCalled()
    viewer.dispose()
  })

  it('skips reads for a discarded mount', async () => {
    const { readDesignModel } = stubRead()
    const viewer = mountViewer(host, scene, '/workspace', vi.fn(), vi.fn())
    viewer.dispose()
    await Promise.resolve()
    expect(readDesignModel).not.toHaveBeenCalled()
  })

  it('disposes a model that resolves after unmount, without notifying the next preview', async () => {
    const { bytes, readDesignModel } = stubRead()
    const geometry = new THREE.BoxGeometry()
    const dispose = vi.spyOn(geometry, 'dispose')
    let resolve!: (object: THREE.Object3D) => void
    const late = new Promise<THREE.Object3D>((done) => { resolve = done })
    vi.mocked(loadDesignModel).mockReturnValue(late)
    const status = vi.fn()
    const thumbnail = vi.fn()
    const viewer = mountViewer(host, scene, '/workspace', status, thumbnail)
    await vi.waitFor(() => expect(loadDesignModel).toHaveBeenCalledWith(bytes, scene.model))
    expect(readDesignModel).toHaveBeenCalledWith({ workspaceRoot: '/workspace', path: scene.model })
    viewer.dispose()
    resolve(new THREE.Mesh(geometry))
    await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(1))
    expect(status).not.toHaveBeenCalled()
    expect(thumbnail).not.toHaveBeenCalled()
  })

  it.each(['invalid', 'external', 'complex'])('maps %s to a viewer error with one null thumbnail', async (code) => {
    stubRead()
    vi.mocked(loadDesignModel).mockRejectedValue({ code })
    const status = vi.fn()
    const thumbnail = vi.fn()
    const viewer = mountViewer(host, scene, '/workspace', status, thumbnail)
    await vi.waitFor(() => expect(status).toHaveBeenCalledWith(code))
    viewer.dispose()
    expect(thumbnail).toHaveBeenCalledExactlyOnceWith(null)
  })
})
