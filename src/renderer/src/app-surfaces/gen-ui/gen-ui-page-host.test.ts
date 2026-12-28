// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createComposerContextActions } from '../../store/chat-store-composer-context-actions'
import type { ChatState } from '../../store/chat-store-types'
import { attachGenUiPageHost } from './gen-ui-page-host'

const bridge = vi.hoisted(() => ({
  getState: vi.fn(), subscribe: vi.fn(), post: vi.fn(), attach: vi.fn(), follow: vi.fn(), runtimeRequest: vi.fn(),
  confirm: vi.fn(), installedFollow: vi.fn()
}))
vi.mock('../app-sandbox-client', () => ({ appSandboxApi: () => ({ post: bridge.post }), subscribeAppSandbox: bridge.subscribe }))
vi.mock('../app-surface-actions', () => ({ sendAppFollowUp: bridge.follow }))
vi.mock('../../store/chat-store', () => ({ useChatStore: { getState: bridge.getState } }))
vi.mock('../app-surface-composer-context', async importOriginal => ({
  ...await importOriginal<typeof import('../app-surface-composer-context')>(),
  attachAppSurfaceContext: bridge.attach
}))
vi.mock('../../i18n', () => ({ default: { t: (key: string) => key } }))
vi.mock('../../lib/confirm-dialog', () => ({ confirmDialog: bridge.confirm }))

const widget = { widgetId: `gw_${'a'.repeat(64)}`, title: 'Binary search', mode: 'inline' as const, bytes: 180, sha256: 'a'.repeat(64) }
beforeEach(() => {
  vi.stubGlobal('kunGui', { runtimeRequest: bridge.runtimeRequest, widgetApps: { followUp: bridge.installedFollow } })
})
afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks() })

it.each([false, true])('gates installed widget IPC on confirmation of the exact prompt (confirmed=%s)', async confirmed => {
  bridge.confirm.mockResolvedValue(confirmed)
  bridge.installedFollow.mockResolvedValue(true)
  attachGenUiPageHost({ instanceId: 'guest', appId: 'installed', threadId: 'code', widgetId: widget.widgetId,
    title: widget.title, onHeight: vi.fn(), onPageError: vi.fn() })
  const prompt = 'Explain step 2'
  bridge.subscribe.mock.calls[0][1]({ jsonrpc: '2.0', id: 1, method: 'kun/gen-ui/follow-up', params: { prompt } })
  await vi.waitFor(() => expect(bridge.post).toHaveBeenCalledWith('guest', expect.objectContaining({ result: { sent: confirmed } })))
  expect(bridge.confirm).toHaveBeenCalledWith(expect.any(String), prompt)
  expect(bridge.installedFollow.mock.calls).toEqual(confirmed ? [['installed', prompt]] : [])
  expect(bridge.attach).not.toHaveBeenCalled()
})

it('persists canvas widget data but never writes a Code chip or follows up on behalf of the page', async () => {
  bridge.runtimeRequest.mockResolvedValue({ ok: true, body: '{}' })
  const options = { instanceId: 'guest', threadId: 'lab', widgetId: widget.widgetId, title: widget.title, onHeight: vi.fn(), onPageError: vi.fn() }
  attachGenUiPageHost({ ...options, canvas: true })
  const receive = bridge.subscribe.mock.calls[0][1]
  const state = { modelContent: { n: 1 }, privateContent: { local: 'restore' } }
  receive({ jsonrpc: '2.0', id: 1, method: 'kun/gen-ui/state', params: { state } })
  receive({ jsonrpc: '2.0', id: 2, method: 'kun/gen-ui/follow-up', params: { prompt: 'do not send' } })
  await vi.waitFor(() => expect(bridge.post).toHaveBeenCalledTimes(2))
  expect(bridge.runtimeRequest).toHaveBeenCalledWith(`/v1/threads/lab/gen-ui/state/${widget.widgetId}`, 'PUT', JSON.stringify({ state }), undefined)
  expect(bridge.post).toHaveBeenCalledWith('guest', expect.objectContaining({ id: 2, result: { sent: false } }))
  expect(bridge.follow).not.toHaveBeenCalled()
  expect(bridge.attach).not.toHaveBeenCalled()
})

