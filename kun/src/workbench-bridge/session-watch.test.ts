import { mkdir, symlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { fileStateMeta } from '../adapters/tool/file-write-evidence.js'
import { InMemoryEventBus } from '../adapters/in-memory-event-bus.js'
import { InMemoryUserInputGate } from '../adapters/in-memory-user-input-gate.js'
import { designOpenDocumentId, designOpenRequestId, designOpenScreenId } from '../adapters/tool/design-open-tool.js'
import { CHAT_ENTRY_ID } from '../agents/agent-chat-entry.js'
import { KUN_DEFAULT_AGENT_ID as agentId } from '../contracts/agent-identities.js'
import type { WatchTarget } from '../contracts/session-watch.js'
import { CreateThreadRequest } from '../contracts/threads.js'
import { resolveThreadExecutionConfig } from '../domain/thread-execution-config.js'
import { createTurnRecord } from '../domain/turn.js'
import { resolveUserInput } from '../server/routes/user-inputs.js'
import { SessionWatch } from './session-watch.js'
import { workbenchFixture } from './workbench-test-support.js'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => { vi.useRealTimers(); for (const fn of cleanup.splice(0)) await fn() })
async function setup(fullAccess = false) {
  const f = await workbenchFixture()
  cleanup.push(f.cleanup)
  const { store, room, deps, stub, directory } = f
  const roomId = room.id
  const grant = { sandboxMode: 'danger-full-access', approvalPolicy: 'auto', approvalReviewer: 'user' } as const
  const member = { ...room.members[0], participantAgentId: agentId }
  const agent = await store.get<object>('agent_identity', 'agent-1')
  await store.commit({ requestId: 'kun', checks: [
    { kind: 'room', id: roomId, expectedRevision: (await store.get('room', roomId))!.revision },
    { kind: 'agent_identity', id: agentId, expectedRevision: null }, { kind: 'agent_bootstrap', id: CHAT_ENTRY_ID, expectedRevision: null }],
    puts: [{ kind: 'room', id: roomId, value: { ...room, ...(fullAccess ? { privateExecutionPolicy: grant } : {}), members: [member], defaultMemberId: member.id } },
      { kind: 'agent_identity', id: agentId, value: { ...agent!.value, id: agentId } },
      { kind: 'agent_bootstrap', id: CHAT_ENTRY_ID, value: { agentId, roomId } }] })
  const watch = new SessionWatch(f.bridge, () => true)
  const gate = new InMemoryUserInputGate(), record = vi.fn(), items: unknown[] = []
  Object.assign(deps, { inputs: gate, watchEvents: { record }, watchAutopilot: async () => false, watchWorkerBusy: async () => false })
  deps.watchReasoner = vi.fn(async () => ({ verdict: 'pass' as const, reason: '已核对结构' }))
  stub.services.sessions.loadItems = async () => items
  const add = (threadId: string) => {
    f.addCodeThread(threadId, directory, { mode: 'agent', sandboxMode: 'workspace-write', approvalPolicy: 'on-request', ...(fullAccess ? grant : {}) })
    const thread = stub.threads.get(threadId)!
    const turn = createTurnRecord({ threadId, id: threadId + '-turn', prompt: '列表排序按最近活跃优先', status: 'running' })
    thread.turns.push(turn)
    return turn
  }
  const turn = add('source')
  const start = (target: WatchTarget = 'review', others: string[] = [], autoRevise = false) => watch.command(roomId, {
    action: 'start', until: new Date(Date.now() + 60000).toISOString(), clientRequestId: 'start', autoRevise, autoAnswer: true,
    selections: ['source', ...others].map(threadId => ({ threadId, turnId: threadId + '-turn', target })) })
  const poll = async (service = watch) => { await service.tick(); await service.close(); return (await service.dashboard(roomId)).entries }
  const question = { nativeQuestion: true as const, threadId: 'source', turnId: turn.id, itemId: 'item', id: 'ask', prompt: '列表排序',
    questions: [{ header: '排序', question: '列表排序方式', id: 'q', options: ['最近活跃优先', '创建时间'].map(label => ({ label, description: label })) }] }
  const board = async (name: string, html = '<html>首页</html>') => {
    turn.status = 'completed'
    const title = '设计', documentId = designOpenDocumentId('source', title), artifactId = designOpenScreenId(documentId, name)
    const relativePath = `.kun-design/${documentId}/${artifactId}/v1.html`, path = join(directory, relativePath)
    await mkdir(dirname(path), { recursive: true }); await writeFile(path, html)
    const requestId = designOpenRequestId({ threadId: 'source', turnId: turn.id, activeToolCallId: artifactId }, documentId)
    items.push({ kind: 'tool_result', role: 'tool', status: 'completed', callId: artifactId, threadId: 'source', turnId: turn.id,
      toolName: 'design_open', output: { ok: true, status: 'ready',
      designRequest: { requestId, version: 2, status: 'ready', documentId, title, screens: [{ artifactId, name, relativePath, width: 800, height: 600 }] } } })
    return path
  }
  return { ...f, watch, roomId, gate, record, items, turn, add, start, poll, question, board }
}

