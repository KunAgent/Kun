import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentMemoryCandidate } from '../../../../../kun/src/agents/agent-memory-capture-types'
import i18n from '../../i18n'
import { AgentMemoryCandidates } from './AgentMemoryCandidates'

const api = vi.hoisted(() => ({ request: vi.fn(), resource: vi.fn(), refresh: vi.fn() }))
vi.mock('./rooms-client', () => ({ roomsRequest: api.request, roomRequestId: () => 'request-one' }))
vi.mock('./agent-client', () => ({ agentPath: (id: string) => '/v1/agents/' + id, useAgentResource: api.resource }))
vi.mock('./RoomMessageBody', () => ({ RoomMessageBody: ({ body }: { body: string }) => createElement('p', {}, body) }))
vi.mock('../memory/MemoryEvidence', () => ({ MemoryEvidence: () => null }))
const candidate: AgentMemoryCandidate = { id: 'held', phase: 'candidate', participantAgentId: 'agent-a', roomId: 'room-a',
  rootRequestId: 'root-a', status: 'pending', action: 'create', runId: 'run-a', sourceMessageIds: [],
  captureScope: { conversationId: 'room-a', taskId: 'task-a' }, reason: 'invalid-relation related: review required',
  candidate: { content: 'Remember report links.', type: 'preference', confidence: .9, importance: .7,
    observedAt: '2026-01-01T00:00:00Z', tags: [], sources: [] } }
