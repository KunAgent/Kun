import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ScultaPreview } from '@shared/design-sculta'
import { scultaParameters } from '../../../design/sculta-parameters'
import { saveDesignModelVersion } from '../../../design/design-model-save'
import type { ModelEditorTarget } from '../DesignBoard3dPreview'
import DesignModelViewer from './DesignModelViewer'
import ScultaViewer from './ScultaViewer'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('../../../design/design-model-save', () => ({ saveDesignModelVersion: vi.fn() }))
vi.mock('./DesignModelViewer', () => ({ default: () => null }))

const source = 'width = 80 # mm\r\ndepth = 48\r\nx = width / 2\r\nplate = box(width,depth,8)'
const props = { workspaceRoot: '/project', title: 'Plate', scene: { version: 1 as const, sculta: source } }
const editor: ModelEditorTarget = { relativePath: '.kun-design/d/a/v1.html', canLeave: { current: null } }
const model = (width: number, watertight = true): ScultaPreview => ({
  ok: true, bytes: new ArrayBuffer(32), report: { unit: 'mm', warnings: [], parts: [
    { name: 'plate', size: [width, 48, 8], triangles: 12, genus: 0, watertight }
  ] }
})
const previewSculta = vi.fn<() => Promise<ScultaPreview>>()
const exportSculta = vi.fn()
const enableSculta = vi.fn()
const confirm = vi.fn()
let view: ReactTestRenderer
const button = (label: string) => view.root.findAllByType('button').find(b =>
  b.props['aria-label'] === label || b.children.includes(label))!
const click = async (label: string) => {
  expect(button(label).props.disabled).not.toBe(true)
  await act(async () => { await button(label).props.onClick() })
}
const setWidth = async (width: number) => {
  await act(async () => view.root.findByProps({ 'aria-label': 'width' }).props.onChange({
    currentTarget: { value: String(width), valueAsNumber: width }
  }))
}
const select = async (value: string) => {
  await act(async () => view.root.findByType('select').props.onChange({ target: { value } }))
}
const mount = async () => {
  await act(async () => { view = create(createElement(ScultaViewer, { ...props, editor })) })
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('window', Object.assign(new EventTarget(), { confirm, kunGui: { previewSculta, enableSculta, exportSculta } }))
  previewSculta.mockResolvedValue(model(80))
  exportSculta.mockResolvedValue({ ok: true })
})
afterEach(async () => {
  await act(async () => view?.unmount())
  vi.unstubAllGlobals()
})

it('edits only number literals, re-evaluates on demand and saves source rather than preview bytes', async () => {
  await mount()
  expect(view.root.findAllByType('input').map(field => field.props['aria-label'])).toEqual(['width', 'depth'])
  await setWidth(100)
  expect(await editor.canLeave.current?.()).toBeFalsy()
  expect(previewSculta).toHaveBeenCalledTimes(1)
  expect(button('designModelEditSave').props.disabled).toBe(true)
  expect(button('canvasMenuExport').props.disabled).toBe(true)
  const edited = source.replace('80', '100')
  previewSculta.mockResolvedValueOnce(model(100))
  await click('scultaBuild')
  expect(previewSculta).toHaveBeenLastCalledWith({ source: edited })
  await click('designModelEditSave')
  expect(saveDesignModelVersion).toHaveBeenCalledWith('/project', editor.relativePath, { sculta: edited }, 'Plate', undefined)
  await select('step')
  await click('canvasMenuExport')
  expect(exportSculta).toHaveBeenCalledWith({ filename: 'Plate', format: 'step', source: edited })
})

it('keeps the good mesh but prevents stale export on error and resets only after confirmation', async () => {
  await mount()
  const bytes = view.root.findByType(DesignModelViewer).props.previewBytes
  await setWidth(-3)
  previewSculta.mockResolvedValueOnce({ ok: false, code: 'invalid', message: 'line 4' })
  await click('scultaBuild')
  expect(view.root.findByType(DesignModelViewer).props.previewBytes).toBe(bytes)
  expect(view.root.findByProps({ role: 'alert' }).children).toContain('line 4')
  expect(button('canvasMenuExport').props.disabled).toBe(true)
  expect(button('designModelEditSave').props.disabled).toBe(true)
  confirm.mockReturnValueOnce(false).mockReturnValueOnce(true)
  const input = view.root.findByProps({ 'aria-label': 'width' })
  await click('scultaReset')
  expect(previewSculta).toHaveBeenCalledTimes(2)
  await click('scultaReset')
  expect(previewSculta).toHaveBeenLastCalledWith({ source })
  const restored = view.root.findByProps({ 'aria-label': 'width' })
  expect(restored).not.toBe(input)
  expect(restored.props.defaultValue).toBe('80')
  expect(await editor.canLeave.current?.()).toBe(true)
})

