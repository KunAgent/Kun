import { createElement, Fragment } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SCULTA_STARTER } from '@shared/design-sculta'
import { useCanvasInspectorStore } from '../../design/canvas/canvas-inspector-store'
import { useCanvasShapeStore } from '../../design/canvas/canvas-shape-store'
import { useDesignWorkspaceStore } from '../../design/design-workspace-store'
import { useChatStore } from '../../store/chat-store'
import { readComposerDraft, setComposerDraft } from '../../store/composer-draft-store'
import { forgetThreadComposerDraft } from '../../store/composer-drafts'
import { BoardAssistantContext, useBoardAssistant, type BoardAssistantHost } from './BoardAssistant'
import { DesignConversationContent } from './DesignConversationContent'
import { DesignAssistantStart } from './DesignAssistantStart'
import i18n from '../../i18n'

// Exercise the real conversation and draft store, without mounting the editor's
// browser-only model picker, textarea observers or portal menus in node.
vi.mock('../chat/FloatingComposer', () => ({
  FloatingComposer: ({ input, onSend, disabled }: { input: string; onSend: () => void; disabled: boolean }) =>
    createElement('button', { 'data-test-send': true, disabled, onClick: onSend }, input)
}))

const thread = 'test-board-assistant'
const board = { shapeId: 'frame', title: 'Plate', version: 'V1', path: 'part/v1.html',
  source: SCULTA_STARTER, ready: true, pending: false, editable: true }
const send = vi.fn<BoardAssistantHost['send']>()
const conversation = {
  activeThreadId: thread, blocks: [], liveAssistant: '', liveReasoning: '', busy: false,
  designHistoryThreadIds: [], designThreads: [], runtimeConnection: 'ready', queuedMessages: []
} as unknown as BoardAssistantHost['conversation']
const original = { chat: useChatStore.getState(), inspector: useCanvasInspectorStore.getState(),
  canvas: useCanvasShapeStore.getState(), design: useDesignWorkspaceStore.getState() }
let view: ReactTestRenderer
function Panel({ value }: { value: typeof board }) {
  const { toggle, dock } = useBoardAssistant(value)
  return createElement(Fragment, null, toggle, dock)
}
function ui(width: number, patch: Partial<typeof board> = {}) {
  return createElement(BoardAssistantContext.Provider, { value: { conversation, send, width } },
    createElement(Panel, { value: { ...board, ...patch } }))
}
const toggle = () => view.root.findAllByType('button').find(node => node.props['aria-expanded'] !== undefined)!
const submit = () => view.root.findByProps({ 'data-test-send': true })

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  send.mockReset().mockResolvedValue(true)
  useChatStore.setState({ activeThreadId: thread })
  useDesignWorkspaceStore.setState({ activeDocumentId: 'doc', fileError: null })
  useCanvasShapeStore.setState({ documentKey: 'key' })
  useCanvasInspectorStore.setState({ focusedShapeId: board.shapeId })
})
afterEach(async () => {
  await act(async () => view?.unmount())
  forgetThreadComposerDraft(thread)
  useChatStore.setState(original.chat)
  useCanvasShapeStore.setState(original.canvas)
  useCanvasInspectorStore.setState(original.inspector)
  useDesignWorkspaceStore.setState(original.design)
  vi.unstubAllGlobals()
})

it('appends an editable suggestion once, preserves the draft through collapse, and only sends explicitly', async () => {
  setComposerDraft('Keep the bevel')
  await act(async () => { view = create(ui(1260)) })
  const dock = view.root.findByProps({ 'data-board-assistant': 'dock' })
  expect(dock.findAllByType('span').some(n => n.children.join('').includes('80 × 48 × 8 mm'))).toBe(true)
  expect(view.root.findByType(DesignAssistantStart).props.subject).toBe('plate')
  const click = () => view.root.findByType(DesignAssistantStart).findAllByType('button')[1].props.onClick({
    currentTarget: { closest: () => null }
  })
  await act(click)
  await act(click)
  const draft = `Keep the bevel\n${i18n.t('common:designAskHoles')}`
  expect(readComposerDraft()).toBe(draft)
  await act(async () => toggle().props.onClick())
  expect(view.root.findAllByType(DesignConversationContent)).toHaveLength(0)
  await act(async () => toggle().props.onClick())
  expect(submit().children.join('')).toBe(draft)
  expect(send).not.toHaveBeenCalled()
  await act(async () => { submit().props.onClick(); submit().props.onClick() })
  expect(send).toHaveBeenCalledTimes(1)
  expect(send).toHaveBeenCalledWith(draft, expect.objectContaining({ screenShapeId: 'frame',
    focusedBoard: expect.objectContaining({ documentId: 'doc', documentKey: 'key', sculta: true, path: board.path }) }))
})

it('uses an opt-in sheet on narrow screens and blocks unsaved, read-only and loading views', async () => {
  await act(async () => { view = create(ui(480)) })
  expect(toggle().props['aria-expanded']).toBe(false)
  await act(async () => toggle().props.onClick())
  expect(view.root.findByProps({ 'data-board-assistant': 'sheet' })).toBeTruthy()
  for (const patch of [{ pending: true }, { editable: false }, { ready: false }]) {
    await act(async () => view.update(ui(480, patch)))
    expect(submit().props.disabled).toBe(true)
    expect(view.root.findByType(DesignAssistantStart).props.disabled).toBe(true)
    await act(async () => submit().props.onClick())
  }
  expect(send).not.toHaveBeenCalled()
  await act(async () => view.update(ui(480, { source: 'plate = box(4,5,6)' })))
  expect(view.root.findByType(DesignAssistantStart).props.subject).toBe('part')
  expect(submit().props.disabled).toBe(false)
})

it('invalidates an in-flight send on version change, even if the user switches back', async () => {
  let finish!: (ok: boolean) => void
  send.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  setComposerDraft('Change the bore')
  await act(async () => { view = create(ui(1280)) })
  await act(async () => submit().props.onClick())
  const pinned = send.mock.calls[0][1].focusedBoard!
  expect(pinned.current()).toBe(true)
  await act(async () => view.update(ui(1280, { path: 'part/v2.html', version: 'V2' })))
  expect(pinned.current()).toBe(false)
  await act(async () => view.update(ui(1280)))
  await act(async () => finish(false))
  expect(pinned.current()).toBe(false)
  expect(readComposerDraft()).toBe('Change the bore')
})

it('runs a local read-only inspection without reserving a version or touching the draft', async () => {
  const previewSculta = vi.fn().mockResolvedValue({ ok: true, report: { warnings: [], parts: [
    { name: 'plate', size: [20, 48, 8], watertight: true, genus: 3 }
  ] } })
  vi.stubGlobal('window', { kunGui: { previewSculta } })
  setComposerDraft('Keep this draft')
  const source = SCULTA_STARTER.replace('width = 80', 'width = 20')
  await act(async () => { view = create(ui(1260, { source })) })
  const check = view.root.findAllByType('button').find(b => b.children.includes(i18n.t('common:designAskCheck')))!
  await act(async () => { await check.props.onClick() })
  expect(previewSculta).toHaveBeenCalledWith({ source })
  expect(JSON.stringify(view.toJSON())).toContain(i18n.t('common:scultaHoleOverlap'))
  expect(send).not.toHaveBeenCalled()
  expect(readComposerDraft()).toBe('Keep this draft')
})
