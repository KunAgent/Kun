import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentProvider } from '../agent/types'
import { rendererRuntimeClient } from '../agent/runtime-client'
import { admissionTestThread, createAdmissionHarness } from '../store/chat-store-admission-test-support'
import { createComposerContextActions } from '../store/chat-store-composer-context-actions'
import { pendingComposerContexts } from '../store/chat-store-thread-actions-support'
import { sendAppFollowUp } from './app-surface-actions'
import { attachAppSurfaceContext, canAttachWidgetState, threadWorkspaceRoot } from './app-surface-composer-context'
import { sendWidgetAppFollowUp } from './widget-apps/widget-app-follow-up'

const bridge = vi.hoisted(() => ({ getProvider: vi.fn(), getState: vi.fn(), confirm: vi.fn() }))
vi.mock('../agent/registry', () => ({ getProvider: bridge.getProvider }))
vi.mock('../store/chat-store', () => ({ useChatStore: { getState: bridge.getState } }))
vi.mock('../lib/confirm-dialog', () => ({ confirmDialog: bridge.confirm }))

const request = {
  threadId: 'thr_existing', requestId: 'req-widget', title: 'Demo', prompt: 'Explain step 2',
  instanceId: 'guest', appLabel: 'Demo', modelContent: { n: 22 }, privateContent: { secret: 'local-only' }
}

beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000)
  const values = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key)
  })
  vi.stubGlobal('window', { kunGui: {
    getSettings: async () => ({ agents: { kun: { providerId: 'deepseek', model: 'deepseek-v4-pro' } } }),
    logError: vi.fn(async () => undefined)
  } })
  bridge.confirm.mockResolvedValue(true)
})

afterEach(() => {
  rendererRuntimeClient.invalidateSettings()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})

async function fixture(busy: boolean) {
  const { state, actions } = createAdmissionHarness()
  const thread = admissionTestThread(request.threadId)
  thread.agentSurface = 'code'
  thread.status = busy ? 'running' : 'idle'
  const send = vi.fn<AgentProvider['sendUserMessage']>().mockResolvedValue({
    threadId: thread.id, turnId: 'turn_1', userMessageItemId: 'user_1', status: busy ? 'queued' : 'running'
  })
  bridge.getProvider.mockReturnValue({
    sendUserMessage: send, subscribeThreadEvents: vi.fn(async () => undefined),
    getThreadDetail: async () => ({ blocks: [], latestSeq: 1, threadStatus: thread.status,
      activeTurn: busy ? { id: 'turn_busy' } : null })
  })
  bridge.getState.mockReturnValue(state)
  Object.assign(state, createComposerContextActions({
    get: () => state,
    set: update => Object.assign(state, typeof update === 'function' ? update(state) : update)
  }), {
    threads: [thread], adeThreads: [], workspaceRoot: thread.workspace, busy, currentTurnId: busy ? 'turn_busy' : null,
    composerModel: thread.model, composerProviderId: 'deepseek', composerPickList: [], composerModelGroups: [],
    setRoute: vi.fn(), selectThread: actions.selectThread
  })
  // The first draft chip collides even on revision and generation, but contains different data.
  for (let i = 0; i < 8; i++) {
    await attachAppSurfaceContext({
      threadId: thread.id, workspaceRoot: state.workspaceRoot, key: i ? `draft:${i}` : `widget-app:${request.requestId}`,
      kind: 'gen-ui-state', title: `draft-${i}`, summary: 'Pending', label: 'Draft', data: { draft: i }
    })
  }
  const pending = state.extensionComposerContexts
  expect(pending).toHaveLength(8)
  const snapshot = structuredClone(pending)
  const attach = vi.spyOn(state, 'attachComposerContext')
  const expectIntact = () => {
    expect(attach).not.toHaveBeenCalled()
    expect(state.extensionComposerContexts).toBe(pending)
    expect(pending).toEqual(snapshot)
  }
  return { state, send, pending, expectIntact }
}

it.each([false, true])('sends only the confirmed inline prompt (busy=%s)', async busy => {
  const { send, expectIntact } = await fixture(busy)
  expect(await sendAppFollowUp(request)).toBe(true)
  expect(bridge.confirm).toHaveBeenCalledWith(expect.any(String), request.prompt)
  expect(send).toHaveBeenCalledWith(request.threadId, request.prompt, expect.objectContaining({ mode: 'agent' }))
  const options = send.mock.calls[0][2]
  expect(Boolean(options?.enqueueIfBusy)).toBe(busy)
  expect(options?.composerContexts ?? []).toEqual([])
  expectIntact()
})

