import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BLENDER_RECHECK_EVENT, BLENDER_STARTER, type BlenderPreview } from '@shared/design-blender'
import { DesignBoard3dPreview } from '../DesignBoard3dPreview'
import DesignModelViewer from './DesignModelViewer'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('./DesignModelViewer', () => ({ default: () => null }))
vi.mock('./model-viewer', () => ({ captureThumbnail: () => 'cycles-thumb' }))

const scene = BLENDER_STARTER
const ready = { ok: true, engine: 'Blender', image: 'cycles.png' } as const
const previewBlender = vi.fn<() => Promise<BlenderPreview>>()
const exportBlender = vi.fn()
const blenderStatus = vi.fn()
const onThumbnail = vi.fn()
const board = (interactive = true, data = scene) => createElement(DesignBoard3dPreview, {
  workspaceRoot: '/project', title: 'Lamp/1', interactive, scene: data, onThumbnail
})
let view: ReactTestRenderer
const start = async (interactive = true) => {
  await act(async () => { view = create(board(interactive)) })
  await act(async () => { await vi.dynamicImportSettled() })
}
const render = async () => act(async () => { await vi.advanceTimersByTimeAsync(101) })
const click = async (text: string) => act(async () => {
  view.root.findAllByType('button').find(button => button.children.includes(text))!.props.onClick()
})

beforeEach(() => {
  vi.resetAllMocks()
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('window', Object.assign(new EventTarget(), { kunGui: { previewBlender, exportBlender, blenderStatus } }))
  previewBlender.mockResolvedValue(ready)
  exportBlender.mockResolvedValue({ ok: true })
  blenderStatus.mockResolvedValue({ engine: 'Blender', version: '4.5' })
})
afterEach(async () => {
  await act(async () => view?.unmount())
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('keeps early WebGL pixels private until native failure, then rechecks and exports the displayed scene', async () => {
  previewBlender.mockResolvedValueOnce({ ok: false, code: 'missing' })
  await start()
  await act(async () => view.root.findByType(DesignModelViewer).props.onThumbnail('webgl'))
  expect(onThumbnail).not.toHaveBeenCalled()
  await render()
  expect(onThumbnail).toHaveBeenCalledWith('webgl')
  expect(view.root.findAllByProps({ 'data-blender-save': 'png' })).toHaveLength(0)
  await click('blenderRecheck')
  expect(blenderStatus).toHaveBeenCalledWith({ refresh: true })
  await render()
  expect(view.root.findByType('img').props.src).toBe('cycles.png')
  await act(async () => view.root.findByType('img').props.onLoad({ currentTarget: {} }))
  expect(onThumbnail).toHaveBeenLastCalledWith('cycles-thumb')
  await click('designModelView')
  expect(view.root.findByType('img').props.hidden).toBe(true)
  await click('blenderRender')
  for (const format of ['png', 'blend']) {
    await act(async () => view.root.findByProps({ 'data-blender-save': format }).props.onClick())
    expect(exportBlender).toHaveBeenCalledWith({ scene, filename: 'Lamp-1', format })
  }
  expect(previewBlender).toHaveBeenCalledTimes(2)
})

it('replaces a passive fallback after detection without keeping WebGL mounted', async () => {
  previewBlender.mockResolvedValueOnce({ ok: false, code: 'missing' })
  await start(false)
  await render()
  await act(async () => view.root.findByType(DesignModelViewer).props.onThumbnail('webgl'))
  expect(view.root.findByType('img').props.src).toBe('webgl')
  expect(view.root.findAllByType(DesignModelViewer)).toHaveLength(0)
  await act(async () => { window.dispatchEvent(new Event(BLENDER_RECHECK_EVENT)) })
  await render()
  expect(view.root.findByType('img').props.src).toBe('cycles.png')
  await act(async () => view.root.findByType('img').props.onLoad({ currentTarget: {} }))
  expect(view.root.findByType('img').props.src).toBe('cycles-thumb')
  expect(view.root.findAllByType(DesignModelViewer)).toHaveLength(0)
})

it('does not publish or export a late response from the previous board revision', async () => {
  let resolve!: (value: BlenderPreview) => void
  previewBlender.mockReturnValueOnce(new Promise(done => { resolve = done }))
  await start()
  await render()
  const changed = { ...scene, background: '#2E4050' }
  await act(async () => view.update(board(true, changed)))
  await render()
  await act(async () => resolve({ ...ready, image: 'old.png' }))
  expect(view.root.findByType('img').props.src).toBe('cycles.png')
  await click('PNG')
  expect(exportBlender).toHaveBeenCalledWith(expect.objectContaining({ scene: changed }))
})