it('isolates blockers, never approves permissions, honors pause, deadline, and host recovery', async () => {
  const f = await setup()
  f.add('done').status = 'completed'; f.add('pending')
  f.stub.services.approvals.pending = (id?: string) => id === 'source' ? [{ summary: 'permission', toolName: 'write' }] : []
  await f.start('notify', ['done', 'pending'])
  const rows = await f.poll()
  expect(rows.find(r => r.threadId === 'source')?.permissionPending).toBe(true)
  expect(Object.fromEntries(rows.map(r => [r.threadId, r.status]))).toEqual({ source: 'waiting', done: 'completed', pending: 'running' })
  const entry = rows.find(r => r.threadId === 'pending')!
  const pause = { action: 'decide', id: entry.id, revision: entry.revision, decision: 'pause' }
  await f.watch.command(f.roomId, pause)
  await expect(f.watch.command(f.roomId, pause)).rejects.toThrow()
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(Date.now() + 70000)
  const recovered = await f.poll(new SessionWatch(f.bridge, () => true))
  expect(recovered.filter(r => r.status === 'expired')).toHaveLength(2)
  expect(f.deps.watchReasoner).not.toHaveBeenCalled()
})

it('answers an explicit preference exactly once and records the source', async () => {
  const f = await setup()
  f.deps.watchReasoner = vi.fn(async () => ({ verdict: 'suggest' as const, option: 0, reason: '原文', evidence: '按最近活跃优先' }))
  const pending = f.gate.request(f.question)
  await f.start(); await Promise.all([f.watch.tick(), f.watch.tick()]); const [entry] = await f.poll()
  expect(entry.log[0]?.kind).toBe('reply')
  expect(await pending).toMatchObject({ status: 'submitted' })
  expect(f.record).toHaveBeenCalledTimes(1)
  expect(f.record).toHaveBeenCalledWith(expect.objectContaining({ answeredBy: 'kun_watch' }))
})

it('never overwrites a human reply made during inference', async () => {
  const f = await setup()
  const pending = f.gate.request(f.question)
  f.deps.watchReasoner = async () => {
    await resolveUserInput({ inputId: 'ask', gate: f.gate, events: f.deps.watchEvents!, request: new Request('https://localhost', {
      method: 'POST', body: JSON.stringify({ answers: [{ id: 'q', label: '创建时间', value: '创建时间' }] }) }) })
    return { verdict: 'suggest', option: 0, reason: '原文', evidence: '按最近活跃优先' }
  }
  await f.start(); await f.poll()
  expect(await pending).toMatchObject({ answers: [{ value: '创建时间' }] })
  expect(f.record).toHaveBeenCalledTimes(1)
})

it('binds every board, rejects stale approval and only admits one build for the reviewed digest', async () => {
  const f = await setup()
  const path = await f.board('首页'); await f.board('错误页'); await f.start()
  const approve = (e: Awaited<ReturnType<typeof f.poll>>[number]) => f.watch.command(f.roomId, { action: 'decide', decision: 'approve',
    id: e.id, revision: e.revision, digest: e.design!.digest })
  const [first] = await f.poll()
  expect(first.design?.screens).toHaveLength(2)
  await writeFile(path, '<html>已修改</html>')
  await expect(approve(first)).rejects.toThrow()
  const [second] = await f.poll()
  expect(second.design?.version).toBe(2)
  expect(second.design?.changes).toEqual({ from: 1, modified: ['首页'], added: [], removed: [] })
  const launch = vi.fn(async (_input, options) => {
    await options.sessionWatch.check(f.stub.threads.get('source'))
    return { turnId: 'build' }
  })
  Object.assign(f.deps.turns, { startTurn: launch })
  await approve(second); await expect(approve(second)).rejects.toThrow()
  expect(launch).toHaveBeenCalledTimes(1)
  expect(launch.mock.calls[0][1].sessionWatch.origin.phase).toBe('build')
})

it('does not approve external assets, follow substituted paths, or turn a delivery into code', async () => {
  const f = await setup()
  const path = await f.board('首页', '<img src="./file.png">')
  await f.start('design'); const [entry] = await f.poll()
  expect(entry.status).toBe('completed'); expect(entry.summary).toContain('未目视')
  await expect(f.watch.command(f.roomId, { action: 'decide', decision: 'approve', id: entry.id,
    revision: entry.revision, digest: entry.design!.digest })).rejects.toThrow()
  const { readWatchDesign } = await import('./watch-design.js')
  const read = () => readWatchDesign(f.stub.threads.get('source')!, f.items as never[])
  expect((await read())?.approvalBlocked).toBeTruthy()
  const { rename } = await import('node:fs/promises')
  await rename(path, path + '.old'); await symlink(path + '.old', path)
  await expect(read()).rejects.toThrow()
})

it('limits automatic design revisions and never retries a submitted request after a lost receipt', async () => {
  const f = await setup()
  await f.board('首页')
  f.deps.watchReasoner = vi.fn(async () => ({ verdict: 'revise' as const, reason: '首页遗漏失败状态' }))
  const launch = vi.fn(async (input, options) => {
    const thread = f.stub.threads.get('source')!
    await options.sessionWatch.check(thread)
    thread.turns.push({ ...f.turn, id: 'revised', clientRequestId: input.request.clientRequestId, status: 'running', sessionWatch: options.sessionWatch.origin })
    throw new Error('lost response')
  })
  Object.assign(f.deps.turns, { startTurn: launch })
  await f.start('design', [], true); await f.poll()
  const service = new SessionWatch(f.bridge, () => true)
  const [entry] = await f.poll(service)
  expect(entry).toMatchObject({ target: 'design', status: 'running', turnId: 'revised', revisions: 1 })
  await f.poll(service)
  expect(launch).toHaveBeenCalledTimes(1)
  expect(launch.mock.calls[0][1].sessionWatch.origin.phase).toBe('design')
})

