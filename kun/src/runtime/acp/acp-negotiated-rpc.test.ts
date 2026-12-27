import { PassThrough } from 'node:stream'
import { expect, it, vi } from 'vitest'
import { AcpConnection } from './acp-connection.js'
import type { AcpProcess } from './acp-process.js'
import { AcpSessionDirectory } from './acp-session-directory.js'
import type { DelegatedSessionPreparation } from '../delegated-session-binding.js'

// JSON-RPC serializes writes on a promise chain. Observe the complete frame, not the call stack.
const flush = () => new Promise<void>(done => setImmediate(done))

function peer(identity = 'a', harnessId = 'demo') {
  const stdin = new PassThrough(), stdout = new PassThrough()
  const sent: Array<{ method: string; id: number; params: Record<string, unknown>; result?: unknown }> = []
  stdin.on('data', data => sent.push(JSON.parse(String(data))))
  const proc = { stdin, stdout, harnessId, sanitizedStderrTail: () => '', exit: new Promise(() => {}), stop: async () => {} }
  const conn = AcpConnection.start({ identity, process: proc as unknown as AcpProcess })
  const push = (frame: object) => stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...frame })}\n`)
  const reply = (result: unknown) => push({ id: sent.at(-1)!.id, result })
  const idle = (sessionId: string) => push({ method: 'session/update', params: { sessionId,
    update: { sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn' } } })
  const hello = async () => {
    const init = conn.initialize({ timeoutMs: 1000 })
    await flush()
    expect(sent[0].params).toMatchObject({ protocolVersion: 2, info: { name: 'kun' } })
    reply({ protocolVersion: 2, info: { name: 'fixture', version: '2' }, capabilities: { session: { prompt: { image: {} } } } })
    expect(await init).toMatchObject({ protocolVersion: 2, agentCapabilities: { loadSession: true, promptCapabilities: { image: true } } })
  }
  return { conn, sent, push, reply, idle, hello }
}

it('negotiates v2, resumes with replay and waits for the right idle, even if idle precedes the ack', async () => {
  const { conn, sent, reply, idle, hello } = peer()
  await hello()
  const resume = conn.rpc.request('session/load', { sessionId: 's', cwd: '/work' })
  await flush()
  expect(sent.at(-1)).toMatchObject({ method: 'session/resume', params: { replayFrom: { type: 'start' } } })
  reply({ configOptions: [{ configId: 'model', type: 'select' }] })
  expect(await resume).toMatchObject({ configOptions: [{ id: 'model' }] })
  const done = vi.fn()
  const prompt = () => conn.rpc.request('session/prompt', { sessionId: 's', prompt: [] }, { timeoutMs: 1000 })
  const turn = prompt().then(done)
  await flush()
  reply({}); idle('unrelated')
  await new Promise(resolve => setImmediate(resolve))
  expect(done).not.toHaveBeenCalled()
  await expect(prompt()).rejects.toMatchObject({ code: 'harness_protocol_error' })
  idle('s'); await turn
  expect(done).toHaveBeenCalledWith(expect.objectContaining({ stopReason: 'end_turn' }))
  const next = prompt(); await flush(); idle('s'); reply({})
  await expect(next).resolves.toMatchObject({ stopReason: 'end_turn' })
  await conn.close()
})

it('falls back once for a strict v1 peer and never retries a prompt', async () => {
  const { conn, sent, push, reply } = peer()
  const init = conn.initialize({ timeoutMs: 1000 })
  await flush()
  push({ id: sent[0].id, error: { code: -32602, message: 'Unsupported protocol version' } })
  await vi.waitFor(() => expect(sent).toHaveLength(2))
  expect(sent[1].params).toMatchObject({ protocolVersion: 1, clientCapabilities: { terminal: true } })
  reply({ protocolVersion: 1, agentCapabilities: {} }); await init
  const prompt = conn.rpc.request('session/prompt', { sessionId: 's', prompt: [] })
  await flush()
  push({ id: sent[2].id, error: { code: -32602, message: 'bad prompt' } })
  await expect(prompt).rejects.toMatchObject({ code: 'agent_error' })
  expect(sent).toHaveLength(3)
  await conn.close()
})

it('cleans up acknowledged v2 prompts on abort, timeout and peer loss', async () => {
  const { conn, reply, hello } = peer()
  await hello()
  const send = (signal?: AbortSignal) => conn.rpc.request('session/prompt', { sessionId: 's', prompt: [] }, { signal, timeoutMs: signal ? 1000 : 30 })
  const c = new AbortController()
  const first = send(c.signal); await flush(); reply({}); await flush(); c.abort()
  await expect(first).rejects.toMatchObject({ code: 'request_aborted' })
  const second = send(); await flush(); reply({})
  await expect(second).rejects.toMatchObject({ code: 'request_timeout' })
  const third = send(new AbortController().signal); await flush(); reply({}); await flush()
  const ended = expect(third).rejects.toMatchObject({ code: 'connection_closed' })
  await conn.close(); await ended
})

it('paginates connected agents and binds a selected session to a fresh thread with the same account and project only', async () => {
  const { conn, hello, sent, reply } = peer()
  await hello()
  const directory = new AcpSessionDirectory()
  directory.observe(conn, 'demo', '/work')
  conn.registerSession('busy', 'other')
  const listing = directory.discover('/work')
  await flush()
  expect(sent.at(-1)?.method).toBe('session/list')
  reply({ sessions: [{ cwd: '/else', sessionId: 'foreign' }, { cwd: '/work', sessionId: 'busy' }], nextCursor: 'more' })
  await vi.waitFor(() => expect(sent.at(-1)?.params.cursor).toBe('more'))
  reply({ sessions: [{ cwd: '/work', sessionId: 'ok' }, { cwd: '/work', sessionId: 'ok2' }] })
  const { sessions } = await listing
  expect(sessions.map(s => s.sessionId)).toEqual(['ok', 'ok2'])
  expect(directory.select(sessions[0].key, 'fresh', '/else', 'demo')).toBe(false)
  expect(directory.select(sessions[0].key, 'fresh', '/work', 'demo')).toBe(true)
  expect(directory.select(sessions[0].key, 'again', '/work', 'demo')).toBe(false)
  const prep = (threadId: string) => ({ threadId, route: { workspace: '/work', providerId: 'demo' }, resumed: false, rebaseReason: 'new' }) as DelegatedSessionPreparation
  const input = prep('fresh')
  directory.apply(conn, input, true)
  expect(input).toMatchObject({ resumed: true, nativeSessionId: 'ok' })
  expect(directory.select(sessions[1].key, 'different', '/work', 'demo')).toBe(true)
  const other = peer('b'); await other.hello()
  expect(() => directory.apply(other.conn, prep('different'), true)).toThrow(/expired or changed/)
  await other.conn.close(); await conn.close()
})

it('deduplicates sibling processes and rejects stale keys, reservations and concurrent owners', async () => {
  const a = peer(), b = peer()
  const clock = vi.spyOn(Date, 'now')
  try {
    const directory = new AcpSessionDirectory()
    for (const { conn, hello } of [a, b]) {
      await hello()
      directory.observe(conn, 'demo', '/work')
    }
    const list = async () => {
      const listing = directory.discover('/work')
      await flush()
      for (const p of [a, b]) p.reply({ sessions: [{ cwd: '/work', sessionId: 'shared' }] })
      return (await listing).sessions.map(row => row.key)
    }
    const first = await list()
    expect(first).toHaveLength(1)
    const [another] = await list()
    const reserve = (key: string, thread: string) => directory.select(key, thread, '/work', 'demo')
    expect(reserve(first[0], 'one')).toBe(true)
    expect(reserve(another, 'two')).toBe(false)
    expect(await list()).toEqual([])
    clock.mockReturnValue(Date.now() + 3_600_001)
    expect(directory.hasSelection('one')).toBe(false)
    expect(reserve(another, 'two')).toBe(false)
    const [fresh] = await list()
    b.conn.registerSession('shared', 'active')
    expect(reserve(fresh, 'two')).toBe(false)
    expect(await list()).toEqual([])
  } finally {
    clock.mockRestore()
    await a.conn.close(); await b.conn.close()
  }
})