it('allows source handoff without a CLI, retries on consent and gates manufacturing formats on mesh checks', async () => {
  previewSculta.mockResolvedValueOnce({ ok: false, code: 'missing', message: '' })
  await mount()
  expect(enableSculta).not.toHaveBeenCalled()
  await select('sculta')
  await click('canvasMenuExport')
  expect(exportSculta).toHaveBeenCalledWith({ filename: 'Plate', format: 'sculta', source })
  enableSculta.mockResolvedValueOnce({ ok: false, canceled: true }).mockResolvedValueOnce({ ok: true })
  await click('scultaEnable')
  expect(previewSculta).toHaveBeenCalledTimes(1)
  previewSculta.mockResolvedValueOnce(model(80, false))
  await click('scultaEnable')
  expect(previewSculta).toHaveBeenCalledTimes(2)
  for (const format of ['step', '3mf', 'stl']) {
    await select(format)
    expect(button('canvasMenuExport').props.disabled).toBe(true)
  }
  await select('glb')
  expect(button('canvasMenuExport').props.disabled).toBe(false)
})

it('does not parse expressions, comments or non-finite numbers as scalar controls', () => {
  const text = '#x=1\n\ta = -2.5e-3 # radius\nb=4+3\nc=1e900\nheight=10\nsolid=box(1,2,3)'
  expect(scultaParameters(text)).toEqual([
    { name: 'a', literal: '-2.5e-3', offset: text.indexOf('-2.5') },
    { name: 'height', literal: '10', offset: text.indexOf('10') }
  ])
  expect(scultaParameters('x=1\n'.repeat(50))).toHaveLength(32)
})

it('prepares only saved, closed revisions and recovers from missing Studio without re-exporting', async () => {
  const handoff = vi.fn().mockResolvedValueOnce('missing').mockResolvedValueOnce('canceled')
    .mockResolvedValueOnce('requested').mockResolvedValueOnce('changed')
  window.kunGui.handoffSculta = handoff
  await mount()
  await setWidth(96)
  expect(button('scultaPrepare').props.disabled).toBe(true)
  await click('scultaBuild')
  expect(button('scultaPrepare').props.disabled).toBe(true)
  confirm.mockReturnValue(true)
  await click('scultaReset')
  await click('scultaPrepare')
  expect(exportSculta).not.toHaveBeenCalled()
  exportSculta.mockResolvedValueOnce({ ok: false, canceled: true })
    .mockResolvedValueOnce({ ok: true, path: '/saved/Plate-V1.3mf', printToken: 'receipt' })
  await click('scultaOpenStudio')
  expect(handoff).not.toHaveBeenCalled()
  await click('scultaOpenStudio')
  expect(exportSculta).toHaveBeenLastCalledWith({ source, format: '3mf', filename: 'Plate-V1', revision: { workspaceRoot: '/project', relativePath: editor.relativePath } })
  expect(handoff).toHaveBeenCalledWith({ action: 'open', printToken: 'receipt' })
  await click('scultaChooseStudio')
  await click('scultaChooseStudio')
  expect(handoff).toHaveBeenLastCalledWith({ action: 'choose', printToken: 'receipt' })
  await click('scultaReopen')
  expect(button('scultaReopen')).toBeUndefined()
  expect(button('scultaReveal')).toBeUndefined()
  expect(exportSculta).toHaveBeenCalledTimes(2)
  await click('scultaBack')
  expect(button('scultaPrepare')).toBeTruthy()
})

it('supports export-only STL, reveal without opening Studio, and blocks non-closed parts', async () => {
  window.kunGui.handoffSculta = vi.fn().mockResolvedValue('revealed')
  await mount()
  await click('scultaPrepare')
  const formats = view.root.findAllByProps({ className: 'print-format' })
  await act(async () => formats[1].props.onClick())
  exportSculta.mockResolvedValueOnce({ ok: true, path: '/saved/Plate.stl', printToken: 'receipt' })
  await click('scultaExportOnly')
  expect(exportSculta).toHaveBeenCalledWith({ source, format: 'stl', filename: 'Plate-V1', revision: { workspaceRoot: '/project', relativePath: editor.relativePath } })
  expect(window.kunGui.handoffSculta).not.toHaveBeenCalled()
  await click('scultaReveal')
  expect(window.kunGui.handoffSculta).toHaveBeenCalledWith({ action: 'reveal', printToken: 'receipt' })
  await click('scultaBack')
  previewSculta.mockResolvedValueOnce(model(80, false))
  await click('scultaBuild')
  expect(button('scultaPrepare').props.disabled).toBe(true)
})