it('requires observed successful local checks and will not interpret a report as evidence', async () => {
  const f = await setup()
  f.turn.status = 'completed'
  f.items.push({ kind: 'tool_result', threadId: 'source', status: 'completed', turnId: f.turn.id, toolName: 'verify_changes', output: { status: 'passed', checks: [] } })
  await f.start('verify')
  expect((await f.poll())[0].status).toBe('waiting')
  expect(f.deps.watchReasoner).toHaveBeenCalledTimes(1)
  await f.poll(); expect(f.deps.watchReasoner).toHaveBeenCalledTimes(1)
})

it('keeps managed or restricted sessions notification-only and validates the whole batch', async () => {
  const f = await setup()
  f.add('managed')
  f.deps.watchAutopilot = async id => id === 'managed'
  const dashboard = await f.watch.dashboard(f.roomId, true)
  expect(dashboard.candidates.find(c => c.threadId === 'managed')).toMatchObject({ observeOnly: true, observeReason: 'autopilot' })
  await expect(f.start('review', ['managed'])).rejects.toThrow()
  expect(await f.poll()).toEqual([])
  await expect(f.watch.dashboard('other')).rejects.toThrow()
})

it('fails closed if collaboration ownership is unavailable or changes after selection', async () => {
  const f = await setup()
  const source = f.stub.threads.get('source')!
  source.collaboration = { enabled: true, everEnabled: true }
  const candidate = async () => (await f.watch.dashboard(f.roomId, true)).candidates.find(c => c.threadId === source.id)
  f.deps.watchWorkerBusy = undefined
  expect(await candidate()).toMatchObject({ observeOnly: true, observeReason: 'unavailable' })
  f.deps.watchWorkerBusy = async () => { throw new Error('read failed') }
  expect(await candidate()).toMatchObject({ observeOnly: true, observeReason: 'unavailable' })
  f.deps.watchWorkerBusy = async () => false
  expect((await candidate())?.observeOnly).toBe(false)
  source.collaboration.enabled = false
  f.deps.watchWorkerBusy = async () => true
  expect(await candidate()).toMatchObject({ observeOnly: true, observeReason: 'workers' })
  await expect(f.start('auto')).rejects.toThrow()
  await expect(f.start('inspect')).rejects.toThrow()
  expect(await f.poll()).toEqual([])
  f.deps.watchWorkerBusy = async () => false
  await f.start('auto')
  f.turn.status = 'completed'
  f.deps.watchWorkerBusy = async () => true
  expect((await f.poll())[0].status).toBe('stopped')
  expect(f.deps.watchReasoner).not.toHaveBeenCalled()
})

it('submits a manual selection through the same gate and rejects a stale second choice', async () => {
  const f = await setup()
  const pending = f.gate.request(f.question)
  await f.start()
  const [e] = await f.poll()
  expect(e.status).toBe('waiting')
  const choose = { action: 'decide', decision: 'answer', inputId: e.input!.id, id: e.id, revision: e.revision, option: 1 }
  await f.watch.command(f.roomId, choose)
  await expect(f.watch.command(f.roomId, { ...choose, option: 0 })).rejects.toThrow()
  expect(await pending).toMatchObject({ status: 'submitted', answers: [{ label: '创建时间' }] })
  expect(f.record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ answeredBy: 'watch_user' }))
})

it('stops at the second revision and keeps the final version available for delivery', async () => {
  const f = await setup()
  const path = await f.board('首页')
  const original = f.items[0] as { callId: string; output: { designRequest: { documentId: string; requestId: string } } }
  f.deps.watchReasoner = async () => ({ verdict: 'revise', reason: '补充空状态' })
  const launch = vi.fn(async (input, options) => {
    const thread = f.stub.threads.get('source')!
    await options.sessionWatch.check(thread)
    const id = `version-${thread.turns.length + 1}`
    await writeFile(path, `<html>${id}</html>`)
    thread.turns.push({ ...f.turn, id, sessionWatch: options.sessionWatch.origin, clientRequestId: input.request.clientRequestId })
    const next = structuredClone(original)
    next.output.designRequest.requestId = designOpenRequestId({ threadId: 'source', turnId: id, activeToolCallId: original.callId }, next.output.designRequest.documentId)
    f.items.push({ ...next, turnId: id })
    return { turnId: id }
  })
  Object.assign(f.deps.turns, { startTurn: launch })
  await f.start('review', [], true)
  await f.poll(); await f.poll()
  const [e] = await f.poll()
  expect(e).toMatchObject({ status: 'review', revisions: 2, design: { version: 3 } })
  const choice = { action: 'decide', id: e.id, revision: e.revision, digest: e.design!.digest }
  await expect(f.watch.command(f.roomId, { ...choice, decision: 'revise', feedback: '改稿' })).rejects.toThrow()
  await f.watch.command(f.roomId, { ...choice, decision: 'deliver' })
  expect((await f.poll())[0].status).toBe('completed')
  expect(launch).toHaveBeenCalledTimes(2)
})

it('only accepts local verification evidence from a completed check of the watched turn', async () => {
  const f = await setup()
  f.turn.status = 'completed'
  f.items.push({ kind: 'tool_result', turnId: f.turn.id, threadId: 'source', status: 'completed', toolName: 'verify_changes',
    output: { status: 'passed', checks: [{ exitCode: 0 }] } })
  await f.start('verify')
  expect((await f.poll())[0].status).toBe('completed')
})

