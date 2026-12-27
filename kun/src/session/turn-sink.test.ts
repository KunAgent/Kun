import { expect, it, vi } from 'vitest'
import { KunTimelineTurnSink } from './turn-sink.js'
import { ApprovalActionEnvelopeSchema } from '../contracts/approvals.js'
import { ApprovalEvent } from '../contracts/events.js'
import type { ActingTurnModelRoute } from '../contracts/turns.js'
import type { ApprovalRequest } from '../domain/approval.js'
import { InMemoryApprovalGate } from '../adapters/in-memory-approval-gate.js'
import { InMemorySessionStore } from '../adapters/in-memory-session-store.js'
import { InMemoryUserInputGate } from '../adapters/in-memory-user-input-gate.js'
import { makeDelegatedAwaitApproval } from '../ade/delegated-approval.js'
import { SequentialIdGenerator } from '../ports/id-generator.js'
import type { RuntimeEventRecorder } from '../services/runtime-event-recorder.js'

function fixture(emitAll: (drafts: unknown) => Promise<void>) {
  return new KunTimelineTurnSink({ emitter: { emitAll } as never, approve: async () => 'deny',
    threadId: 'thread', turnId: 'turn', workspace: '/workspace', ids: { next: () => 'id' } })
}
it('serializes streamed writes and drains them before a caller can finish the turn', async () => {
  let release!: () => void
  const blocked = new Promise<void>((resolve) => { release = resolve })
  const completed: unknown[] = []
  const emitAll = vi.fn(async (drafts: unknown) => { await blocked; completed.push(drafts) })
  const sink = fixture(emitAll)
  void sink.emit([{ kind: 'first' }] as never)
  void sink.emit([{ kind: 'last' }] as never)
  let finished = false
  const flushing = sink.flush().then(() => { finished = true })
  await Promise.resolve()
  expect(emitAll).toHaveBeenCalledTimes(1)
  expect(finished).toBe(false)
  release(); await flushing
  expect(completed).toEqual([[{ kind: 'first' }], [{ kind: 'last' }]])
})
it('observes asynchronous stream errors and surfaces them from flush instead of silently completing', async () => {
  const sink = fixture(async () => { throw new Error('rejected timeline write') })
  void sink.emit([])
  await expect(sink.flush()).rejects.toThrow('rejected timeline write')
})

it('drains preceding native explanations before asking for an approval or input', async () => {
  const order: string[] = []
  const gate = new InMemoryUserInputGate()
  const sink = new KunTimelineTurnSink({
    emitter: {
      emitAll: async () => { order.push('received') },
      flush: async () => { order.push('flushed') }
    } as never,
    approve: async () => { order.push('approve'); return 'deny' }, userInputGate: gate,
    threadId: 'thread', turnId: 'turn', workspace: '/workspace', ids: new SequentialIdGenerator()
  })
  void sink.emit([])
  await sink.requestApproval({ kind: 'command', summary: 'check', detail: { command: 'test', cwd: '/workspace' } })
  expect(order).toEqual(['received', 'flushed', 'approve'])
  void sink.emit([])
  const pending = sink.requestUserInput({ kind: 'input', prompt: 'Which case?' })
  await vi.waitFor(() => expect(gate.pending('thread')).toHaveLength(1))
  sink.dispose()
  await expect(pending).resolves.toEqual({ cancelled: true })
  expect(order.slice(3)).toEqual(['received', 'flushed'])
})

it('does not open interactive gates after cancellation during the preceding write', async () => {
  const controller = new AbortController()
  const gate = new InMemoryUserInputGate()
  const approve = vi.fn(async () => 'allow' as const)
  const sink = new KunTimelineTurnSink({
    emitter: { emitAll: async () => { controller.abort() } } as never,
    threadId: 'thread', turnId: 'turn', workspace: '/workspace', ids: new SequentialIdGenerator(),
    signal: controller.signal, approve, userInputGate: gate
  })
  void sink.emit([])
  const permission = sink.requestApproval({ kind: 'command', summary: 'check', detail: { command: 'test', cwd: '/workspace' } })
  const question = sink.requestUserInput({ kind: 'input', prompt: 'Which case?' })
  await expect(permission).resolves.toEqual({ decision: 'decline' })
  await expect(question).resolves.toEqual({ cancelled: true })
  expect(approve).not.toHaveBeenCalled()
  expect(gate.pending('thread')).toEqual([])
})

