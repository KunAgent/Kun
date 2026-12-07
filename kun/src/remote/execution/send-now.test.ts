import { expect, it, vi } from 'vitest'
import { remoteFixture } from '../testing/runtime.test-support.js'
import { RemoteFacade } from '../facade.js'

it('atomically sends the selected saved row into the active turn and recovers an ambiguous commit', async () => {
  const f = await remoteFixture()
  try {
    const { id: threadId } = await f.code()
    const active = await f.h.turns.startTurn({ threadId, request: { prompt: 'working', clientSurface: 'api' } })
    const enqueue = (prompt: string) => f.h.turns.enqueueTurn({ threadId, request: { prompt, clientSurface: 'api' } })
    const first = await enqueue('keep this first'), second = await enqueue('send this now'), third = await enqueue('keep this last')
    const before = await f.call('execution.queue.list', { threadId })
    expect(before.items[1]).toMatchObject({ turnId: second.turnId, canSendNow: true })
    const params = { threadId, activeTurnId: active.turnId, turnId: second.turnId, expectedRevision: before.revision }
    const original = f.h.threadStore.upsertIfRevision.bind(f.h.threadStore)
    const write = vi.spyOn(f.h.threadStore, 'upsertIfRevision').mockImplementationOnce(async (...args) => {
      await original(...args)
      throw new Error('commit acknowledgement lost')
    })
    const request = f.envelope('execution.queue.sendNow', params, 'send_selected')
    expect((await f.facade.execute(request) as any).receipt.status).toBe('reconciliation_required')
    write.mockRestore()
    const restarted = new RemoteFacade(f.runtime, f.router)
    const receipt = (await restarted.execute(f.envelope('request.get', { requestId: 'send_selected' })) as any).receipt
    expect(receipt).toMatchObject({ status: 'applied', result: { ok: true, threadId, turnId: second.turnId, activeTurnId: active.turnId } })
    expect((await restarted.execute(request) as any).receipt).toEqual(receipt)
    expect((await f.call('execution.queue.list', { threadId })).items.map((row: { turnId: string }) => row.turnId)).toEqual([first.turnId, third.turnId])
    const saved = (await f.h.threads.get(threadId))!
    expect(saved.turns.find(turn => turn.id === active.turnId)).toMatchObject({ status: 'running', steeringDeliveries: [{ text: 'send this now', sourceTurnId: second.turnId }] })
    expect(saved.turns.find(turn => turn.id === second.turnId)).toMatchObject({ terminalCode: 'queue_steered' })
  } finally { await f.close() }
})

it('leaves the message queued if the snapshot is stale or the target is another turn', async () => {
  const f = await remoteFixture()
  try {
    const { id: threadId } = await f.code()
    const active = await f.h.turns.startTurn({ threadId, request: { prompt: 'working', clientSurface: 'api' } })
    const queued = await f.h.turns.enqueueTurn({ threadId, request: { prompt: 'preserve me', clientSurface: 'api' } })
    const { revision } = await f.call('execution.queue.list', { threadId })
    const params = { threadId, turnId: queued.turnId, activeTurnId: active.turnId, expectedRevision: revision }
    const stale = await f.call('execution.queue.sendNow', { ...params, expectedRevision: 'queue-v1:' + '0'.repeat(64) })
    expect(stale.receipt.error).toMatchObject({ code: 'REVISION_CONFLICT', definitive: true })
    const changed = await f.call('execution.queue.sendNow', { ...params, activeTurnId: 'another-turn' })
    expect(changed.receipt.error).toMatchObject({ code: 'TASK_BUSY', definitive: true })
    expect((await f.call('execution.queue.list', { threadId })).items).toMatchObject([{ turnId: queued.turnId, text: 'preserve me' }])
  } finally { await f.close() }
})