it('invalidates v1 approval when the desktop selects v2 without changing v1', async () => {
  const f = await setup()
  const path = await f.board('首页')
  await f.start()
  const [first] = await f.poll()
  const id = designOpenScreenId(first.design!.documentId, '首页')
  const relativePath = first.design!.screens[0].relativePath.replace('v1.html', 'v2.html')
  await writeFile(join(f.directory, relativePath), '<html>新版</html>')
  await writeFile(join(dirname(path), 'meta.json'), JSON.stringify({ id, kind: 'html', relativePath, versions: [{ relativePath }] }))
  await expect(f.watch.command(f.roomId, { action: 'decide', id: first.id, revision: first.revision,
    decision: 'approve', digest: first.design!.digest })).rejects.toThrow()
  const [second] = await f.poll()
  expect(second.design).toMatchObject({ version: 2, screens: [{ relativePath }] })
  expect(second.design?.digest).not.toBe(first.design?.digest)
  expect(f.stub.threads.get('source')!.turns).toHaveLength(1)
})

async function delivery(fullAccess = false, autoComplete = true) {
  const f = await setup(fullAccess)
  const thread = f.stub.threads.get('source')!
  f.turn.status = 'completed'
  f.turn.prompt = '实现一键导入。侧栏立即显示图标，不用重启。'
  const record = (turnId: string, toolName: string) => ({ kind: 'tool_result', role: 'tool', status: 'completed',
    threadId: thread.id, turnId, toolName })
  const edit = async (turnId: string, name: string, text: string) => {
    const path = join(f.directory, name)
    await writeFile(path, text)
    f.items.push({ ...record(turnId, 'edit'), toolKind: 'file_change', meta: fileStateMeta(path, text) })
  }
  const verify = (turnId: string, passed: boolean, changed_files = ['import.ts', 'import.test.ts', 'vite.config.ts'],
    output = `import: OK; sidebar immediately: ${passed ? 'OK' : 'FAILED'}`) => {
    f.items.push({ ...record(turnId, 'verify_changes'), isError: !passed,
      output: { status: passed ? 'passed' : 'failed', changed_files, checks: [{ label: 'focused tests',
        exitCode: passed ? 0 : 1, output }] } })
  }
  await edit(f.turn.id, 'import.ts', 'registerPackage(); refreshOnRestart()')
  await edit(f.turn.id, 'import.test.ts', 'test("import and show", importAndShow)')
  await edit(f.turn.id, 'vite.config.ts', 'export default {}')
  const launch = vi.fn(async (input, options) => {
    await options.sessionWatch.check(thread)
    const origin = options.sessionWatch.origin
    const id = 'follow-' + thread.turns.length
    thread.turns.push({ ...f.turn, id, prompt: input.request.prompt, sessionWatch: origin, approvalPolicy: 'on-request',
      sandboxMode: 'workspace-write', clientRequestId: input.request.clientRequestId })
    if (autoComplete && origin.phase === 'repair') await edit(id, 'import.ts', 'registerPackage(); refreshNow()')
    if (autoComplete && origin.phase === 'verify') verify(id, true)
    return { turnId: id }
  })
  Object.assign(f.deps.turns, { startTurn: launch })
  f.deps.watchReasoner = async ({ material }) => {
    if (material.includes('sidebar immediately: OK')) return { verdict: 'pass', reason: '复测两项通过', findings: [
      { index: 0, status: 'passed', source: 'S4', quote: 'import: OK', detail: '已注册' },
      { index: 1, status: 'passed', source: 'S4', quote: 'sidebar immediately: OK', detail: '当前窗口已刷新' }] }
    if (!material.includes('sidebar immediately: FAILED')) return { verdict: 'unknown', reason: '新版本还没有复测结果' }
    return { verdict: 'revise', reason: '需刷新侧栏', findings: [
      { index: 0, status: 'passed', source: 'S4', quote: 'import: OK', detail: '已注册' },
      { index: 1, status: 'missing', source: 'S4', quote: 'sidebar immediately: FAILED', detail: '图标必须重启才显示' }] }
  }
  return { ...f, thread, launch, edit, verify }
}

it('keeps old reminders passive until an explicit upgrade, then repairs and rechecks the same request', async () => {
  const f = await delivery(true)
  f.thread.collaboration = { enabled: true }
  f.turn.status = 'running'
  f.deps.watchWorkerBusy = async () => true
  await f.start('notify')
  const [e] = await f.poll()
  expect(e).toMatchObject({ target: 'notify', observeOnly: true, canEnableReview: false })
  const adjust = { action: 'adjust', id: e.id, revision: e.revision, until: e.until, target: 'auto' }
  await expect(f.watch.command(f.roomId, adjust)).rejects.toThrow()
  f.deps.watchWorkerBusy = async () => false
  expect((await f.poll())[0]).toMatchObject({ target: 'notify', canEnableReview: true, revision: e.revision })
  expect(f.launch).not.toHaveBeenCalled()
  f.turn.prompt = '实现其他功能'
  await expect(f.watch.command(f.roomId, adjust)).rejects.toThrow()
  f.turn.prompt = e.requirement
  await f.watch.command(f.roomId, adjust)
  await expect(f.watch.command(f.roomId, adjust)).rejects.toThrow()
  expect((await f.poll())[0]).toMatchObject({ target: 'auto', autoAnswer: true, autoRevise: true, until: e.until,
    brief: { mode: 'implement' }, criteria: [{ status: 'pending' }, { status: 'pending' }] })
  f.turn.status = 'completed'
  f.verify(f.turn.id, false)
  expect((await f.poll())[0].stage).toBe('repairing')
  expect((await f.poll())[0].stage).toBe('rechecking')
  expect((await f.poll())[0]).toMatchObject({ id: e.id, status: 'completed', stage: 'accepted', rounds: 2 })
})