it('passes a valid command action to the approval gate and returns its decision', async () => {
  const approve = vi.fn(async (approval: ApprovalRequest) => {
    ApprovalActionEnvelopeSchema.parse(approval.action)
    return 'deny' as const
  })
  const sink = new KunTimelineTurnSink({ emitter: { emitAll: vi.fn() } as never, approve,
    threadId: 'thread', turnId: 'turn', workspace: '/workspace', ids: { next: () => 'id' } })
  await expect(sink.requestApproval({ kind: 'command', summary: 'read file',
    detail: { command: 'cat file', cwd: '/workspace', reason: 'inspect' } }))
    .resolves.toEqual({ decision: 'decline' })
  expect(approve).toHaveBeenCalledOnce()
  expect(approve.mock.calls[0][0].action).toMatchObject({
    kind: 'command', toolName: 'command_execution', workspace: '/workspace',
    cwd: '/workspace', arguments: { command: 'cat file' },
    effects: { processExecution: true }, targets: expect.arrayContaining([
      { kind: 'command', value: 'cat file' }
    ])
  })
})

it.each(['file-change', 'permissions'] as const)('sends a valid %s action and respects approval', async (kind) => {
  const approve = vi.fn(async (approval: ApprovalRequest) => {
    ApprovalActionEnvelopeSchema.parse(approval.action)
    return 'allow' as const
  })
  const sink = new KunTimelineTurnSink({ emitter: { emitAll: vi.fn() } as never, approve,
    threadId: 'thread', turnId: 'turn', workspace: '/workspace', ids: { next: () => 'id' } })
  await expect(sink.requestApproval({ kind, summary: 'approval', detail: { cwd: '/workspace' }, risky: true }))
    .resolves.toEqual({ decision: 'accept' })
  expect(approve.mock.calls[0][0].action?.requiresUserDecision).toBe(true)
  expect(approve.mock.calls[0][0].action?.effects.guiAutomation).toBe(false)
})

it('handles blank command/cwd fields, extracts grantRoot and nested tool targets, and redacts summary secrets', async () => {
  const seen: ApprovalRequest[] = []
  const approve = vi.fn(async (approval: ApprovalRequest) => {
    ApprovalActionEnvelopeSchema.parse(approval.action)
    seen.push(approval)
    return 'allow' as const
  })
  const sink = new KunTimelineTurnSink({ emitter: { emitAll: vi.fn() } as never, approve,
    threadId: 'thread', turnId: 'turn', workspace: '/workspace', ids: { next: () => 'id' } })

  await expect(sink.requestApproval({
    kind: 'command',
    summary: 'curl -H "Authorization: Bearer super_secret_token_123456" https://example.com',
    detail: { command: '   ', cwd: '' }
  })).resolves.toEqual({ decision: 'accept' })
  expect(seen[0].summary).not.toContain('super_secret_token_123456')
  expect(seen[0].action?.reason).not.toContain('super_secret_token_123456')

  await expect(sink.requestApproval({
    kind: 'file-change',
    summary: 'write file',
    detail: { grantRoot: '/workspace/frontend' }
  })).resolves.toEqual({ decision: 'accept' })
  expect(seen[1].action).toMatchObject({
    kind: 'file',
    effects: { network: false, externalWrite: true, processExecution: false, guiAutomation: false },
    targets: expect.arrayContaining([{ kind: 'file', value: '/workspace/frontend' }])
  })

  await expect(sink.requestApproval({
    kind: 'command',
    summary: 'bash ls',
    detail: { toolName: 'bash', input: { command: 'ls -la', cwd: '/workspace/sub' } },
    risky: true
  })).resolves.toEqual({ decision: 'accept' })
  expect(seen[2].action).toMatchObject({
    kind: 'command',
    cwd: '/workspace/sub',
    targets: expect.arrayContaining([
      { kind: 'command', value: 'ls -la' },
      { kind: 'file', value: '/workspace/sub' }
    ])
  })
})

