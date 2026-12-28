import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SubagentDetailPanel } from './SubagentDetailPanel'
import { SubagentSettingsEditor } from './SubagentSettingsEditor'
import { ConversationQueue } from './ConversationSubagentControls'

const api = vi.hoisted(() => ({ getSettings: vi.fn(), setSettings: vi.fn(), emit: vi.fn() }))
vi.mock('../../agent/runtime-client', () => ({ rendererRuntimeClient: api }))
vi.mock('../../lib/keyboard-shortcut-settings', () => ({ emitRendererSettingsChanged: api.emit }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('./ConversationSubagentList', () => ({ useConversationRows: () => [], ConversationRuns: () => null }))
vi.mock('./ConversationSubagentControls', () => ({ ConversationQueue: () => null, ConversationSubagentEmpty: () => null }))
vi.mock('./SubagentSettingsEditor', () => ({ SubagentPanelHeader: () => null, SubagentSettingsEditor: () => null }))

function snapshot(maxParallel: number) {
  return { agents: { kun: { subagents: { enabled: true, profiles: [], maxParallel } } } }
}

function deferred() {
  let resolve!: (value: ReturnType<typeof snapshot>) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<ReturnType<typeof snapshot>>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

describe('SubagentDetailPanel persistence boundary', () => {
  let panel: ReactTestRenderer
  const editor = () => panel.root.findByType(SubagentSettingsEditor)
  const save = (maxParallel: number): Promise<void> => editor().props.onPatch({ subagents: { maxParallel } })
  const roles = async (): Promise<void> => {
    await act(async () => panel.root.findAllByProps({ role: 'tab' })[1]!.props.onClick())
  }
  beforeEach(async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    vi.resetAllMocks()
    api.getSettings.mockResolvedValue(snapshot(2))
    await act(async () => { panel = create(createElement(SubagentDetailPanel, { onCollapse: vi.fn() })) })
  })
  afterEach(async () => { await act(async () => panel.unmount()) })

  it('rejects the dialog write and keeps its editor mounted and error visible after readback', async () => {
    await roles()
    const original = editor()
    const failure = new Error('write denied')
    api.setSettings.mockRejectedValueOnce(failure)
    await act(async () => { await expect(save(4)).rejects.toBe(failure) })
    expect(editor()).toBe(original)
    expect(editor().props.kun.subagents.maxParallel).toBe(2)
    expect(panel.root.findByProps({ role: 'alert' }).findByType('span').children).toEqual(['write denied'])
    expect(api.getSettings).toHaveBeenCalledTimes(2)
    expect(api.emit).not.toHaveBeenCalled()
  })

  it('rejects a superseded write without starting a read or blocking the next queued save', async () => {
    await roles()
    const first = deferred()
    const failure = new Error('older failure')
    api.setSettings.mockReturnValueOnce(first.promise).mockResolvedValueOnce(snapshot(6))
    let older!: Promise<void>
    let newer!: Promise<void>
    await act(async () => { older = save(4); newer = save(6) })
    expect(api.setSettings).toHaveBeenCalledTimes(1)
    await act(async () => {
      first.reject(failure)
      await expect(older).rejects.toBe(failure)
      await newer
    })
    expect(api.setSettings).toHaveBeenCalledTimes(2)
    expect(api.getSettings).toHaveBeenCalledTimes(1)
    expect(editor().props.kun.subagents.maxParallel).toBe(6)
    expect(panel.root.findAllByProps({ role: 'alert' })).toHaveLength(0)
  })

  it('ignores an older recovery read after a new successful save', async () => {
    await roles()
    const read = deferred()
    api.getSettings.mockReturnValueOnce(read.promise)
    api.setSettings.mockRejectedValueOnce(new Error('write failed')).mockResolvedValueOnce(snapshot(7))
    await act(async () => { await expect(save(3)).rejects.toThrow('write failed') })
    expect(api.getSettings).toHaveBeenCalledTimes(2)
    await act(async () => { await save(7) })
    await act(async () => { read.resolve(snapshot(2)) })
    expect(editor().props.kun.subagents.maxParallel).toBe(7)
    expect(panel.root.findAllByProps({ role: 'alert' })).toHaveLength(0)
  })

  it('propagates rejection after unmount without requesting another snapshot', async () => {
    await roles()
    const write = deferred()
    api.setSettings.mockReturnValueOnce(write.promise)
    let result!: Promise<void>
    await act(async () => { result = save(8) })
    await act(async () => panel.unmount())
    const failure = new Error('late failure')
    write.reject(failure)
    await expect(result).rejects.toBe(failure)
    expect(api.getSettings).toHaveBeenCalledTimes(1)
  })

  it('handles a fire-and-forget queue rejection and restores the persisted limit', async () => {
    api.setSettings.mockRejectedValueOnce(new Error('queue failed'))
    await act(async () => { panel.root.findByType(ConversationQueue).props.onSave(9) })
    expect(api.setSettings).toHaveBeenCalledWith({ agents: { kun: { subagents: { maxParallel: 9 } } } })
    expect(panel.root.findByType(ConversationQueue).props.limit).toBe(2)
    expect(panel.root.findByProps({ role: 'alert' }).findByType('span').children).toEqual(['queue failed'])
  })
})