it('respects a personal design review request when enabling review on a notification', async () => {
  const f = await setup(true)
  f.turn.prompt = '先设计再实现首页'
  await f.start('notify')
  const [e] = await f.poll()
  await f.watch.command(f.roomId, { action: 'adjust', id: e.id, revision: e.revision, until: e.until, target: 'auto', requireReview: true })
  expect((await f.poll())[0]).toMatchObject({ requireReview: true, brief: { mode: 'review' } })
})

it('sends the missing requirement to the source, restricts edits and requires a fresh focused check', async () => {
  const f = await delivery(true)
  f.verify(f.turn.id, false)
  await f.start('auto')
  const [repair] = await f.poll()
  expect(repair).toMatchObject({ status: 'running', stage: 'repairing', rounds: 1,
    criteria: [{ status: 'passed' }, { status: 'missing' }] })
  expect(f.launch.mock.calls[0][0].request.prompt).toContain('图标必须重启才显示')
  expect(f.thread.turns.at(-1)?.sessionWatch).toMatchObject({ phase: 'repair', parent: f.turn.id, writePaths: ['import.ts'] })
  const [recheck] = await f.poll()
  expect(recheck).toMatchObject({ status: 'running', stage: 'rechecking', rounds: 2 })
  expect(f.thread.turns.at(-1)?.sessionWatch).toMatchObject({ phase: 'verify', parent: repair.turnId,
    verificationPaths: ['import.ts', 'import.test.ts', 'vite.config.ts'] })
  const [done] = await f.poll()
  expect(done).toMatchObject({ status: 'completed', stage: 'accepted', criteria: [{ status: 'passed' }, { status: 'passed' }] })
  expect(done.criteria?.[1].evidence).toContain('sidebar immediately: OK')
  expect(done).not.toHaveProperty('verifyGranted')
  expect(f.launch).toHaveBeenCalledTimes(2)
})

it('continues through five distinct repairs with fewer failures after each fresh check', async () => {
  const f = await delivery(true, false)
  const cases = ['实现一键导入', '显示进度', '显示错误', '显示重试入口', '显示成功提示']
  f.turn.prompt = cases.join('。')
  const report = (turn: string, count: number) => f.verify(turn, count === cases.length, undefined,
    cases.map((name, i) => `${name}: ${i < count ? 'OK' : 'FAILED'}`).join('; '))
  report(f.turn.id, 0)
  f.deps.watchReasoner = async ({ material }) => {
    const findings = cases.map((name, index) => {
      const ok = material.includes(`${name}: OK`)
      return { index, status: ok ? 'passed' as const : 'missing' as const, source: 'S4',
        quote: `${name}: ${ok ? 'OK' : 'FAILED'}`, detail: name }
    })
    return { verdict: findings.every(f => f.status === 'passed') ? 'pass' : 'revise', reason: '核对最新验证结果', findings }
  }
  await f.start('auto')
  for (let i = 0; i < cases.length; i++) {
    const [fix] = await f.poll()
    expect(fix.criteria?.filter(c => c.status === 'passed')).toHaveLength(i)
    expect(fix).toMatchObject({ status: 'running', stage: 'repairing' })
    await f.edit(fix.turnId, 'import.ts', `registerPackage(); ${cases.slice(0, i + 1).join('(); ')}()`)
    const [check] = await f.poll()
    expect(f.thread.turns.at(-1)?.sessionWatch).toMatchObject({ phase: 'verify', parent: fix.turnId })
    report(check.turnId, i + 1)
  }
  expect((await f.poll())[0]).toMatchObject({ status: 'completed', stage: 'accepted', rounds: 10 })
  expect(f.launch).toHaveBeenCalledTimes(10)
})

it('switches to read-only diagnosis then stops instead of repeating an ineffective repair', async () => {
  const f = await delivery(true, false)
  f.verify(f.turn.id, false)
  await f.start('auto')
  await f.poll(); await f.poll()
  const diagnosis = f.thread.turns.at(-1)!
  expect(diagnosis.sessionWatch?.phase).toBe('investigate')
  f.items.push({ kind: 'assistant_text', role: 'assistant', threadId: f.thread.id, turnId: diagnosis.id,
    status: 'completed', text: '需要检查侧栏刷新事件' })
  await f.poll(new SessionWatch(f.bridge, () => true))
  expect(f.launch.mock.calls[2][0].request.prompt).toContain('需要检查侧栏刷新事件')
  const [blocked] = await f.poll()
  expect(blocked).toMatchObject({ status: 'waiting', stage: 'unverified' })
  expect(blocked.summary).toContain('没有新的可验证进展')
  await f.poll(new SessionWatch(f.bridge, () => true))
  expect(f.launch.mock.calls.map(([, o]) => o.sessionWatch.origin.phase)).toEqual(['repair', 'investigate', 'repair'])
})