it('fails closed with a diagnostic instead of throwing when envelope construction fails', async () => {
  const approve = vi.fn(async () => 'allow' as const)
  const diagnostic = vi.fn()
  const sink = new KunTimelineTurnSink({ emitter: { emitAll: vi.fn() } as never, approve,
    threadId: 'thread', turnId: 'turn', workspace: '/workspace', ids: { next: () => 'id' }, diagnostic })

  await expect(sink.requestApproval({
    kind: 'command',
    summary: 'huge command',
    detail: { command: 'x'.repeat(8_193) }
  })).resolves.toEqual({ decision: 'decline' })
  expect(approve).not.toHaveBeenCalled()
  expect(diagnostic).toHaveBeenCalledWith(expect.stringContaining('approval request failed closed'))

  const emptyWorkspaceSink = new KunTimelineTurnSink({ emitter: { emitAll: vi.fn() } as never, approve,
    threadId: 'thread', turnId: 'turn', workspace: '   ', ids: { next: () => 'id' }, diagnostic })
  await expect(emptyWorkspaceSink.requestApproval({
    kind: 'command',
    summary: 'ls',
    detail: { command: 'ls' }
  })).resolves.toEqual({ decision: 'decline' })
  expect(approve).not.toHaveBeenCalled()
})

const longCommand = 'echo '.padEnd(2_113 - ' && echo end'.length, 'x') + ' && echo end'

it.each([
  { command: "Get-Content -LiteralPath './frontend/package.json' -Raw", risky: false, decision: 'allow', expected: 'accept' },
  { command: longCommand, risky: false, decision: 'allow', expected: 'accept' },
  { command: longCommand, risky: true, decision: 'deny', expected: 'decline' }
] as const)('emits a valid delegated command event and honors the gate ($decision, risky=$risky, case $#)', async ({ command, risky, decision, expected }) => {
  const gate = new InMemoryApprovalGate()
  const recorded: unknown[] = []
  const events = {
    record: vi.fn(async (draft: Record<string, unknown>) => {
      const event = {
        ...draft,
        seq: recorded.length + 1,
        timestamp: new Date().toISOString()
      }
      ApprovalEvent.parse(event)
      recorded.push(event)
    })
  } as unknown as RuntimeEventRecorder
  const awaitApproval = makeDelegatedAwaitApproval({ approvalGate: gate, events }, {
    approvalPolicy: 'on-request',
    sandboxMode: 'workspace-write',
    approvalReviewer: 'user',
    actingModelRoute: {} as ActingTurnModelRoute,
    intent: 'Inspect package.json',
    signal: new AbortController().signal
  })
  const sink = new KunTimelineTurnSink({
    emitter: { emitAll: vi.fn() } as never,
    approve: async (approval) => {
      const res = await awaitApproval(approval)
      return typeof res === 'string' ? res : res.decision
    },
    threadId: 'thread-1',
    turnId: 'turn-1',
    workspace: '/repo',
    ids: { next: () => 'approval-1' }
  })

  const pending = sink.requestApproval({
    kind: 'command',
    summary: command,
    risky,
    detail: {
      command,
      cwd: '/repo',
      reason: 'Inspect dependencies',
      commandActions: [{ type: 'read' }]
    }
  })
  await new Promise((resolve) => setImmediate(resolve))
  expect(recorded).toHaveLength(1)
  const event = ApprovalEvent.parse(recorded[0])
  expect(event.kind).toBe('approval_requested')
  expect(event.action?.targets).toContainEqual({ kind: 'command', value: command })
  if (risky) expect(event.action?.requiresUserDecision).toBe(true)
  if (command === longCommand) {
    expect(command).toHaveLength(2_113)
    expect(Buffer.byteLength(event.action!.reason)).toBeLessThanOrEqual(2_048)
    expect(Buffer.byteLength(event.summary!)).toBeLessThanOrEqual(2_048)
  }
  gate.decide('approval-1', decision)
  await expect(pending).resolves.toEqual({ decision: expected })
})

