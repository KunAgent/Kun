import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { stripThreadItemBodies } from '../adapters/hybrid/hybrid-thread-projection.js'
import { makeHarness } from '../../tests/loop-test-harness.js'
import { HybridMemoryStore } from '../adapters/hybrid/hybrid-memory-store.js'
import { CapabilityRegistry } from '../adapters/tool/capability-registry.js'
import { defaultLocalTools } from '../adapters/tool/local-tool-host.js'
import { buildMemoryToolProviders } from '../adapters/tool/memory-tool-provider.js'
import { MemoryCapabilityConfig } from '../contracts/capabilities.js'
import { createThreadRecord } from '../domain/thread.js'
import { bindGmailThreadDataProtection } from '../gmail/thread-data-state.js'
import { FileMemoryStore, type MemoryStore } from '../memory/memory-store.js'
import type { ModelClient, ModelRequest } from '../ports/model-client.js'
import { roomResultProvider } from '../rooms/room-result-tools.js'
import { RoomRuntime } from '../rooms/room-runtime.js'
import type { RoomRequestState, RoomRuntimeDeps } from '../rooms/room-runtime-types.js'
import { SqliteRoomStore } from '../rooms/room-store-sqlite.js'
import { quickCreateAgent } from './agent-chat-entry.js'
import { AgentDirectRunner } from './agent-direct-runner.js'
import { updateDirectWorkspace } from './agent-direct-service.js'
import { AgentMemoryCoordinator } from './agent-memory-coordinator.js'
import { frozenAgentMemoryId } from './agent-memory-input.js'
import { memoryBlockedByForgetting, MemoryForgottenError, readMemoryForgetting } from '../memory/memory-forgetting.js'
import { HybridThreadStore } from '../adapters/hybrid/hybrid-thread-store.js'
import { LifecycleFencedSessionStore, LifecycleFencedThreadStore, ThreadLifecycleFence } from '../services/thread-lifecycle-fence.js'
import { HybridSessionStore } from '../adapters/hybrid/hybrid-session-store.js'
import { decideAgentMemoryCandidate } from './agent-memory-candidates.js'
import { runAgentMemoryTidyUp } from './agent-memory-tidy-up.js'
import { MemoryMaintenance } from './memory-maintenance.js'
import { bindRoutineMemory, routineMemoryTurnObserver } from './routine-memory-runtime.js'
import { observeRoutineMemory, readRoutineRecords } from './routine-memory-store.js'

const cleanup: Array<() => Promise<void>> = []
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close() })