it('never accepts self-reports, stale or unrelated checks, or fabricated evidence', async () => {
  const f = await delivery()
  f.items.push({ threadId: 'source', turnId: f.turn.id, kind: 'assistant_message', text: '全部功能已实现并验证通过' })
  f.verify(f.turn.id, true)
  await f.edit(f.turn.id, 'import.ts', 'registerPackage(); otherChange()')
  f.verify(f.turn.id, true, ['unrelated.ts'])
  f.deps.watchReasoner = async () => ({ verdict: 'pass', reason: '已经完成', findings: [
    { index: 0, status: 'passed', source: 'S1', quote: 'registerPackage()', detail: '实现' },
    { index: 1, status: 'passed', source: 'S4', quote: 'sidebar immediately: OK', detail: '声称通过' }] })
  await f.start('auto')
  const [waiting] = await f.poll()
  expect(waiting).toMatchObject({ status: 'waiting', stage: 'unverified', criteria: [{ status: 'unknown' }, { status: 'unknown' }] })
  await f.poll()
  expect(f.launch).not.toHaveBeenCalled()
  await writeFile(join(f.directory, 'import.ts'), 'modified by someone else')
  await f.watch.command(f.roomId, { action: 'decide', decision: 'retry', id: waiting.id, revision: waiting.revision })
  expect((await f.poll())[0].summary).toContain('交付物已变化')
})

it('hydrates a pinned user message and honors inspect-only and narrowing without allowing added tasks', async () => {
  const f = await delivery(true)
  const prompt = f.turn.prompt
  f.turn.prompt = ''
  f.items.unshift({ threadId: 'source', turnId: f.turn.id, role: 'user', kind: 'user_message', text: prompt })
  f.verify(f.turn.id, false)
  await f.start('inspect')
  const [entry] = await f.poll()
  expect(entry).toMatchObject({ requirement: prompt, status: 'waiting', criteria: [{ status: 'passed' }, { status: 'missing' }] })
  expect(f.launch).not.toHaveBeenCalled()
  const cmd = { action: 'adjust', target: 'inspect', id: entry.id, revision: entry.revision, until: entry.until }
  await expect(f.watch.command(f.roomId, { ...cmd, criteria: ['推送到生产环境'] })).rejects.toThrow()
  await f.watch.command(f.roomId, { ...cmd, criteria: ['实现一键导入'] })
  expect((await f.poll())[0].criteria).toHaveLength(1)
  expect(f.launch).not.toHaveBeenCalled()
})

const ordinary = { verdict: 'suggest', level: 'L2', reversible: true, inScope: true, reason: '沿用现有交互，改动可撤回' } as const

it('owns the whole delivery after one click: plan, choice, question, interruption, restart, repair, retest and one DM', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const f = await delivery(true)
  // Use the same defaults as a fresh desktop Code task, not just a legacy thread.
  const { snapshot } = resolveThreadExecutionConfig({ nowIso: new Date().toISOString(),
    request: CreateThreadRequest.parse({ workspace: f.directory, model: 'test', agentSurface: 'code' }) })
  f.thread.executionConfig = snapshot
  f.thread.collaboration = { enabled: snapshot.collaborationEnabled, everEnabled: snapshot.collaborationEnabled }
  f.turn.collaborationEnabled = snapshot.collaborationEnabled
  expect((await f.watch.dashboard(f.roomId, true)).candidates.find(c => c.threadId === f.thread.id)?.observeOnly).toBe(false)
  const changes = f.items.splice(0) as Record<string, unknown>[]
  const accept = f.deps.watchReasoner!
  f.deps.watchReasoner = async input => {
    if (input.kind === 'answer') return { ...ordinary, option: 1 }
    if (input.kind !== 'decide') return accept(input)
    if (input.material.includes('哪种布局')) return { ...ordinary, action: 'choose', reply: '用右侧抽屉，窄屏覆盖。' }
    return { ...ordinary, action: 'continue', reply: '按方案继续实现一键导入。' }
  }
  const assistant = (text: string) => f.items.push({ threadId: f.thread.id, turnId: f.thread.turns.at(-1)!.id,
    kind: 'assistant_text', role: 'assistant', status: 'completed', text })
  assistant('方案设计已经完成，如果你觉得可以，我就开始实现。')
  const reports = () => f.store.list<{ body: string }>('message', { roomId: f.roomId })
  const before = (await reports()).length
  await f.start('auto') // The only user action in the entire run.
  expect((await f.poll())[0]).toMatchObject({ status: 'running', rounds: 1, brief: { mode: 'implement' } })
  expect(f.launch.mock.calls[0][0].request.prompt).toContain('按方案继续实现一键导入')
  assistant('详情用弹窗、独立页面还是抽屉，哪种布局合适？')
  const [chosen] = await f.poll()
  expect(chosen.log.filter(l => l.kind === 'reply')).toHaveLength(2)
  expect(f.launch.mock.calls[1][0].request.prompt).toContain('用右侧抽屉')
  const current = f.thread.turns.at(-1)!
  current.status = 'running'
  const pending = f.gate.request({ ...f.question, turnId: current.id })
  expect((await f.poll())[0].summary).toContain('已代答')
  expect(await pending).toMatchObject({ status: 'submitted', answeredBy: 'kun_watch', answers: [{ label: '创建时间' }] })
  current.status = 'failed'; current.terminalCode = 'stream_disconnected'
  expect((await f.poll())[0]).toMatchObject({ status: 'running', stage: 'recovering' })
  const restarted = new SessionWatch(f.bridge, () => true)
  await f.poll(restarted)
  expect(f.launch).toHaveBeenCalledTimes(2)
  vi.setSystemTime(Date.now() + 16_000)
  const [resumed] = await f.poll(restarted)
  expect(f.thread.turns.at(-1)?.sessionWatch).toMatchObject({ phase: 'recover', parent: current.id })
  f.items.push(...changes.map(c => ({ ...c, turnId: resumed.turnId })))
  assistant('已经全部完成，测试都过了。')
  f.verify(resumed.turnId, false)
  const [fixed] = await f.poll(restarted)
  expect(fixed).toMatchObject({ status: 'running', rounds: 4, stage: 'repairing', criteria: [{ status: 'passed' }, { status: 'missing' }] })
  expect((await f.poll(restarted))[0]).toMatchObject({ status: 'running', rounds: 5, stage: 'rechecking' })
  expect(await reports()).toHaveLength(before)
  expect((await f.poll(restarted))[0]).toMatchObject({ status: 'completed', stage: 'accepted' })
  await f.poll(new SessionWatch(f.bridge, () => true))
  const notes = await reports()
  expect(notes).toHaveLength(before + 1)
  expect(notes.some(n => n.value.body.includes('验收 2/2') && n.value.body.includes('代理决定 3 次'))).toBe(true)
  expect(f.launch.mock.calls.map(([, o]) => o.sessionWatch.origin.phase)).toEqual(['continue', 'continue', 'recover', 'repair', 'verify'])
})