it('allocates unique itemIds, persists user_input item/events, and settles select responses as answers.value', async () => {
  const gate = new InMemoryUserInputGate()
  const sessionStore = new InMemorySessionStore()
  const ids = new SequentialIdGenerator()
  const applied: unknown[] = []
  const updated: unknown[] = []
  const recorded: Array<Record<string, unknown>> = []
  const turns = {
    applyItem: vi.fn(async (_threadId: string, item: unknown) => { applied.push(item) }),
    updateItem: vi.fn(async (_threadId: string, itemId: string, patch: unknown) => {
      updated.push({ itemId, patch })
      return null
    })
  }
  const events = {
    record: vi.fn(async (draft: Record<string, unknown>) => {
      const event = { ...draft, seq: recorded.length + 1, timestamp: '2026-12-08T00:00:00.000Z' }
      recorded.push(event)
      await sessionStore.appendEvent('thread-1', event as never)
      return event
    })
  } as unknown as RuntimeEventRecorder

  const sink = new KunTimelineTurnSink({
    emitter: { emitAll: vi.fn() } as never,
    approve: async () => 'deny',
    userInputGate: gate,
    turns,
    events,
    sessionStore,
    nowIso: () => '2026-12-08T00:00:01.000Z',
    threadId: 'thread-1',
    turnId: 'turn-1',
    workspace: '/repo',
    ids
  })

  const first = sink.requestUserInput({
    kind: 'select',
    prompt: 'Pick one',
    options: [{ id: 'a', label: 'a' }, { id: 'b', label: 'b' }]
  })
  await vi.waitFor(() => expect(recorded).toHaveLength(1))
  const [req1] = gate.pending('thread-1')
  expect(req1).toBeDefined()
  expect(req1!.itemId).not.toBe('item_turn-1_user')
  expect(req1!.questions).toEqual([{
    header: 'Pick one',
    id: 'value',
    question: 'Pick one',
    selectionMode: 'single',
    options: [
      { label: 'a', description: '' },
      { label: 'b', description: '' }
    ]
  }])
  expect(applied[0]).toMatchObject({ kind: 'user_input', id: req1!.itemId, inputId: req1!.id, status: 'pending' })
  expect(recorded[0]).toMatchObject({ kind: 'user_input_requested', itemId: req1!.itemId, inputId: req1!.id })

  gate.resolve(req1!.id, {
    status: 'submitted',
    answers: [{ id: 'value', label: 'b', value: 'b' }]
  })
  await expect(first).resolves.toEqual({ answers: { value: 'b' } })
  expect(updated[0]).toMatchObject({
    itemId: req1!.itemId,
    patch: { status: 'submitted', answers: [{ id: 'value', label: 'b', value: 'b' }] }
  })
  expect(recorded[1]).toMatchObject({ kind: 'user_input_resolved', itemId: req1!.itemId, status: 'submitted' })
  expect(gate.pending('thread-1')).toEqual([])

  const second = sink.requestUserInput({ kind: 'input', prompt: 'Second prompt' })
  await vi.waitFor(() => expect(gate.pending('thread-1')).toHaveLength(1))
  const [req2] = gate.pending('thread-1')
  expect(req2!.itemId).not.toBe(req1!.itemId)
  expect(req2!.itemId).not.toBe('item_turn-1_user')
  gate.resolve(req2!.id, { status: 'cancelled' })
  await expect(second).resolves.toEqual({ cancelled: true })
})