async function fixture(backend: 'file' | 'hybrid') {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'kun-routine-memory-')))
  const workspace = join(root, 'project-a'), other = join(root, 'project-b'), dataDir = join(root, 'data')
  await Promise.all([workspace, other, dataDir].map(path => mkdir(path)))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  let policy = MemoryCapabilityConfig.parse({ enabled: true })
  let permission = new AbortController()
  const memory: MemoryStore = backend === 'hybrid'
    ? new HybridMemoryStore({ dataDir, config: () => policy })
    : new FileMemoryStore({ rootDir: join(dataDir, 'memory'), config: () => policy })
  cleanup.push(async () => { await memory.shutdown?.() })
  const requests: ModelRequest[] = []
  let reviewOutput = (): { proposals: unknown[] } => ({ proposals: [] })
  const isReview = (req: ModelRequest) => req.privateModelUtility === true && req.systemPrompt?.includes('cited original messages')
  const sent = new Map<string, number>()
  const model: ModelClient = { model: 'fake', provider: 'fake', async *stream(req) {
    requests.push(req)
    if (req.privateModelUtility) {
      yield { kind: 'assistant_text_delta', text: isReview(req) ? JSON.stringify(reviewOutput()) : '{"candidates":[]}' }
    } else if (req.tools.some(tool => tool.name === 'send_im_message') && (sent.get(req.turnId) ?? 0) < 2) {
      const count = sent.get(req.turnId) ?? 0
      sent.set(req.turnId, count + 1)
      yield { kind: 'tool_call_complete', callId: `${req.turnId}-${count}`, toolName: 'send_im_message',
        arguments: { phase: count ? 'final' : 'start', text: count ? '已收到。' : '我看一下。' } }
      yield { kind: 'completed', stopReason: 'tool_calls' }
      return
    } else yield { kind: 'assistant_text_delta', text: 'OK' }
    yield { kind: 'completed', stopReason: 'stop' }
  } }
  const h = makeHarness(model, { memoryStore: memory })
  // Production's HybridThreadStore returns metadata without prompt or item bodies.
  const readMetadata = h.threadStore.getMetadata.bind(h.threadStore)
  vi.spyOn(h.threadStore, 'getMetadata').mockImplementation(async id => {
    const row = await readMetadata(id)
    return row && stripThreadItemBodies(row)
  })
  const sessionStore: RoomRuntimeDeps['sessions'] = Object.assign(h.sessionStore, {
    async loadDurableItemPage(threadId: string, options: import('../ports/session-store.js').ItemHistoryPageOptions) {
      const items = (await h.sessionStore.loadItems(threadId)).filter(item => item.turnId === options.turnId)
      return { items, hasMore: false, itemBytes: Buffer.byteLength(JSON.stringify(items)) }
    }
  })
  h.toolHost.replaceRuntimeComponents({ registry: new CapabilityRegistry([
    { id: 'builtin', kind: 'built-in', enabled: true, available: true, tools: defaultLocalTools },
    roomResultProvider(h.threadStore), ...buildMemoryToolProviders(memory)
  ]) })
  const store = new SqliteRoomStore({ path: join(dataDir, 'rooms.sqlite') })
  cleanup.push(() => store.close())
  const deps: RoomRuntimeDeps = { store, memoryStore: memory, threads: h.threads, threadStore: h.threadStore,
    turns: h.turns, sessions: sessionStore, approvals: h.approvalGate, inputs: h.userInputGate,
    dataDir, runTurn: (id, turnId) => h.loop.runTurn(id, turnId), model: () => ({ model: 'fake', providerId: 'fake' }),
    profiles: () => ({ general: { mode: 'subagent', toolPolicy: 'inherit' } }), assertOwnership: async () => {},
    routineMemoryPolicy: () => policy, routineMemorySignal: () => permission.signal,
    peerModels: { client: model, roles: () => undefined } }
  const rooms = new RoomRuntime(deps)
  cleanup.push(async () => { await rooms.close(); await h.turns.interruptActiveTurns() })
  const capture = new AgentMemoryCoordinator(deps)
  cleanup.push(() => capture.close(), async () => { unbind() })
  const unbind = bindRoutineMemory(rooms, [h.threadStore])
  h.events.addObserver(routineMemoryTurnObserver(h.threadStore))
  const { agentId, roomId } = await quickCreateAgent(rooms.agents, { clientRequestId: 'kun' }, true)
  await capture.tick()
  const grant = (...codeProjects: string[]) => rooms.workbench.directory.set({ codeProjects, workRoots: [] })
  await grant(workspace, other)
  await updateDirectWorkspace(rooms, roomId, { action: 'workspace', path: workspace, clientRequestId: 'bind-project',
    expectedRevision: (await rooms.service.get(roomId)).revision })
  let id = 0
  async function code(prompt: string, path = workspace, surface: 'code' | 'write' = 'code', afterCreate?: (thread: string) => void) {
    const threadId = `code-${++id}`
    await h.threadStore.upsert(createThreadRecord({ id: threadId, title: 'fixture', workspace: path, model: 'fake',
      workspaceMode: 'code', agentSurface: surface }))
    afterCreate?.(threadId)
    return codeTurn(threadId, prompt, surface)
  }
  async function codeTurn(threadId: string, prompt: string, surface: 'code' | 'write' = 'code') {
    const started = await h.turns.startTurn({ threadId, request: { prompt, agentSurface: surface, clientSurface: 'gui' } })
    await h.loop.runTurn(threadId, started.turnId)
    return readTurn(threadId, started.turnId)
  }
  async function readTurn(threadId: string, turnId: string) {
    const turn = (await h.threadStore.get(threadId))!.turns.find(turn => turn.id === turnId)!
    expect(turn.status).toBe('completed')
    const seen = requests.filter(req => req.turnId === turnId)
    expect(seen).not.toHaveLength(0)
    return { turn, context: seen.flatMap(req => req.contextInstructions ?? []).join('\n'),
      history: seen.flatMap(req => req.history), modelInput: JSON.stringify(seen), requests: seen }
  }
  const direct = new AgentDirectRunner(deps, rooms.service)
  async function chat(body: string, options: { afterSend?: () => void; deferCapture?: boolean } = {}) {
    const msg = await rooms.service.send(roomId, { clientRequestId: `chat-${++id}`, body })
    options.afterSend?.()
    for (let i = 0; i < 15; i++) {
      const row = (await store.get<RoomRequestState>('request', msg.requestId))!
      if (row.value.status === 'completed') {
        // The background coordinator can be finishing an earlier extraction.
        // Drain the actual job for this request instead of assuming one tick.
        for (let tick = 0; !options.deferCapture && tick < 10; tick++) {
          await capture.tick()
          const jobs = await store.list<{ rootRequestId: string; status: string }>('agent_memory_job', { phase: 'capture', roomId })
          if (jobs.some(job => job.value.rootRequestId === msg.requestId && ['completed', 'cancelled', 'deferred'].includes(job.value.status))) break
          await new Promise<void>(resolve => setImmediate(resolve))
        }
        return readTurn(row.value.threadId, row.value.turnId!)
      }
      await direct.tick(row)
      const next = (await store.get<RoomRequestState>('request', msg.requestId))!
      if (next.value.turnId && (await h.threadStore.get(next.value.threadId))?.turns.some(
        turn => turn.id === next.value.turnId && turn.status === 'queued')) {
        await h.turns.startNextQueuedTurn(next.value.threadId)
        await h.loop.runTurn(next.value.threadId, next.value.turnId)
      }
    }
    throw new Error('direct request did not finish')
  }
  const access = { agent: { agentId, conversationId: roomId, manage: true } }
  async function teachLesson(original: string, summary: string, locked = false) {
    await chat(original)
    const request = (await store.list<RoomRequestState>('request', { roomId })).find(row => row.value.message.body === original)
    const id = request?.value.sourceMessageId
    if (!id) throw new Error('missing original user message')
    const sources = await rooms.agentMemory.evidence(agentId, roomId, [id])
    return memory.create({ scope: 'user', type: 'insight', content: summary, sources,
      agentContext: { schemaVersion: 1, agentId, sourceConversationId: roomId,
        shared: false, sharedConversationIds: [], sharedProjectRoots: [], locked } })
  }
  async function edit(key: string, patch: { content?: string; locked?: boolean; disabled?: boolean; forget?: true; rollbackRevision?: number }) {
    const service = rooms.agentMemory
    const row = (await service.list(agentId, {}, roomId)).memories.find(entry => entry.memory.factKey === key)!
    await service.edit(agentId, row.memory.id, { clientRequestId: `edit-${++id}`, expectedFingerprint: row.fingerprint, ...patch }, roomId)
    return row.memory.id
  }
  const routine = () => readRoutineRecords(memory, { roomId, project: workspace, user: true }, 8)
  const values = async () => (await routine()).map(record => record.normalizedValue).sort()
  return { memory, store, rooms, roomId, agentId, access, code, codeTurn, chat, teachLesson, workspace, other, h, grant,
    model, capture, edit, routine, values, captures: () => requests.filter(req => req.responseFormat === 'json_object' && !isReview(req)),
    reviewRequests: () => requests.filter(isReview), setReviewOutput(fn: typeof reviewOutput) { reviewOutput = fn },
    setEnabled(enabled: boolean) {
      policy = { ...policy, enabled }
      if (!enabled) permission.abort()
      else if (permission.signal.aborted) permission = new AbortController()
    } }
}

