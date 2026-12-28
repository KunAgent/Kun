// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ModelProviderModelGroup } from '@shared/kun-gui-api'
import { kunThreadTurnsPath } from '@shared/kun-endpoints'
import i18n from '../../i18n'
import { useChatStore } from '../../store/chat-store'
import { setComposerDraft } from '../../store/composer-draft-store'
import { forgetThreadComposerDraft } from '../../store/composer-drafts'
import { saveQueuedMessagesForThread } from '../../store/queued-message-persistence'
import { forgetThreadComposerSpeed } from '../../store/thread-composer-speed'
import { useWorkbenchComposerSubmitController } from '../workbench/useWorkbenchComposerSubmitController'
import { controllerParams } from '../workbench/useWorkbenchComposerSubmitController.test-helpers'
import { ChatComposerSurface } from '../workbench/workbench-chat-live-surface'
import { FloatingComposer } from './FloatingComposer'
import type { FloatingComposerProps } from './floating-composer-policy'
import type { ComposerSource } from './composer-source-types'

vi.mock('../../store/harness-store', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../store/harness-store')>(),
  loadHarnesses: vi.fn(async () => undefined)
}))

const catalog = vi.hoisted(() => ({ observe: vi.fn(), select: vi.fn(), sources: [] as ComposerSource[] }))
vi.mock('./use-composer-sources', () => ({
  useComposerSources: ({ open, context }: { open: boolean; context: Record<string, unknown> }) => {
    catalog.observe(open, context.kunProviderGroups, context.rawProviderId)
    return { sources: catalog.sources, currentId: context.rawProviderId, select: catalog.select }
  }
}))

const personal: ComposerSource = {
  id: 'personal', label: 'Personal', billing: 'subscription', harnessId: 'kun', agentLabel: 'Kun',
  groupId: 'personal', models: ['model-a'], quota: { kind: 'unknown' }
}
const api: ComposerSource = {
  ...personal, id: 'api', label: 'API account', groupId: 'api', billing: 'api', models: ['model-b']
}
const groups: ModelProviderModelGroup[] = [personal, api].map((source) => ({
  providerId: source.id, label: source.label, modelIds: [...source.models]
}))

const speedGroups: ModelProviderModelGroup[] = [
  { ...groups[0], presetSource: 'codex', modelInfo: { 'model-a': { id: 'model-a', serviceTiers: [{ id: 'priority' }] } } },
  groups[1]
]

let container: HTMLDivElement
let root: Root
let props: FloatingComposerProps
let selection: { composerModel: string; composerProviderId: string }
let baseline: ReturnType<typeof useChatStore.getState>
let frame: number
let frames: Map<number, FrameRequestCallback>

function button(selector: string): HTMLButtonElement {
  const element = document.querySelector<HTMLButtonElement>(selector)
  expect(element, selector).not.toBeNull()
  return element!
}

async function click(selector: string): Promise<void> {
  await act(async () => button(selector).click())
}

async function render(overrides: Partial<FloatingComposerProps> = {}): Promise<void> {
  props = { ...props, ...overrides }
  await act(async () => root.render(createElement(FloatingComposer, { ...props, ...selection })))
}

async function preview(): Promise<void> {
  await click('[data-quota-settings]')
  await click('[data-source-trigger]')
  await click('[data-source-row="api"] [data-source-choose]')
  expect(button('[data-source-apply]').disabled).toBe(false)
}

async function flushFrames(): Promise<void> {
  const pending = [...frames.values()]
  frames.clear()
  await act(async () => pending.forEach((callback) => callback(0)))
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('kunGui', { getSettings: vi.fn(async () => ({})) })
  frame = 0
  frames = new Map()
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frames.set(++frame, callback)
    return frame
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
  await i18n.changeLanguage('en')
  baseline = useChatStore.getState()
  useChatStore.setState({
    route: 'chat', workspaceRoot: '/repo', activeThreadId: null, blocks: [], threads: [],
    composerHarnessId: 'kun', composerCredentialMode: '', composerGatewayBinding: undefined,
    composerProviderId: personal.id, composerModel: personal.models[0]
  })
  catalog.sources = [personal, api]
  catalog.observe.mockClear()
  catalog.select.mockReset().mockImplementation((source: ComposerSource, model: string) => {
    selection = { composerProviderId: source.id, composerModel: model }
    useChatStore.setState(selection)
    root.render(createElement(FloatingComposer, { ...props, ...selection }))
    return true
  })
  selection = { composerModel: personal.models[0], composerProviderId: personal.id }
  props = {
    ...selection, input: 'Keep this draft', setInput: vi.fn(), mode: 'agent', setMode: vi.fn(),
    busy: false, runtimeReady: true, hasActiveThread: false, composerPickList: ['model-a', 'model-b'],
    composerModelGroups: groups, onComposerModelChange: vi.fn(), onConfigureProviders: vi.fn(),
    queuedMessages: [], onRemoveQueuedMessage: vi.fn(), onSend: vi.fn(), onInterrupt: vi.fn()
  }
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  useChatStore.setState(baseline)
  container.remove()
  vi.unstubAllGlobals()
})