it.each([false, true])('sends only the installed widget model state, never via the draft (busy=%s)', async busy => {
  const { send, state, pending, expectIntact } = await fixture(busy)
  expect(await sendWidgetAppFollowUp(request)).toBe(true)
  expect(send).toHaveBeenCalledWith(request.threadId, request.prompt, expect.objectContaining({ mode: 'agent' }))
  const options = send.mock.calls[0][2]
  expect(Boolean(options?.enqueueIfBusy)).toBe(busy)
  const { attachmentId, generation, revision } = pending[0].attachment
  expect(options?.composerContexts).toEqual([expect.objectContaining({
    attachmentId, generation, revision, reference: { kind: 'gen-ui-state', source: request.title, data: request.modelContent }
  })])
  expect(JSON.stringify(options)).not.toContain('local-only')
  if (busy) expect(state.queuedMessages[0].composerContexts).toEqual(options?.composerContexts)
  expectIntact()
})

it('bounds oversized widget state without evicting a draft chip for a new ID', async () => {
  const { send, expectIntact } = await fixture(false)
  expect(await sendWidgetAppFollowUp({ ...request, requestId: 'new', modelContent: { text: 'x'.repeat(20_000) } })).toBe(true)
  const contexts = send.mock.calls[0][2]?.composerContexts
  expect(contexts).toHaveLength(1)
  expect(contexts?.[0].reference).toMatchObject({ kind: 'gen-ui-state', truncated: true })
  expect(contexts?.[0].reference.json).toHaveLength(7)
  expectIntact()
})

it('does not borrow draft references when the installed widget has no model state', async () => {
  const { send, expectIntact } = await fixture(false)
  expect(await sendWidgetAppFollowUp({ ...request, modelContent: null })).toBe(true)
  expect(send.mock.calls[0][2]?.composerContexts ?? []).toEqual([])
  expectIntact()
})

it.each([
  { busy: false, installed: false }, { busy: true, installed: false },
  { busy: false, installed: true }, { busy: true, installed: true }
])('keeps the draft on provider rejection (busy=$busy, installed=$installed)', async ({ busy, installed }) => {
  const { send, expectIntact } = await fixture(busy)
  send.mockRejectedValue(new Error('{"code":"validation_error","message":"bad request"}'))
  expect(await (installed ? sendWidgetAppFollowUp(request) : sendAppFollowUp(request))).toBe(false)
  expect(send).toHaveBeenCalledOnce()
  expect(send.mock.calls[0][2]?.composerContexts ?? []).toHaveLength(installed ? 1 : 0)
  expectIntact()
})

it('keeps the draft on cancellation, thread mismatch and pre-admission rejection', async () => {
  const { state, send, expectIntact } = await fixture(false)
  bridge.confirm.mockResolvedValueOnce(false)
  expect(await sendAppFollowUp(request)).toBe(false)
  state.selectThread = vi.fn(async () => undefined)
  expect(await sendWidgetAppFollowUp({ ...request, threadId: 'other' })).toBe(false)
  state.runtimeConnection = 'offline'
  expect(await sendWidgetAppFollowUp(request)).toBe(false)
  expect(send).not.toHaveBeenCalled()
  expectIntact()
})

it('preserves the draft when a direct follow-up encounters a busy thread and is queued', async () => {
  const { state, send, expectIntact } = await fixture(false)
  send.mockRejectedValueOnce(new Error('{"code":"thread_busy","message":"thread busy"}'))
  expect(await sendWidgetAppFollowUp(request)).toBe(true)
  const queued = state.queuedMessages[0]
  expect(queued.composerContexts).toHaveLength(1)
  expect(queued.composerContexts?.[0].reference.data).toEqual(request.modelContent)
  expectIntact()
  expect(await state.sendMessage(queued.text, queued.mode, { queued })).toBe(true)
  expect(send.mock.calls[1][2]?.composerContexts).toEqual(queued.composerContexts)
  expectIntact()
})

it('attaches ADE state using the thread workspace rather than the selected Code workspace', async () => {
  const { state } = await fixture(false)
  const ade = { ...admissionTestThread('ade-1'), workspaceMode: 'ade' as const, agentSurface: 'code' as const,
    workspace: '/work/ade' }
  state.adeThreads = [ade]
  state.activeThreadId = ade.id
  state.route = 'ade'
  expect(canAttachWidgetState(ade.id)).toBe(true)
  expect(canAttachWidgetState(request.threadId)).toBe(false)
  expect(canAttachWidgetState('unknown')).toBe(false)
  const workspaceRoot = threadWorkspaceRoot(ade.id)
  expect(workspaceRoot).toBe(ade.workspace)
  await attachAppSurfaceContext({ threadId: ade.id, workspaceRoot, key: 'gen-ui:ade', kind: 'gen-ui-state',
    title: 'ADE', summary: 'State', label: 'ADE', data: request.modelContent })
  expect(pendingComposerContexts(state).map(context => context.title)).toEqual(['ADE'])
})

it.each([false, true])('still sends and consumes the draft for normal messages (busy=%s)', async busy => {
  const { state, send, pending } = await fixture(busy)
  expect(await state.sendMessage('My message', 'agent')).toBe(true)
  expect(send.mock.calls[0][2]?.composerContexts).toEqual(pending.map(event => event.attachment))
  expect(state.extensionComposerContexts).toEqual([])
})