it.each([{ agentSurface: 'code' }, {}, { agentSurface: 'design', lockedTaskSurface: 'code' }])(
  'saves and resets without replacing any of eight pending Code references: %j', async surface => {
  const original = Array.from({ length: 8 }, (_, i) => ({ attachment: { attachmentId: `ref-${i}` } }))
  let state = {
    route: 'chat', activeThreadId: 'code', workspaceRoot: '/code',
    threads: [{ id: 'code', workspace: '/code', ...surface }], extensionComposerContexts: original.slice()
  } as unknown as ChatState
  bridge.getState.mockImplementation(() => state)
  const actions = createComposerContextActions({
    get: () => state,
    set: update => { state = { ...state, ...(typeof update === 'function' ? update(state) : update) } }
  })
  bridge.attach.mockImplementation(() => actions.attachComposerContext({
    threadId: 'code', workspaceRoot: '/code', attachment: { attachmentId: 'widget' }
  } as Parameters<typeof actions.attachComposerContext>[0]))
  bridge.follow.mockResolvedValue(true)
  bridge.runtimeRequest.mockResolvedValue({ ok: true, body: '{}' })
  attachGenUiPageHost({ instanceId: 'guest', threadId: 'code', widgetId: widget.widgetId, title: widget.title,
    onHeight: vi.fn(), onPageError: vi.fn() })
  const receive = bridge.subscribe.mock.calls[0][1]
  for (const [index, modelContent] of [{ n: 1 }, { n: 2 }, null].entries()) {
    const state = { modelContent, privateContent: { step: index } }
    receive({ jsonrpc: '2.0', id: index, method: 'kun/gen-ui/state', params: { state } })
    await vi.waitFor(() => expect(bridge.post).toHaveBeenCalledTimes(index + 1))
    expect(bridge.runtimeRequest).toHaveBeenLastCalledWith(`/v1/threads/code/gen-ui/state/${widget.widgetId}`, 'PUT', JSON.stringify({ state }), undefined)
    expect(bridge.getState().extensionComposerContexts).toEqual(original)
  }
  expect(bridge.attach).not.toHaveBeenCalled()
  expect(bridge.follow).not.toHaveBeenCalled()
  receive({ jsonrpc: '2.0', id: 4, method: 'kun/gen-ui/follow-up', params: { prompt: 'Explain step 2' } })
  expect(bridge.follow).toHaveBeenCalledWith(expect.objectContaining({ threadId: 'code', prompt: 'Explain step 2' }))
})

it.each([{ agentSurface: 'design' }, { agentSurface: 'write' }, { agentSurface: 'code', workspaceMode: 'ade' }])(
  'preserves the existing context integration for other surfaces: %j', async surface => {
  const ade = surface.workspaceMode === 'ade'
  const thread = { id: 'target', workspace: '/target', ...surface }
  bridge.getState.mockReturnValue({
    route: ade ? 'ade' : 'chat', activeThreadId: thread.id, workspaceRoot: '/other',
    threads: ade ? [] : [thread], adeThreads: ade ? [thread] : []
  })
  bridge.runtimeRequest.mockResolvedValue({ ok: true, body: '{}' })
  attachGenUiPageHost({ instanceId: 'guest', threadId: thread.id, widgetId: widget.widgetId, title: widget.title,
    onHeight: vi.fn(), onPageError: vi.fn() })
  bridge.subscribe.mock.calls[0][1]({ jsonrpc: '2.0', id: 1, method: 'kun/gen-ui/state',
    params: { state: { modelContent: { n: 1 }, privateContent: { secret: true } } } })
  await vi.waitFor(() => expect(bridge.attach).toHaveBeenCalledWith(expect.objectContaining({
    threadId: thread.id, workspaceRoot: thread.workspace, data: { n: 1 }
  })))
})