describe('FloatingComposer source control', () => {
  it('opens the catalog from the existing footer without replacing model or usage controls', async () => {
    await render()
    expect(container.querySelector('.ds-composer-footer [data-quota-settings]')).not.toBeNull()
    expect(container.querySelector('.ds-composer-footer button.ds-composer-usage')).not.toBeNull()
    expect(container.querySelector('[data-composer-model-trigger]')).not.toBeNull()
    expect(catalog.observe).toHaveBeenLastCalledWith(false, groups, personal.id)
    await click('[data-quota-settings]')
    expect(document.querySelector('[data-source-view=settings]')).not.toBeNull()
    await click('[data-source-trigger]')
    expect(catalog.observe).toHaveBeenLastCalledWith(true, groups, personal.id)
    const manage = [...document.querySelectorAll<HTMLButtonElement>('[data-source-view] button')]
      .find((entry) => entry.textContent === 'Manage')
    expect(manage).toBeDefined()
    await act(async () => manage!.click())
    expect(props.onConfigureProviders).toHaveBeenCalledTimes(1)
    expect(catalog.observe).toHaveBeenLastCalledWith(false, groups, personal.id)
  })

  it('keeps the compact entry outside the toolbar, not in a scoped or model-less editor', async () => {
    await render({ variant: 'compact' })
    expect(container.querySelector('[data-quota-settings]')).not.toBeNull()
    expect(container.querySelector('.ds-composer-toolbar [data-quota-settings]')).toBeNull()
    expect(container.querySelector('[data-composer-model-trigger]')).not.toBeNull()
    await render({ activeThreadIdOverride: 'isolated' })
    expect(container.querySelector('[data-quota-settings]')).toBeNull()
    await render({ activeThreadIdOverride: undefined, variant: 'side' })
    expect(container.querySelector('[data-quota-settings]')).toBeNull()
    await render({ variant: 'compact', hideModelPicker: true })
    expect(container.querySelector('[data-quota-settings]')).toBeNull()
  })

  it.each([false, true])('does not submit or enqueue from a preview (busy=%s)', async (busy) => {
    await render({ busy, modelControlVariant: 'split' })
    const submit = button(`[data-primary-action="${busy ? 'queue' : 'submit'}"]`)
    expect(submit.hasAttribute('data-composer-send')).toBe(true)
    await preview()
    expect(submit.disabled).toBe(true)
    await act(async () => {
      expect(submit.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true }))).toBe(false)
      submit.click()
      container.querySelector('textarea')!.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Enter', bubbles: true, cancelable: true
      }))
    })
    expect(button('[data-source-apply]').disabled).toBe(false)
    expect(props.onSend).not.toHaveBeenCalled()
    expect(catalog.select).not.toHaveBeenCalled()
    await click('[data-source-back]')
    expect(submit.disabled).toBe(false)
    await act(async () => submit.click())
    expect(props.onSend).toHaveBeenCalledTimes(1)
  })

  it('keeps the speed picker usable without an Agent rail when a queue locks the model', async () => {
    const queuedMessages = [{ id: 'q', text: 'Already queued', serviceTier: 'priority' as const }]
    useChatStore.setState({ activeThreadId: 'current', queuedMessages })
    const onSpeed = vi.fn()
    await render({
      hasActiveThread: true, queuedMessages, composerModelGroups: speedGroups,
      composerSpeedTier: 'priority', onComposerSpeedTierChange: onSpeed
    })
    await click('[data-composer-model-trigger]')
    expect(button('[data-model-nav][title="model-b"]').disabled).toBe(true)
    expect(button('[data-composer-model-trigger]').querySelector('.ds-composer-model-trigger-fast')).not.toBeNull()
    await click('[data-composer-speed="standard"]')
    expect(onSpeed).toHaveBeenCalledExactlyOnceWith('standard')
    expect(useChatStore.getState().queuedMessages).toEqual(queuedMessages)
  })

  it.each(['standard', 'priority'] as const)('switches the focused draft to %s before queueing it during a reply', async (tier) => {
    const threadId = 'speed-test'
    const turns: Record<string, unknown>[] = []
    vi.stubGlobal('kunGui', {
      ...window.kunGui,
      runtimeRequest: async (path: string, method: string, body: string) => {
        if (path !== kunThreadTurnsPath(threadId) || method !== 'POST') return { ok: true, status: 200, body: '{}' }
        turns.push(JSON.parse(body))
        return { ok: true, status: 200, body: JSON.stringify({ threadId, turnId: 'next', status: 'queued' }) }
      }
    })
    useChatStore.setState({
      activeThreadId: threadId, busy: true, currentTurnId: 'running', runtimeConnection: 'ready', queuedMessages: [],
      threads: [{ id: threadId, title: 'Chat', updatedAt: '', model: 'model-a', mode: 'agent', workspace: '/repo' }],
      composerModelGroups: speedGroups
    })
    const fast = tier === 'priority'
    const draft = '继续检查布局'
    useChatStore.getState().setComposerSpeedTier(fast ? 'standard' : 'priority')
    setComposerDraft(draft)
    function LiveChat() {
      const state = useChatStore()
      const model = { ...selection, composerModelGroups: state.composerModelGroups, composerFastMode: state.composerFastMode }
      const { handleSend } = useWorkbenchComposerSubmitController(controllerParams({
        ...model, route: 'chat', activeThreadId: threadId, input: undefined, setInput: setComposerDraft,
        threads: state.threads, workspaceRoot: state.workspaceRoot, getAttachmentScope: () => 'chat',
        sendMessage: state.sendMessage, setError: state.setError
      }))
      return createElement(ChatComposerSurface, { emptyTaskLayout: false, composerProps: {
        ...props, ...model, hasActiveThread: true, busy: state.busy, queuedMessages: state.queuedMessages,
        taskSurface: 'code', onTaskSurfaceChange: vi.fn(), modelControlVariant: 'split',
        composerSpeedTier: state.composerSpeedTier, onComposerSpeedTierChange: state.setComposerSpeedTier,
        onComposerFastModeChange: state.setComposerFastMode, onSend: handleSend
      } })
    }
    try {
      await act(async () => root.render(createElement(LiveChat)))
      const input = container.querySelector('textarea')!
      await act(async () => input.focus())
      await click('[data-composer-model-trigger]')
      const speed = button(`[data-composer-speed="${tier}"]`)
      expect(speed.getAttribute('aria-checked')).toBe('false')
      await act(async () => speed.click())
      expect(speed.getAttribute('aria-checked')).toBe('true')
      expect(Boolean(container.querySelector('.ds-composer-model-trigger-fast'))).toBe(fast)
      expect(button('[data-model-nav][title="model-b"]').disabled).toBe(true)
      expect(input.value).toBe(draft)
      expect(props.onInterrupt).not.toHaveBeenCalled()
      expect(turns).toHaveLength(0)
      await click('[data-composer-model-trigger]')
      await click('[data-primary-action="queue"]')
      expect(turns, useChatStore.getState().error ?? '').toHaveLength(1)
      expect(turns[0]).toMatchObject({ prompt: draft, enqueueIfBusy: true, model: 'model-a' })
      const { currentTurnId, queuedMessages } = useChatStore.getState()
      expect(currentTurnId).toBe('running')
      expect(queuedMessages[0]).toMatchObject({ deliveryTurnId: 'next', text: draft })
      expect(turns[0].serviceTier).toBe(fast ? 'priority' : undefined)
      expect(queuedMessages[0].serviceTier).toBe(turns[0].serviceTier)
    } finally {
      forgetThreadComposerSpeed(threadId)
      saveQueuedMessagesForThread(threadId, [])
      forgetThreadComposerDraft(threadId)
    }
  })

  it('keeps quota and queue controls available without a next-message picker during a turn', async () => {
    useChatStore.setState({ activeThreadId: 'current', busy: true, currentTurnId: 'running' })
    await render({ hasActiveThread: true, busy: true, input: 'Also check\nthe sidebar' })
    expect(container.querySelector('.ds-composer-footer [data-quota-settings]')).not.toBeNull()
    expect(container.querySelector('[data-next-source]')).toBeNull()
    expect(container.querySelectorAll('.ds-composer-primary-action')).toHaveLength(1)
    expect(button('.ds-composer-primary-action')).toBe(button('[data-primary-action="queue"]'))
    await click('.ds-composer-primary-action')
    expect(props.onSend).toHaveBeenCalledTimes(1)
    expect(props.onInterrupt).not.toHaveBeenCalled()
  })

  it('stops without submitting or clearing a follow-up draft', async () => {
    await render({ busy: true, input: '' })
    const stop = button('[data-primary-action="interrupt"]')
    await render({ busy: true, input: 'Keep this draft' })
    expect(button('[data-primary-action="queue"]').nextElementSibling).toBe(stop)
    await click('[data-primary-action="interrupt"]')
    expect(props.onInterrupt).toHaveBeenCalledTimes(1)
    expect(props.onSend).not.toHaveBeenCalled()
    expect(props.setInput).not.toHaveBeenCalled()
    expect(container.querySelector('textarea')?.value).toBe('Keep this draft')
  })

  it('leaves Stop available while a source is being confirmed', async () => {
    await render({ input: '', busy: true, modelControlVariant: 'split' })
    await preview()
    const stop = button('[data-primary-action="interrupt"]')
    expect(stop.disabled).toBe(false)
    expect(stop.hasAttribute('data-composer-send')).toBe(false)
    await act(async () => stop.click())
    expect(props.onInterrupt).toHaveBeenCalledTimes(1)
    expect(props.onSend).not.toHaveBeenCalled()
  })

  it('keeps the draft and selection on switch and allows one undo', async () => {
    await render()
    const textarea = container.querySelector('textarea')!
    await act(async () => { textarea.focus(); textarea.setSelectionRange(2, 7, 'backward') })
    await preview()
    await click('[data-source-apply]')
    await flushFrames()
    expect(document.activeElement).toBe(textarea)
    expect(textarea.value).toBe('Keep this draft')
    expect([textarea.selectionStart, textarea.selectionEnd, textarea.selectionDirection]).toEqual([2, 7, 'backward'])
    expect(props.setInput).not.toHaveBeenCalled()
    expect(catalog.select).toHaveBeenCalledWith(api, 'model-b')
    await click('.ds-src-toast button:first-of-type')
    expect(catalog.select).toHaveBeenLastCalledWith(personal, 'model-a')
    expect(document.querySelector('.ds-src-toast')).toBeNull()
  })

  it('dismisses undo without changing the selected route', async () => {
    await render()
    await preview()
    await click('[data-source-apply]')
    await click('.ds-src-toast button[aria-label="Dismiss"]')
    expect(document.querySelector('.ds-src-toast')).toBeNull()
    expect(catalog.select).toHaveBeenCalledTimes(1)
    expect(useChatStore.getState().composerProviderId).toBe(api.id)
  })

  it('expires undo when the draft is submitted', async () => {
    await render()
    await preview()
    await click('[data-source-apply]')
    expect(document.querySelector('.ds-src-toast')).not.toBeNull()
    await click('[data-composer-send]')
    expect(props.onSend).toHaveBeenCalledTimes(1)
    expect(document.querySelector('.ds-src-toast')).toBeNull()
  })

  it('expires undo on conversation change, even if that conversation is reopened', async () => {
    await render()
    await preview()
    await click('[data-source-apply]')
    expect(document.querySelector('.ds-src-toast')).not.toBeNull()
    await act(async () => useChatStore.setState({ activeThreadId: 'other-thread' }))
    expect(document.querySelector('.ds-src-toast')).toBeNull()
    await act(async () => useChatStore.setState({ activeThreadId: null }))
    expect(document.querySelector('.ds-src-toast')).toBeNull()
  })

  it('clears the active preview and rejects its stale Apply on conversation change', async () => {
    await render()
    await preview()
    const stale = button('[data-source-apply]')
    await act(async () => useChatStore.setState({ activeThreadId: 'other-thread' }))
    expect(document.querySelector('[data-source-apply]')).toBeNull()
    await act(async () => stale.click())
    expect(catalog.select).not.toHaveBeenCalled()
    expect(button('[data-composer-send]').disabled).toBe(false)
  })

  it('rejects a source that became unavailable while confirmation was open', async () => {
    await render()
    await preview()
    catalog.sources = [personal, { ...api, disabledReason: 'Not available' }]
    await render()
    expect(button('[data-source-apply]').disabled).toBe(true)
    await click('[data-source-apply]')
    expect(catalog.select).not.toHaveBeenCalled()
    expect(props.onSend).not.toHaveBeenCalled()
  })
})