it.each([
  ['先设计再实现首页', 'implement', 'running'], ['只设计首页', 'design', 'completed'],
  ['先设计首页，等我确认再实现', 'review', 'review']
])('respects the original design assignment: %s', async (prompt, mode, status) => {
  const f = await setup(true)
  f.turn.prompt = prompt
  await f.board('首页', '<html>欢迎来到首页</html>')
  f.deps.watchReasoner = async () => ({ verdict: 'pass', reason: '已核对结构', findings: [
    { index: 0, status: 'passed', source: 'S1', quote: '欢迎来到首页', detail: '首页标题已展示' }] })
  const launch = vi.fn(async (_input, options) => {
    await options.sessionWatch.check(f.stub.threads.get('source'))
    return { turnId: 'implementation' }
  })
  Object.assign(f.deps.turns, { startTurn: launch })
  await f.start('auto')
  const [entry] = await f.poll()
  expect(entry).toMatchObject({ status, brief: { mode } })
  expect(launch).toHaveBeenCalledTimes(mode === 'implement' ? 1 : 0)
  if (mode === 'implement') {
    expect(launch.mock.calls[0][1].sessionWatch.origin.phase).toBe('build')
    expect(launch.mock.calls[0][0].request.prompt).toContain('不是用户本人新增批准')
    expect(entry.criteria?.[0].status).toBe('pending')
  } else expect(entry.summary).toContain('未目视验证')
})

it.each(['manual', 'automatic', 'changed', 'document only'] as const)(
  'keeps the approved board pinned through implementation and fresh verification: %s', async scenario => {
    const f = await delivery(true)
    f.items.length = 0
    f.turn.prompt = scenario === 'automatic' ? '先设计再实现首页' : '设计首页，等我确认再实现'
    const path = await f.board('首页', '<html>欢迎来到首页</html>')
    f.deps.watchReasoner = async ({ material }) => {
      const design = material.includes('"stage":"design"')
      const docs = material.includes('说明文档')
      const quote = design ? '欢迎来到首页' : docs ? '说明文档' : 'import: OK'
      return { verdict: 'pass', reason: '已核对', findings: [{ index: 0, status: 'passed',
        source: design || docs ? 'S1' : 'S2', quote, detail: '来自本轮产物' }] }
    }
    await f.start('auto')
    const [first] = await f.poll()
    if (scenario !== 'automatic') {
      expect(first.status).toBe('review')
      expect(f.launch).not.toHaveBeenCalled()
      await f.watch.command(f.roomId, { action: 'decide', id: first.id, revision: first.revision,
        decision: 'approve', digest: first.design!.digest })
    }
    const build = f.thread.turns.at(-1)!
    expect(build.sessionWatch?.phase).toBe('build')
    if (scenario === 'document only') await f.edit(build.id, 'README.md', '说明文档')
    else await f.edit(build.id, 'import.ts', 'renderHome()')
    if (scenario === 'changed') await writeFile(path, '<html>另一版首页</html>')
    const [after] = await f.poll(new SessionWatch(f.bridge, () => true))
    if (scenario === 'changed' || scenario === 'document only') {
      expect(after).toMatchObject({ status: 'waiting', stage: 'unverified' })
      expect(f.launch).toHaveBeenCalledTimes(1)
      return
    }
    expect(after).toMatchObject({ status: 'running', stage: 'rechecking' })
    expect(f.thread.turns.at(-1)?.sessionWatch).toMatchObject({ phase: 'verify', verificationPaths: ['import.ts'] })
    expect((await f.poll())[0]).toMatchObject({ status: 'completed', stage: 'accepted' })
  })

