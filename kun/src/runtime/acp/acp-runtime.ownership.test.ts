import { expect, it, vi } from 'vitest'
import { makeHarness } from '../../../tests/helpers/acp-runtime-test-support.js'
import { InMemoryApprovalGate } from '../../adapters/in-memory-approval-gate.js'
import { AcpClientHost } from './acp-client-host.js'
import type { AcpConnection } from './acp-connection.js'
import { AcpConnectionPool } from './acp-connection-pool.js'
import type { AcpRuntimeDeps } from './acp-runtime.js'

const permission = { clientRequest: { method: 'session/request_permission', params: {
  toolCall: { toolCallId: 'edit', title: 'Write file', kind: 'edit', status: 'pending' },
  options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'deny', name: 'Reject', kind: 'reject_once' }]
} } }

it('routes identical session IDs on independent transports to their own approval gates, including after sibling cleanup', async () => {
  const ready = [vi.fn(), vi.fn()]
  const unblock = [0, 1].map(() => {
    let resolve!: () => void
    const promise = new Promise<void>(done => { resolve = done })
    return { promise, resolve }
  })
  class Host extends AcpClientHost {
    override attach(connection: AcpConnection) {
      super.attach(connection)
      for (const i of [0, 1]) connection.rpc.onRequest(`fixture/wait/${i}`, async () => {
        ready[i]()
        await unblock[i].promise
        return {}
      })
    }
  }
  const clientHost = new Host()
  const agents = await Promise.all([0, 1].map(async i => {
    const approvalGate = new InMemoryApprovalGate()
    const approve = vi.spyOn(approvalGate, 'requestResolution').mockResolvedValue({ decision: 'deny', reviewer: 'user' })
    const threadId = `thread_${i + 1}`
    const h = await makeHarness({ sessionId: 'local-1', turns: [{ steps: [
      { clientRequest: { method: `fixture/wait/${i}` } }, permission
    ] }] }, { thread: { id: threadId }, deps: { clientHost, approvalGate } })
    h.items[0].threadId = threadId
    return { approve, run: () => h.runtime.runTurn(threadId, 'turn_1', new AbortController().signal) }
  }))
  const one = agents[0].run()
  try {
    await vi.waitFor(() => expect(ready[0]).toHaveBeenCalledOnce())
    const two = agents[1].run()
    await vi.waitFor(() => expect(ready[1]).toHaveBeenCalledOnce())
    unblock[0].resolve()
    expect(await one).toBe('completed')
    const atFirstExit = agents.map(a => a.approve.mock.calls.length)
    unblock[1].resolve()
    expect(await two).toBe('completed')
    expect(atFirstExit).toEqual([1, 0])
    expect(agents.map(a => a.approve.mock.calls.length)).toEqual([1, 1])
  } finally { unblock.forEach(gate => gate.resolve()) }
})

it('releases the lease and detaches preflight subscribers even when recording delegated_runtime fails', async () => {
  const connectionPool = new AcpConnectionPool()
  const acquire = vi.spyOn(connectionPool, 'acquire')
  const release = vi.fn()
  const events = { record: async (event: { kind: string }) => {
    if (event.kind === 'delegated_runtime') throw new Error('event write failed')
  } } as unknown as AcpRuntimeDeps['events']
  const h = await makeHarness('basic-chat.json', { deps: { connectionPool, events } })
  const acquireLease = AcpConnectionPool.prototype.acquire.bind(connectionPool)
  acquire.mockImplementation(async (...args) => {
    const lease = await acquireLease(...args)
    return { ...lease, release: () => { release(); lease.release() } }
  })
  try {
    expect(await h.runtime.runTurn('thread_1', 'turn_1', new AbortController().signal)).toBe('failed')
    expect(h.requests('session/prompt')).toHaveLength(0)
    expect(release).toHaveBeenCalledOnce()
    expect(h.finished).toMatchObject([{ status: 'failed' }])
  } finally { await connectionPool.dispose() }
})