it('cancels pending user_input gate entries on abort and dispose without leaking', async () => {
  const gate = new InMemoryUserInputGate()
  const sessionStore = new InMemorySessionStore()
  const controller = new AbortController()
  const recorded: Array<Record<string, unknown>> = []
  const turns = {
    applyItem: vi.fn(async () => undefined),
    updateItem: vi.fn(async () => null)
  }
  const events = {
    record: vi.fn(async (draft: Record<string, unknown>) => {
      const event = { ...draft, seq: recorded.length + 1, timestamp: '2026-12-08T00:00:00.000Z' }
      recorded.push(event)
      await sessionStore.appendEvent('thread-abort', event as never)
      return event
    })
  } as unknown as RuntimeEventRecorder

  const abortSink = new KunTimelineTurnSink({
    emitter: { emitAll: vi.fn() } as never,
    approve: async () => 'deny',
    userInputGate: gate,
    turns,
    events,
    sessionStore,
    signal: controller.signal,
    threadId: 'thread-abort',
    turnId: 'turn-1',
    workspace: '/repo',
    ids: new SequentialIdGenerator()
  })
  const abortedReq = abortSink.requestUserInput({ kind: 'input', prompt: 'Wait for abort' })
  await vi.waitFor(() => expect(gate.pending('thread-abort')).toHaveLength(1))
  controller.abort(new Error('turn stopped'))
  await expect(abortedReq).resolves.toEqual({ cancelled: true })
  expect(gate.pending('thread-abort')).toEqual([])
  await vi.waitFor(() => {
    expect(recorded.some((e) => e.kind === 'user_input_resolved' && e.status === 'cancelled')).toBe(true)
  })

  const disposeSink = new KunTimelineTurnSink({
    emitter: { emitAll: vi.fn(), dispose: vi.fn() } as never,
    approve: async () => 'deny',
    userInputGate: gate,
    turns,
    events,
    sessionStore,
    threadId: 'thread-dispose',
    turnId: 'turn-2',
    workspace: '/repo',
    ids: new SequentialIdGenerator()
  })
  const disposedReq = disposeSink.requestUserInput({ kind: 'input', prompt: 'Wait for dispose' })
  await vi.waitFor(() => expect(gate.pending('thread-dispose')).toHaveLength(1))
  disposeSink.dispose()
  await expect(disposedReq).resolves.toEqual({ cancelled: true })
  expect(gate.pending('thread-dispose')).toEqual([])
  await expect(disposeSink.requestUserInput({ kind: 'input', prompt: 'After dispose' }))
    .resolves.toEqual({ cancelled: true })
  expect(gate.pending('thread-dispose')).toEqual([])
})

it('does not overwrite a user_input item to cancelled when abort races with a claimed submission', async () => {
  const gate = new InMemoryUserInputGate()
  const sessionStore = new InMemorySessionStore()
  const controller = new AbortController()
  const updated: Array<{ itemId: string; patch: unknown }> = []
  const recorded: Array<Record<string, unknown>> = []
  const turns = {
    applyItem: vi.fn(async () => undefined),
    updateItem: vi.fn(async (_threadId: string, itemId: string, patch: unknown) => {
      updated.push({ itemId, patch })
      return null
    })
  }
  const events = {
    record: vi.fn(async (draft: Record<string, unknown>) => {
      const event = { ...draft, seq: recorded.length + 1, timestamp: '2026-12-08T00:00:00.000Z' }
      recorded.push(event)
      await sessionStore.appendEvent('thread-claim', event as never)
      return event
    })
  } as unknown as RuntimeEventRecorder

  const sink = new KunTimelineTurnSink({
    emitter: { emitAll: vi.fn() } as never,
    approve: async () => 'deny',
    userInputGate: gate,
    turns,
    events,
    sessionStore,
    signal: controller.signal,
    threadId: 'thread-claim',
    turnId: 'turn-1',
    workspace: '/repo',
    ids: new SequentialIdGenerator()
  })

  const pending = sink.requestUserInput({ kind: 'input', prompt: 'Claim race' })
  await vi.waitFor(() => expect(gate.pending('thread-claim')).toHaveLength(1))
  const [req] = gate.pending('thread-claim')
  const claim = gate.claimResolution(req!.id)
  expect(claim).toBeDefined()

  controller.abort(new Error('turn aborted mid-submit'))
  await expect(pending).resolves.toEqual({ cancelled: true })
  expect(updated).toEqual([])
  expect(recorded.filter((event) => event.kind === 'user_input_resolved')).toEqual([])

  expect(claim!.resolve({
    status: 'submitted',
    answers: [{ id: 'answer', label: 'Yes', value: 'Yes' }]
  })).toBe(true)
})