it('wakes on watched lifecycle events without polling the model and releases the subscription', async () => {
  const f = await setup()
  const bus = new InMemoryEventBus()
  f.deps.eventBus = bus
  await f.start('auto')
  await f.watch.tick(); await f.watch.tick()
  const initial = f.wakes.count
  const completed = { kind: 'turn_completed' as const, seq: 1, timestamp: new Date().toISOString(), threadId: 'source', turnId: f.turn.id }
  bus.publish({ ...completed, threadId: 'unrelated' })
  expect(f.wakes.count).toBe(initial)
  bus.publish(completed)
  expect(f.wakes.count).toBe(initial + 1)
  await f.watch.close()
  bus.publish({ ...completed, seq: 2 })
  expect(f.wakes.count).toBe(initial + 1)
  expect(f.deps.watchReasoner).not.toHaveBeenCalled()
})

it('requires human review when instructed in DM and rejects unexpected or stale changes to the scope', async () => {
  const f = await setup(true)
  f.turn.prompt = '先设计再实现首页'
  await f.board('首页', '<html>欢迎来到首页</html>')
  const launch = vi.fn()
  Object.assign(f.deps.turns, { startTurn: launch })
  f.deps.watchReasoner = async () => ({ verdict: 'pass', reason: '结构符合要求', findings: [
    { index: 0, status: 'passed', source: 'S1', quote: '欢迎来到首页', detail: '有首页' }] })
  await f.watch.command(f.roomId, { action: 'start', clientRequestId: 'dm', until: new Date(Date.now() + 60000).toISOString(),
    autoAnswer: false, autoRevise: false, selections: [{ threadId: 'source', turnId: f.turn.id, target: 'auto', requireReview: true }] })
  const [review] = await f.poll()
  expect(review).toMatchObject({ status: 'review', requireReview: true, brief: { mode: 'review' } })
  const supplement = { action: 'supplement', id: review.id, revision: review.revision, text: '保留原有标题' }
  await f.watch.command(f.roomId, supplement)
  await expect(f.watch.command(f.roomId, supplement)).rejects.toThrow()
  const [updated] = (await f.watch.dashboard(f.roomId)).entries
  expect(updated.brief?.constraints).toContain(supplement.text)
  expect(updated.criteria).toEqual([{ text: f.turn.prompt, status: 'pending' }, { text: supplement.text, status: 'pending' }])
  expect(updated.requireReview).toBe(true)
  expect(launch).not.toHaveBeenCalled()
})

it('does not treat a new input ID as a new choice', async () => {
  const f = await setup()
  f.turn.prompt = '实现导入功能'
  f.deps.watchReasoner = vi.fn(async () => ({ ...ordinary, reply: '右侧抽屉' }))
  const input = { ...f.question, prompt: '布局', questions: [{ ...f.question.questions[0], question: '详情放在哪里？', options: [] }] }
  const pending = f.gate.request(input)
  await f.start('auto')
  await f.poll()
  expect(await pending).toMatchObject({ status: 'submitted', answers: [{ label: '右侧抽屉' }] })
  void f.gate.request({ ...input, id: 'repeated' })
  expect((await f.poll())[0].summary).toContain('未重复')
  expect(f.deps.watchReasoner).toHaveBeenCalledTimes(1)
  expect(f.record).toHaveBeenCalledTimes(1)
})

it('backs off when the reviewer is offline, without notifying on the first failure or duplicating an action', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const f = await delivery(true)
  f.verify(f.turn.id, true)
  const reason = f.deps.watchReasoner!
  let calls = 0
  f.deps.watchReasoner = async input => { if (!calls++) throw new Error('offline'); return reason(input) }
  await f.start('auto')
  expect((await f.poll())[0]).toMatchObject({ stage: 'recovering', status: 'running' })
  await f.poll()
  expect(calls).toBe(1)
  vi.setSystemTime(Date.now() + 16_000)
  expect((await f.poll())[0]).toMatchObject({ status: 'completed', stage: 'accepted' })
  expect(calls).toBe(2)
  expect(f.launch).not.toHaveBeenCalled()
})

it.each(['unmarked', 'sensitive'] as const)('leaves %s questions in the original client without forwarding them to the model', async kind => {
  const f = await setup(true)
  f.turn.prompt = '实现导入界面'
  const question = kind === 'unmarked' ? { ...f.question, nativeQuestion: undefined } : {
    ...f.question, prompt: '导入选项', questions: [{ ...f.question.questions[0], question: '是否覆盖原文件并上传？', options: [] }] }
  void f.gate.request(question)
  await f.start('auto')
  const [entry] = await f.poll()
  expect(entry.status).toBe('waiting')
  expect(entry.input).toBeUndefined()
  expect(f.deps.watchReasoner).not.toHaveBeenCalled()
  expect(f.gate.get(question.id)).toBeDefined()
  expect(f.record).not.toHaveBeenCalled()
})

it('never acts on a delayed decision once the user takes over the original session', async () => {
  const f = await delivery(true)
  f.items.length = 0
  f.items.push({ threadId: f.thread.id, turnId: f.turn.id, kind: 'assistant_text', role: 'assistant', status: 'completed', text: '可否继续实现？' })
  f.deps.watchReasoner = vi.fn(async () => {
    const [entry] = (await f.watch.dashboard(f.roomId)).entries
    await f.watch.command(f.roomId, { action: 'decide', id: entry.id, revision: entry.revision, decision: 'stop' })
    return { ...ordinary, action: 'continue' as const }
  })
  await f.start('auto')
  expect((await f.poll())[0].status).toBe('stopped')
  expect(f.deps.watchReasoner).toHaveBeenCalledOnce()
  expect(f.launch).not.toHaveBeenCalled()
  expect(f.thread.turns).toHaveLength(1)
})