let renderer: ReactTestRenderer
const updated = vi.fn()
const accept = () => renderer.root.findAllByType('button').find((node) =>
  ['memoryRecordApproveNew', 'memoryRecordApproveReplace', 'memoryCodeAllow'].some((key) => node.children.includes(i18n.t(key))))!
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.clearAllMocks(); await i18n.changeLanguage('en')
  api.request.mockResolvedValue({})
})
afterEach(() => { if (renderer) act(() => renderer.unmount()); vi.unstubAllGlobals() })
async function mount(value = candidate, target?: { content: string; fingerprint: string; disabled: boolean }) {
  api.resource.mockReturnValue({ data: { candidates: [{ candidate: value, revision: 0, target }], jobs: [] }, refresh: api.refresh })
  await act(async () => { renderer = create(createElement(AgentMemoryCandidates, { agentId: 'agent-a', active: true, onUpdated: updated })) })
}
it('redacts old errors and sends only blocked job revisions after saving a model change', async () => {
  const jobs = [
    { id: 'quota', revision: 7, status: 'deferred', error: 'memory_quota_exhausted' },
    { id: 'legacy', revision: 5, status: 'failed', error: 'DO_NOT_DISPLAY' },
    { id: 'streaming', revision: 3, status: 'running' },
    { id: 'waiting', revision: 8, status: 'pending' }
  ]
  api.resource.mockReturnValue({ data: { candidates: [], jobs }, refresh: api.refresh })
  const props = { agentId: 'agent-a', active: true, changeModel: vi.fn(), onUpdated: updated }
  const view = (editingExtraction: boolean) => createElement(AgentMemoryCandidates, { ...props, editingExtraction })
  await act(async () => { renderer = create(view(true)) })
  const retry = () => renderer.root.findAllByType('button').find(node => node.children.includes('Retry now (2 batches)'))!
  expect(JSON.stringify(renderer.toJSON())).not.toContain('DO_NOT_DISPLAY')
  expect(JSON.stringify(renderer.toJSON())).toContain(i18n.t('memoryExtractionQuota'))
  expect(retry().props.disabled).toBe(true)
  await act(async () => renderer.update(view(false)))
  const submit = retry().props.onClick
  await act(async () => { submit(); submit() })
  expect(api.request).toHaveBeenCalledOnce()
  expect(api.request).toHaveBeenCalledWith('/v1/agents/agent-a/memory-work/retry', 'POST', {
    clientRequestId: 'request-one', jobs: [{ id: 'quota', revision: 7 }, { id: 'legacy', revision: 5 }]
  })
  expect(updated).toHaveBeenCalledOnce()
})
it('offers scoped targetless acceptance, displays review reason and deduplicates repeated clicks', async () => {
  await mount()
  expect(accept().props.disabled).toBe(false)
  expect(accept().children).toContain('Approve addition')
  expect(JSON.stringify(renderer.toJSON())).toContain(i18n.t('agentsMemoryTaskScoped'))
  expect(JSON.stringify(renderer.toJSON())).toContain(candidate.reason)
  expect(JSON.stringify(renderer.toJSON())).not.toContain(i18n.t('agentsMemoryTargetMissing'))
  let finish!: () => void
  api.request.mockReturnValue(new Promise<void>((resolve) => { finish = resolve }))
  const click = accept().props.onClick
  act(() => { click(); click() })
  expect(api.request).toHaveBeenCalledOnce()
  expect(api.request).toHaveBeenCalledWith('/v1/agents/agent-a/memory-candidates/held/decision', 'POST', {
    expectedRevision: 0, decision: 'allow', expectedTargetFingerprint: undefined, clientRequestId: 'request-one'
  })
  await act(async () => finish())
  expect(updated).toHaveBeenCalledOnce()
})
it.each([
  { ...candidate, action: 'update' as const },
  { ...candidate, action: 'supersede' as const },
  { ...candidate, targetId: 'missing-target' },
  { ...candidate, captureScope: undefined }
])('does not turn unavailable targets or unknown scope into creates', async (value) => {
  await mount(value)
  expect(accept().props.disabled).toBe(true)
  expect(api.request).not.toHaveBeenCalled()
})
it.each(['allow', 'skip'])('decides a single Code import without resubmitting its source: %s', async (decision) => {
  const code: AgentMemoryCandidate = { ...candidate, changeKind: 'create', reason: 'new_fact',
    codeImport: { id: 'import-1', project: 'Example', threadId: 'thread-1', turnId: 'turn-2', itemId: 'item-3', digest: 'digest' } }
  api.resource.mockReturnValue({ data: { candidates: [{ candidate: code, revision: 1 }], jobs: [] }, refresh: api.refresh })
  await act(async () => { renderer = create(createElement(AgentMemoryCandidates, {
    agentId: 'agent-a', conversationId: 'room-a', active: true, onUpdated: updated
  })) })
  expect(JSON.stringify(renderer.toJSON())).toContain(i18n.t('memoryReason_new_fact'))
  const button = renderer.root.findAllByType('button').find((node) => node.children.includes(decision === 'allow' ? 'Approve addition' : 'Skip'))!
  expect(button.props.disabled).toBe(false)
  await act(async () => button.props.onClick())
  expect(api.request).toHaveBeenCalledWith('/v1/agents/agent-a/memory-candidates/held/decision', 'POST', {
    decision, expectedRevision: 1, expectedTargetFingerprint: undefined, clientRequestId: 'request-one'
  })
})
it.each(['allow', 'skip'])('reviews Code differences and submits only visible revisions in a batch: %s', async (decision) => {
  const code: AgentMemoryCandidate = { ...candidate, id: 'code-1', action: 'update', targetId: 'memory',
    factKey: 'package_manager', normalizedValue: 'pnpm', changeKind: 'correct', reason: 'User correction',
    codeImport: { id: 'import-1', project: 'Example', threadId: 'thread-1', turnId: 'turn-2', itemId: 'item-3', digest: 'digest' },
    candidate: { ...candidate.candidate, content: 'pnpm' } }
  const fingerprint = 'a'.repeat(64)
  api.resource.mockReturnValue({ data: { candidates: [
    { candidate: code, revision: 7, target: { content: 'npm', fingerprint, disabled: false } },
    { candidate, revision: 0 },
    { candidate: { ...code, id: 'private', roomId: 'room-b', reason: 'Other room' }, revision: 3 }
  ], jobs: [] }, refresh: api.refresh })
  api.request.mockResolvedValueOnce({ decidedCount: 1, skippedConflicts: 1 })
  await act(async () => { renderer = create(createElement(AgentMemoryCandidates, {
    agentId: 'agent-a', conversationId: 'room-a', active: true, onUpdated: updated
  })) })
  const text = JSON.stringify(renderer.toJSON())
  for (const value of ['npm', 'pnpm', 'Example', 'thread-1', 'turn-2', 'item-3', 'Correction', 'User correction']) expect(text).toContain(value)
  expect(text).not.toContain('Other room')
  const batch = renderer.root.findAllByType('summary').find((node) => node.children.includes('Batch actions'))!
  expect(batch.parent!.type).toBe('details')
  expect(batch.parent!.props.open).toBeFalsy()
  const label = decision === 'allow' ? i18n.t('agentsMemoryAcceptAll', { count: 2 }) : i18n.t('agentsMemorySkipAll')
  const button = renderer.root.findAllByType('button').find((node) => node.children.includes(label))!
  await act(async () => button.props.onClick())
  expect(api.request).toHaveBeenCalledWith('/v1/agents/agent-a/memory-candidates/batch-decision', 'POST', {
    clientRequestId: 'request-one', decision, items: [
      { candidateId: 'code-1', expectedRevision: 7, expectedTargetFingerprint: fingerprint },
      { candidateId: 'held', expectedRevision: 0 }
    ]
  })
  expect(renderer.root.findByProps({ role: 'alert' }).children).toContain(i18n.t('memoryBatchConflicts', { count: 1 }))
  expect(updated).toHaveBeenCalledOnce()
})
it('shows both values for a stale replacement but prevents approval', async () => {
  await i18n.changeLanguage('zh')
  await mount({ ...candidate, action: 'supersede', targetId: 'target', targetFingerprint: 'a'.repeat(64) },
    { content: 'Previous', fingerprint: 'b'.repeat(64), disabled: false })
  const current = renderer.root.findAllByType('summary').find((node) => node.children.includes('当前'))!
  expect(current.parent!.props.open).toBe(true)
  const text = JSON.stringify(renderer.toJSON())
  expect(text).toContain('Previous')
  expect(text).toContain('改为')
  expect(text).toContain(candidate.candidate.content)
  expect(accept().children).toContain('批准替换')
  expect(accept().props.disabled).toBe(true)
  await act(async () => accept().props.onClick())
  expect(api.request).not.toHaveBeenCalled()
})
it('keeps disabled targets blocked', async () => {
  await mount({ ...candidate, action: 'update', targetId: 'target' }, { content: 'Old value', fingerprint: 'a'.repeat(64), disabled: true })
  expect(accept().props.disabled).toBe(true)
})
