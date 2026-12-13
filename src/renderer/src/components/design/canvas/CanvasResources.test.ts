// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CanvasToolbar } from './CanvasToolbar'
import { useCanvasShapeStore } from '../../../design/canvas/canvas-shape-store'
import { useCanvasSelectionStore } from '../../../design/canvas/canvas-selection-store'
import { useCanvasViewportStore } from '../../../design/canvas/canvas-viewport-store'
import { useCanvasInspectorStore } from '../../../design/canvas/canvas-inspector-store'
import { createEmptyDocument } from '../../../design/canvas/canvas-types'
import { readComposerDraft, setComposerDraft } from '../../../store/composer-draft-store'
import { insertCanvasIcon } from '../../../design/canvas/canvas-icon-insert'

vi.mock('react-i18next', () => ({ initReactI18next: { type: '3rdParty', init: vi.fn() }, useTranslation: () => ({ t: (key: string) => key }) }))
const shapes = useCanvasShapeStore.getState
let host: HTMLDivElement
let root: Root
const proto = HTMLDialogElement.prototype
const methods = { showModal: proto.showModal, close: proto.close }
const find = (label: string): HTMLButtonElement => [...document.querySelectorAll('button')]
  .find(button => button.textContent === label || button.getAttribute('aria-label') === label)!
async function open(item: string): Promise<void> {
  await act(async () => find('canvasResources').click())
  await act(async () => find(item).click())
  await act(async () => { await vi.dynamicImportSettled() })
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  Object.assign(proto, { showModal: vi.fn(), close: vi.fn() })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  shapes().loadDocument(createEmptyDocument(), 'design:canvas-resource-test')
  useCanvasSelectionStore.getState().select([])
  useCanvasViewportStore.setState({ containerWidth: 390 })
  await act(async () => root.render(createElement(CanvasToolbar, { workspaceRoot: '/test', surface: 'design' })))
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  shapes().resetDocument()
  useCanvasSelectionStore.getState().select([])
  useCanvasViewportStore.setState(useCanvasViewportStore.getInitialState())
  useCanvasInspectorStore.getState().setOpen(false)
  setComposerDraft('')
  Object.assign(proto, methods)
  vi.unstubAllGlobals()
})

it('inserts an independent vector image without a selected element and supports undo/redo', async () => {
  await open('designIcons')
  expect(find('designIconApply')).toBeUndefined()
  expect(find('designIconCopy')).toBeTruthy()
  await act(async () => find('canvasInsertIcon').click())
  expect(document.querySelector('dialog')).toBeNull()
  const [id] = useCanvasSelectionStore.getState().selectedIds
  const image = shapes().document.objects[id]
  expect(image).toMatchObject({ type: 'image', width: 16, height: 16 })
  expect(decodeURIComponent(image.imageUrl!)).toContain(`data-kun-icon="${image.name}"`)
  await act(async () => shapes().undo())
  expect(shapes().document.objects[id]).toBeUndefined()
  await act(async () => shapes().redo())
  expect(shapes().document.objects[id].imageUrl).toBe(image.imageUrl)
})

it('keeps Phosphor duotone layers in a standalone SVG on the canvas', async () => {
  await open('designIcons')
  const input = document.querySelector<HTMLInputElement>('dialog input[type="search"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'ph:magnifying-glass-duotone')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => { await vi.dynamicImportSettled() })
  await act(async () => find('canvasInsertIcon').click())
  const [id] = useCanvasSelectionStore.getState().selectedIds
  const image = shapes().document.objects[id]
  expect(image.name).toBe('ph:magnifying-glass-duotone')
  const svg = new DOMParser().parseFromString(decodeURIComponent(image.imageUrl!.split(',')[1]), 'image/svg+xml')
  expect(svg.documentElement.getAttribute('viewBox')).toBe('0 0 256 256')
  expect(svg.querySelectorAll('path')).toHaveLength(2)
  expect(Number(svg.querySelector('path')?.getAttribute('opacity'))).toBe(0.2)
})

it('closes on document change and refuses stale insertion', async () => {
  await open('designIcons')
  const old = shapes().documentLoadRevision
  await act(async () => shapes().loadDocument(createEmptyDocument(), 'another'))
  expect(document.querySelector('dialog')).toBeNull()
  expect(insertCanvasIcon(old, '<svg/>', 'old', 24)).toBe(false)
})

it('matches the draft and appends the chosen rules and style without sending or replacing text', async () => {
  const original = '模型来源选择器，展示额度'
  setComposerDraft(original)
  await open('canvasPatterns')
  expect(document.querySelector('dialog h3')?.textContent).toBe('来源选择与额度')
  await act(async () => find('canvasResourceDraft').click())
  const withRules = readComposerDraft()
  expect(withRules.startsWith(original)).toBe(true)
  expect(withRules).toContain('来源选择与额度')
  await open('designStyle')
  await act(async () => find('Material').click())
  await act(async () => find('canvasResourceDraft').click())
  expect(readComposerDraft()).toContain('Material Design')
  expect(readComposerDraft().startsWith(withRules)).toBe(true)
})

it('opens context when DESIGN.md is absent and omits resources on the diagram surface', async () => {
  await open('designAgentSystem')
  expect(useCanvasInspectorStore.getState()).toMatchObject({ open: true, tab: 'tweaks' })
  await act(async () => root.render(createElement(CanvasToolbar, { workspaceRoot: '/test', surface: 'code' })))
  expect(find('canvasResources')).toBeUndefined()
})