describe.each(['file', 'hybrid'] as const)('routine memory with %s', backend => {
  it('automatically shares one revision chain both ways, at the real model input, without an extraction run', async () => {
    const f = await fixture(backend)
    await f.code('项目默认使用 npm。以后回答保持简洁。')
    const fromCode = await f.chat('总结一下当前的工作。')
    expect(fromCode.context).toContain('Project package manager: npm')
    expect(fromCode.context).toContain('Reply length: 简洁 / concise')
    expect(fromCode.turn.prompt).not.toContain('Project package manager: npm')
    expect(JSON.stringify(fromCode.history)).not.toContain('Project package manager: npm')
    expect(JSON.stringify(fromCode.turn.items)).not.toContain('Project package manager: npm')
    await f.chat('这个项目改用 pnpm。以后用中文回答。')
    const fromChat = await f.code('总结一下当前的工作。')
    expect(fromChat.context).toContain('Project package manager: pnpm')
    expect(fromChat.context).not.toContain('Project package manager: npm')
    expect(fromChat.context).toContain('Reply language: 中文 / Chinese')
    expect(fromChat.turn.injectedDirectiveIds).toEqual([])
    expect(fromChat.turn.injectedMemoryIds).toHaveLength(3)
    const records = await f.memory.list(f.access)
    const manager = records.find(record => record.factKey === 'package-manager')!
    expect(records).toHaveLength(3)
    expect(manager.history[0].snapshot.normalizedValue).toBe('npm')
    expect(manager.validFrom).toBe(manager.observedAt)
    expect(await f.store.list('agent_memory_job', { phase: 'candidate' })).toEqual([])
    // The non-routine question may use the pre-existing model extraction lane.
    // The explicit facts did not enter it or produce a pending candidate.
    const facts = (await f.store.list<RoomRequestState>('request', { roomId: f.roomId })).find(row => row.value.message.body.startsWith('这个项目改用'))!
    expect(await f.store.list('room_run', { phase: 'memory', rootRequestId: facts.id })).toEqual([])
  })

  it('carries compound preferences both ways and asks before persisting unrecognized wording', async () => {
    const f = await fixture(backend)
    await f.code('帮我看一下打包失败的日志。以后用中文回答，尽量简洁。')
    const chat = await f.chat('更正：以后优先用表格说明变更。')
    expect(chat.context).toContain('Reply language: 中文 / Chinese')
    expect(chat.context).toContain('Reply length: 简洁 / concise')
    expect(chat.context).toContain('No automatic memory change was made')
    expect(chat.turn.prompt).not.toContain('No automatic memory change was made')
    const correction = (await f.store.list<RoomRequestState>('request', { roomId: f.roomId }))
      .find(row => row.value.message.body === '更正：以后优先用表格说明变更。')!
    expect(await f.store.list('room_run', { phase: 'memory', rootRequestId: correction.id })).toEqual([])
    expect((await f.memory.list(f.access)).map(record => record.factKey).sort()).toEqual(['reply-language', 'reply-length'])
    await f.chat('更正：以后用英文回答，尽量详细。')
    const code = await f.code('Summarize the changes')
    expect(code.context).toContain('Reply language: 英文 / English')
    expect(code.context).toContain('Reply length: 详细 / detailed')
    expect(code.context).not.toContain('Reply language: 中文')
    expect(code.context).not.toContain('No automatic memory change was made')
  })

  it('does not collect or recall disabled requests, even when re-enabled before admission or discovery', async () => {
    const f = await fixture(backend)
    const content = 'I prefer design notes in tables.'
    const { memory } = await f.rooms.agentMemory.create(f.agentId, { content, type: 'preference',
      clientRequestId: 'legacy', conversationId: f.roomId })
    await f.code('以后回答简洁。')
    f.setEnabled(false)
    expect(await f.rooms.agentMemory.available(f.agentId)).toBe(false)
    expect(await f.rooms.agentMemory.available('another-agent')).toBe(true)
    const off = await f.chat('以后用中文回答。')
    const late = await f.chat('I prefer design notes in tables.', { afterSend: () => f.setEnabled(true), deferCapture: true })
    for (const { turn, context } of [off, late]) {
      const frozen = await f.store.get<{ memoryIds: string[] }>('context', frozenAgentMemoryId(turn.threadId, turn.clientRequestId!))
      expect(frozen?.value.memoryIds).toEqual([])
      expect(context).not.toContain('Reply length')
    }
    const restarted = new AgentMemoryCoordinator(f.rooms.deps)
    cleanup.push(() => restarted.close())
    await restarted.tick()
    expect(f.captures()).toEqual([])
    expect(await f.store.list('agent_memory_job', { phase: 'capture' })).toEqual([])
    expect(await f.values()).toEqual(['concise'])
    const on = await f.chat('Review the design notes in tables.')
    expect(on.turn.prompt).toContain(memory.id)
    expect(on.context).toContain('Reply length')
    const extracted = f.captures().flatMap(req => {
      const item = req.history[0]
      const payload = JSON.parse('text' in item ? item.text : '{}')
      expect(payload.operation).toBe('agent_memory_capture')
      return payload.sources.filter((s: { author: string }) => s.author === 'user').map((s: { text: string }) => s.text)
    })
    expect([...new Set(extracted)]).toEqual(['Review the design notes in tables.'])
    await f.chat('以后用英文回答。')
    expect(await f.values()).toEqual(['concise', 'en'])
  })

  it('rechecks the live policy at physical dispatch without relying on a tick or a cancellation signal', async () => {
    const f = await fixture(backend)
    f.rooms.deps.routineMemorySignal = undefined
    const normal = f.model.stream.bind(f.model)
    let attempts = 0, sent = 0
    f.model.stream = async function* (req) {
      if (req.responseFormat === 'json_object') {
        attempts++
        f.setEnabled(false)
        try { await req.beforeProviderDispatch?.() } finally { f.setEnabled(true) }
        sent++
      }
      yield* normal(req)
    }
    await f.chat('I prefer design notes in tables.')
    await f.capture.tick()
    expect({ attempts, sent }).toEqual({ attempts: 1, sent: 0 })
    const [job] = await f.store.list<{ status: string; snapshot?: unknown }>('agent_memory_job', { phase: 'capture' })
    expect(job.value.status).toBe('cancelled')
    expect(job.value.snapshot).toBeUndefined()
    expect(await f.memory.list(f.access)).toEqual([])
  })

  it('cancels an in-flight legacy extraction and does not accept the late result after re-enabling', async () => {
    const f = await fixture(backend)
    const normal = f.model.stream.bind(f.model)
    let release!: () => void
    const blocked = new Promise<void>(resolve => { release = resolve })
    const calls: ModelRequest[] = []
    f.model.stream = async function* (req) {
      if (req.responseFormat !== 'json_object') { yield* normal(req); return }
      calls.push(req)
      const item = req.history[0]
      const payload = JSON.parse('text' in item ? item.text : '{}')
      const source = payload.sources.find((s: { author: string }) => s.author === 'user')
      await blocked
      yield { kind: 'assistant_text_delta', text: JSON.stringify({ candidates: [{ content: source.text, type: 'preference',
        confidence: .99, importance: .9, tags: [], sourceIds: [source.id], durability: 'durable', comparisons: [] }] }) }
      yield { kind: 'completed', stopReason: 'stop' }
    }
    try {
      await f.chat('I prefer design notes in tables.')
      expect(calls).toHaveLength(1)
      // Both changes land before the next tick. A current-flag-only check would miss them.
      f.setEnabled(false)
      f.setEnabled(true)
      expect(calls[0].abortSignal.aborted).toBe(true)
      await expect(Promise.resolve().then(() => calls[0].beforeProviderDispatch!())).rejects.toThrow()
    } finally { release() }
    await new Promise<void>(resolve => setImmediate(resolve))
    await f.capture.tick()
    const [job] = await f.store.list<{ status: string; snapshot?: unknown }>('agent_memory_job', { phase: 'capture' })
    expect(job.value.status).toBe('cancelled')
    expect(job.value.snapshot).toBeUndefined()
    expect(await f.store.list('agent_memory_job', { phase: 'candidate' })).toEqual([])
    expect(await f.memory.list(f.access)).toEqual([])
    expect(calls).toHaveLength(1)
  })

  it.each([
    ['code', 'reply-language', 'reply-length', 'concise', '以后回答详细。', 'detailed', 'Always reply in Chinese.'],
    ['chat', 'reply-length', 'reply-language', 'zh', '以后用英文回答。', 'en', 'I prefer concise answers.']
  ] as const)('keeps siblings independently editable after forgetting from %s', async (surface, gone, kept, old, change, next, replay) => {
    const f = await fixture(backend)
    await f[surface]('以后用中文回答，尽量简洁。')
    const original = (await f.routine()).find(record => record.factKey === gone)!
    await f.edit(gone, { forget: true })
    expect(await f.values()).toEqual([old])
    const [sibling] = await f.routine()
    // Pre-upgrade ledgers contain only untyped source hashes. An existing
    // sibling is still editable, but replay of the forgotten fact stays blocked.
    const legacy = await readMemoryForgetting(join(f.rooms.deps.dataDir, 'memory'))
    for (const barrier of legacy.barriers) barrier.sourceHashes = barrier.sourceHashes.filter(hash => !hash.startsWith('routine-key:'))
    expect(memoryBlockedByForgetting(legacy, sibling, sibling.id)).toBe(false)
    expect(memoryBlockedByForgetting(legacy, original)).toBe(true)
    await f.edit(kept, { disabled: true })
    expect(await f.values()).toEqual([])
    await f.edit(kept, { disabled: false })
    await f.code(change)
    expect(await f.values()).toEqual([])
    await f.chat(change)
    expect(await f.values()).toEqual([next])
    await f[surface === 'chat' ? 'code' : 'chat'](replay)
    expect(await f.values()).toEqual([next])
    expect(await f.store.list('agent_memory_job', { phase: 'edit', status: 'prepared' })).toEqual([])
  })

  it('settles an irrecoverable prepared edit on restart without blocking a new private observation', async () => {
    const f = await fixture(backend)
    await f.code('以后回答简洁。')
    const update = vi.spyOn(f.memory, 'update').mockRejectedValueOnce(new Error('interrupted')).mockRejectedValueOnce(new MemoryForgottenError())
    await expect(f.edit('reply-length', { disabled: true })).rejects.toThrow('interrupted')
    await f.chat('以后用英文回答。', { deferCapture: true })
    const restarted = new AgentMemoryCoordinator(f.rooms.deps)
    cleanup.push(() => restarted.close())
    await restarted.tick()
    await restarted.tick()
    expect(update).toHaveBeenCalledTimes(2)
    expect(await f.store.list('agent_memory_job', { phase: 'edit', status: 'prepared' })).toEqual([])
    expect(await f.store.list('agent_memory_job', { phase: 'edit', status: 'conflicted' })).toHaveLength(1)
    expect(await f.values()).toContain('en')
  })

  it('uses verified same-key edits on both surfaces, honors lock, unlock, rollback and forgetting', async () => {
    const f = await fixture(backend)
    await f.code('以后用中文回答。')
    const [original] = await f.routine()
    const content = 'Always reply in English.'
    for (const text of ['I prefer concise answers.', '项目用英文回答。', 'Always reply in English. Run another task.']) {
      await expect(f.edit('reply-language', { content: text })).rejects.toThrow('key or scope')
    }
    expect(await f.store.list('agent_memory_job', { phase: 'edit' })).toEqual([])
    const id = await f.edit('reply-language', { content })
    const [manual] = await f.routine()
    expect(manual).toMatchObject({ id: original.id, content, normalizedValue: 'en', provenance: { kind: 'user' },
      agentContext: { locked: true }, sources: [{ kind: 'user', trust: 'explicit-user', excerpt: content }] })
    expect(manual.sources[0].locator).toBe(`routine-edit:${manual.sources[0].id}`)
    expect((await f.chat('Check my language')).context).toContain(content)
    expect((await f.code('Check my language')).context).toContain(content)
    await f.code('更正：以后用中文回答。')
    expect(await f.values()).toEqual(['en'])
    await f.edit('reply-language', { locked: false })
    await f.chat('更正：以后用中文回答。')
    expect(await f.values()).toEqual(['zh'])
    expect(await f.edit('reply-language', { rollbackRevision: manual.revision })).toBe(id)
    expect((await f.code('Check my language')).context).toContain(content)
    await f.edit('reply-language', { rollbackRevision: original.revision })
    expect((await f.chat('Check my language')).context).toContain('Reply language: 中文')
    await f.edit('reply-language', { forget: true })
    await f.chat('更正：以后用英文回答。')
    await f.code('Always reply in Chinese.')
    expect(await f.values()).toEqual([])
  })

  it('gives both keys of an explicit rule priority in each model request without hiding unrelated facts', async () => {
    const f = await fixture(backend)
    await f.code('以后用中文回答，尽量简洁。项目用 npm。')
    const content = '以后用英文回答，尽量详细。'
    await f.rooms.agentMemory.create(f.agentId, { clientRequestId: 'rule', conversationId: f.roomId, type: 'preference', content })
    const chat = await f.chat('英文回答，尽量详细。')
    expect(chat.turn.prompt).toContain(content)
    const directive = await f.memory.create({ content, scope: 'user', type: 'preference', authority: 'directive' })
    const code = await f.code('Check the build')
    expect(code.turn.injectedDirectiveIds).toContain(directive.id)
    for (const result of [chat, code]) {
      expect(result.modelInput).toContain(content)
      expect(result.context).toContain('Project package manager: npm')
      expect(result.modelInput).not.toContain('Reply language: 中文')
      expect(result.modelInput).not.toContain('Reply length: 简洁')
    }
  })

  it('reads just a bounded durable turn through the production lifecycle facade and abstains on a partial page', async () => {
    const f = await fixture(backend)
    const dataDir = join(f.workspace, 'history')
    const index = new HybridThreadStore({ dataDir, nowIso: () => new Date().toISOString() })
    const sessions = new HybridSessionStore({ dataDir, index })
    cleanup.push(() => index.shutdown(), () => sessions.close())
    const { turn } = await f.code('Summarize the build')
    const event = (await f.h.sessionStore.loadEventsSince(turn.threadId, 0)).find(event => event.kind === 'turn_completed')!
    for (const item of turn.items) await sessions.appendItem(turn.threadId, item)
    const fence = new ThreadLifecycleFence()
    const threads = new LifecycleFencedThreadStore(f.h.threadStore, fence)
    const unbind = bindRoutineMemory(f.rooms, [threads])
    cleanup.push(async () => unbind())
    f.rooms.deps.sessions = new LifecycleFencedSessionStore(sessions, fence)
    const full = vi.spyOn(threads, 'get'), page = vi.spyOn(sessions, 'loadDurableItemPage')
    const observer = routineMemoryTurnObserver(threads)
    await observer.record(event)
    expect(page).toHaveBeenCalledExactlyOnceWith(turn.threadId, { turnId: turn.id, maxItems: 64, maxBytes: 65536, durableOnly: true })
    const items = turn.items.map(item => item.kind === 'user_message' ? { ...item, text: '以后回答简洁。' } : item)
    page.mockResolvedValueOnce({ items, itemBytes: 1000, hasMore: true })
    await observer.record(event)
    expect(await f.values()).toEqual([])
    page.mockImplementationOnce(async () => {
      f.setEnabled(false)
      f.setEnabled(true)
      return { items, itemBytes: 1000, hasMore: false }
    })
    await observer.record(event)
    expect(await f.values()).toEqual([])
    page.mockResolvedValueOnce({ items, itemBytes: 1000, hasMore: false })
    await observer.record(event)
    expect(await f.values()).toEqual(['concise'])
    expect(full).not.toHaveBeenCalled()
  })

  it('preserves task recall at the model boundary when eight routine facts compete for the budget', async () => {
    const f = await fixture(backend)
    await f.code('项目默认使用 pnpm。项目测试命令是 pnpm test。本仓库使用 Electron。本仓库使用 React。')
    await f.code('以后用中文回答，尽量简洁。Always cite sources in my reports. 以后回答先给结论。')
    expect(await readRoutineRecords(f.memory, { roomId: f.roomId, project: f.workspace, user: true }, 8)).toHaveLength(8)
    const content = 'Orchid release decision: approvals take place on Tuesdays.'
    const decision = await f.memory.create({ content, scope: 'workspace', workspace: f.workspace, type: 'decision' })
    const query = 'Orchid release decision approvals Tuesdays'
    expect((await f.memory.retrieve({ query, workspace: f.workspace, limit: 8 })).map(record => record.id)).toContain(decision.id)
    const result = await f.code(query)
    expect(result.turn.injectedMemoryIds).toContain(decision.id)
    expect(result.modelInput).toContain(content)
    expect(result.turn.injectedMemoryIds).toHaveLength(8)
    const routineBlock = result.requests[0].contextInstructions?.find(block => block.includes('Routine user-stated references'))
    expect(Buffer.byteLength(routineBlock!)).toBeLessThan(1_200)
  })

  it('passes a body-free project directory to the first model request and rebuilds after forgetting', async () => {
    const f = await fixture(backend)
    const visible = await f.memory.create({ scope: 'workspace', workspace: f.workspace, type: 'insight', content: 'Quartz deployment lesson.' })
    const foreign = await f.memory.create({ scope: 'workspace', workspace: f.other, type: 'decision', content: 'Foreign deployment decision.' })
    const personal = await f.memory.create({ scope: 'user', type: 'fact', content: 'Personal fixture.' })
    const initial = await f.code('Hello')
    const directory = initial.context.split('<PROJECT_MEMORY_INDEX')[1]
    expect(directory).toContain(`Lessons: ${visible.id}`)
    expect(directory).not.toContain(visible.content)
    expect(directory).not.toContain(foreign.id)
    expect(directory).not.toContain(personal.id)
    expect(JSON.stringify(initial.turn.items)).not.toContain('PROJECT_MEMORY_INDEX')
    expect(initial.turn.injectedMemoryIds ?? []).not.toContain(visible.id)
    expect((await f.codeTurn(initial.turn.threadId, 'hello again')).context).not.toContain('PROJECT_MEMORY_INDEX')
    expect((await f.code('Hello', f.workspace, 'write')).context).not.toContain('PROJECT_MEMORY_INDEX')
    await f.memory.delete(visible.id, { workspace: f.workspace })
    expect((await f.code('Hello')).context).not.toContain('PROJECT_MEMORY_INDEX')
  })

  it('reviews cited private messages across turns and requires approval for the resulting change', async () => {
    const f = await fixture(backend)
    const original = 'The media fixture fails only when the sample rate differs; normalize before comparing.'
    const first = await f.teachLesson(original, 'Normalize media before comparing.')
    const second = await f.teachLesson('In the media fixture, mismatched sample rates produced the same failure.', 'Sample rates cause a media fixture mismatch.')
    const locked = await f.teachLesson('Do not change this fixture reference.', 'Locked review fixture.', true)
    const replacement = 'For media fixtures with mismatched sample rates, normalize the rate before comparing.'
    const sourceIds = [first.sources[0].id, second.sources[0].id]
    f.setReviewOutput(() => ({ proposals: [
      { targetId: locked.id, supportingIds: [], sourceIds, mergedContent: replacement, reason: 'Invalid target.' },
      { targetId: first.id, supportingIds: [second.id], sourceIds: ['made-up'], mergedContent: replacement, reason: 'Invalid citation.' },
      { targetId: first.id, supportingIds: [second.id], sourceIds, mergedContent: replacement, reason: 'Both original messages describe the same fixture.' }
    ] }))
    const result = await runAgentMemoryTidyUp(f.rooms.deps, f.agentId, 'verify-evidence')
    expect(result).toMatchObject({ reviewedCount: 2, proposalsCreated: 1 })
    const req = f.reviewRequests()[0]
    expect(req.tools).toEqual([])
    expect(JSON.stringify(req.history)).toContain(original)
    expect(JSON.stringify(req.history)).not.toContain(locked.content)
    expect(await f.memory.getById!(first.id, f.access)).toMatchObject({ content: first.content })
    expect((await f.memory.list(f.access)).some(row => row.content === replacement)).toBe(false)
    expect(await runAgentMemoryTidyUp(f.rooms.deps, f.agentId, 'unchanged-review')).toMatchObject({ reviewedCount: 0 })
    expect(f.reviewRequests()).toHaveLength(1)
    const [id] = result.candidateIds
    const row = (await f.store.get<{ targetFingerprint: string }>('agent_memory_job', id))!
    await decideAgentMemoryCandidate(f.rooms.agentMemory, f.agentId, id, {
      clientRequestId: 'approve-review', decision: 'allow', expectedRevision: row.revision,
      expectedTargetFingerprint: row.value.targetFingerprint
    })
    const merged = (await f.memory.list(f.access)).find(memory => memory.content === replacement)!
    expect(merged.consolidation?.sourceMemoryIds).toEqual([first.id, second.id])
    expect(merged.sources.map(source => source.id).sort()).toEqual(sourceIds.sort())
    expect((await f.memory.getById!(first.id, f.access)).supersededAt).toBeDefined()
  })

  it('caps opt-in idle review and refuses approval after a supporting memory changes', async () => {
    const f = await fixture(backend)
    const target = await f.teachLesson('Use the frozen parser fixtures when checking serialization.', 'Parser fixtures may help with serialization.')
    const peer = await f.teachLesson('The frozen parser fixture keeps serialization output reproducible.', 'Frozen parser fixture improves reproducibility.')
    f.setReviewOutput(() => ({ proposals: [{ targetId: target.id, supportingIds: [peer.id],
      sourceIds: [target.sources[0].id, peer.sources[0].id], mergedContent: 'Use frozen parser fixtures for reproducible serialization checks.',
      reason: 'Independent conversations corroborate the same practice.' }] }))
    let idle = true
    const maintenance = new MemoryMaintenance(f.rooms, () => idle)
    cleanup.push(() => maintenance.close())
    const now = Date.now() + 1_000
    await maintenance.tick(now)
    expect(f.reviewRequests()).toHaveLength(0)
    const agent = await f.rooms.agents.get(f.agentId)
    await f.rooms.agents.update(f.agentId, { expectedRevision: agent.revision, clientRequestId: 'enable-idle-review',
      memory: { ...agent.memory, idleReviewEnabled: true } })
    idle = false
    await maintenance.tick(now + 6 * 60_000)
    expect(f.reviewRequests()).toHaveLength(0)
    idle = true
    await maintenance.tick(now + 12 * 60_000)
    expect(f.reviewRequests()).toHaveLength(1)
    const [pending] = await f.store.list<{ targetFingerprint: string }>('agent_memory_job', { phase: 'candidate', status: ['pending'] })
    expect(pending).toBeDefined()
    await f.memory.update(peer.id, { content: 'The frozen parser fixture requires a different version.' }, f.access)
    await expect(decideAgentMemoryCandidate(f.rooms.agentMemory, f.agentId, pending.id, {
      clientRequestId: 'stale-approval', decision: 'allow', expectedRevision: pending.revision,
      expectedTargetFingerprint: pending.value.targetFingerprint
    })).rejects.toThrow('memory review evidence changed')
    const restarted = new MemoryMaintenance(f.rooms, () => idle)
    cleanup.push(() => restarted.close())
    await restarted.tick(now + 18 * 60_000)
    expect(f.reviewRequests()).toHaveLength(1)
    expect((await f.memory.getById!(target.id, f.access)).supersededAt).toBeUndefined()

    f.setReviewOutput(() => {
      restarted.interruptIdleReview()
      return { proposals: [{ targetId: peer.id, supportingIds: [], sourceIds: [peer.sources[0].id],
        mergedContent: 'Recheck serialization using the pinned fixture.', reason: 'Original message.' }] }
    })
    await restarted.tick(now + 25 * 60 * 60_000)
    expect(f.reviewRequests()).toHaveLength(2)
    expect(f.reviewRequests()[1].abortSignal?.aborted).toBe(true)
    expect((await f.store.list('agent_memory_job', { phase: 'candidate', status: ['pending'] })).map(row => row.id)).toEqual([pending.id])
  })

  it('keeps the project exact; excludes Work, protected sources and revoked scopes; forget blocks a new wording', async () => {
    const f = await fixture(backend)
    await f.chat('以后用中文回答。项目默认使用 pnpm。')
    expect((await f.code('Check project setup', f.other)).context).not.toContain('Project package manager')
    expect((await f.code('Check project setup', f.other)).context).toContain('Reply language')
    expect((await f.code('Check project setup', f.workspace, 'write')).context).not.toContain('Reply language')
    await f.grant(f.other)
    expect((await f.chat('Check project setup')).context).not.toContain('Project package manager')
    expect((await f.code('Check project setup')).context).not.toContain('Project package manager')
    await f.grant(f.workspace, f.other)
    f.setEnabled(false)
    expect((await f.code('Check project setup')).context).not.toContain('Reply language')
    expect((await f.chat('Check project setup')).context).not.toContain('Reply language')
    f.setEnabled(true)
    const [language] = (await f.memory.list(f.access)).filter(record => record.factKey === 'reply-language')
    await f.memory.delete(language.id, f.access)
    await f.code('Always reply in Chinese.')
    expect((await f.chat('Check project setup')).context).not.toContain('Reply language')
    let sensitive: string | undefined
    bindGmailThreadDataProtection(f.h.threadStore, {
      captureModelSharingFence: () => () => undefined, markGoogleData: async () => {},
      hasGoogleData: async id => id === `thread:${sensitive}`,
      status: async () => ({ configured: true, connected: true, reconnectRequired: false, scopes: [], allowModelSharing: true })
    })
    const gmail = await f.code('Always reply in English.', f.workspace, 'code', id => { sensitive = id })
    expect(gmail.context).not.toContain('Project package manager')
    expect((await f.memory.list(f.access)).map(record => record.factKey)).toEqual(['package-manager'])
  })

  it('does not inject an automatic claim alongside a matching existing manual memory', async () => {
    const f = await fixture(backend)
    await f.code('以后用中文回答。')
    await f.rooms.agentMemory.create(f.agentId, { clientRequestId: 'existing-rule', conversationId: f.roomId,
      type: 'preference', content: 'Always reply in English.' })
    const reply = await f.chat('Should I reply in English or Chinese?')
    expect(reply.turn.prompt).toContain('Always reply in English.')
    expect(reply.context).not.toContain('Reply language: 中文')
    await f.memory.create({ content: 'Always reply in English.', scope: 'user', type: 'preference', authority: 'directive' })
    const code = await f.code('Should I reply in English or Chinese?')
    expect(code.turn.injectedDirectiveIds).toHaveLength(1)
    expect(code.context).not.toContain('Reply language: 中文')
  })

  it('abstains on disagreement, uses explicit correction, and ignores duplicate or out-of-order evidence', async () => {
    const f = await fixture(backend)
    const scope = { roomId: f.roomId, project: f.workspace, user: true }
    const observe = (day: number, body: string, id = `turn-${day}`) => observeRoutineMemory(f.memory, scope, {
      body, observedAt: `2025-12-${String(day).padStart(2, '0')}T00:00:00.000Z`,
      source: { locator: `code:fixture/turn:${id}`, threadId: 'fixture', turnId: id, itemId: id }
    }, async () => true)
    await observe(1, '项目默认使用 npm')
    await observe(2, '项目默认使用 pnpm')
    expect(await readRoutineRecords(f.memory, scope, 8)).toEqual([])
    expect((await f.memory.list(f.access))[0].normalizedValue).toBe('npm')
    await observe(3, '项目默认使用 npm')
    await observe(3, '项目默认使用 npm')
    expect(await readRoutineRecords(f.memory, scope, 8)).toEqual([])
    await observe(4, '项目默认使用 npm')
    expect((await readRoutineRecords(f.memory, scope, 8))[0].normalizedValue).toBe('npm')
    await observe(5, '更正：项目一直用的是 pnpm')
    await observe(3, '更正：项目默认使用 yarn', 'late-old-observation')
    const [record] = await readRoutineRecords(f.memory, scope, 8)
    expect(record.normalizedValue).toBe('pnpm')
    expect(record.validFrom).toBeUndefined()
    expect(record.history.some(entry => entry.snapshot.normalizedValue === 'npm')).toBe(true)
    await observe(6, 'The project uses yarn.', 'shared-turn')
    await observe(7, '项目默认使用 yarn', 'shared-turn')
    expect(await readRoutineRecords(f.memory, scope, 8)).toEqual([])
    await observe(8, '项目默认使用 yarn')
    expect((await readRoutineRecords(f.memory, scope, 8))[0]).toMatchObject({
      id: record.id, normalizedValue: 'yarn', validFrom: '2025-12-08T00:00:00.000Z'
    })
    // Correcting the value of the switch keeps its date. Denying the
    // switch altogether must clear that date without changing the history.
    await observe(9, '更正：项目改用 bun')
    expect((await f.routine())[0]).toMatchObject({ normalizedValue: 'bun', validFrom: '2025-12-08T00:00:00.000Z' })
    await observe(10, '我之前说错了，这个项目一直用的是 pnpm')
    const [corrected] = await f.routine()
    expect(corrected).toMatchObject({ normalizedValue: 'pnpm', observedAt: '2025-12-10T00:00:00.000Z' })
    expect(corrected.validFrom).toBeUndefined()
    expect(corrected.history.at(-1)?.snapshot).toMatchObject({ normalizedValue: 'bun', validFrom: '2025-12-08T00:00:00.000Z' })
    expect(await f.memory.list({ agent: { agentId: f.agentId, conversationId: f.roomId }, project: f.workspace })).toEqual([])
    expect(await f.memory.list({ all: true })).toEqual([])
  })
})
