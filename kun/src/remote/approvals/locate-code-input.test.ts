import { expect, it } from 'vitest'
import { remoteFixture } from '../testing/runtime.test-support.js'
import { codeNotification } from '../notifications/events.js'
import { makeUserInputItem } from '../../domain/item.js'
import { settleUserInputResolution } from '../../services/user-input-settlement.js'

it('binds a private Code notification and durable answer to the original gate, never the newest one', async () => {
  const f = await remoteFixture()
  try {
    const thread = await f.code('Secret title'), threadId = thread.id
    const { turnId } = await f.h.turns.startTurn({ threadId, request: { prompt: 'private prompt' } })
    const gate = { threadId, turnId, itemId: 'item_1', id: 'original', prompt: 'Which?', questions: [] }
    const waiting = f.h.userInputGate.request(gate)
    const next = f.h.userInputGate.request({ ...gate, id: 'newest', itemId: 'item_2', prompt: 'Other' })
    await f.h.turns.applyItem(threadId, makeUserInputItem({ ...gate, id: gate.itemId, inputId: gate.id }))
    const intent = await codeNotification(f.runtime, { kind: 'user_input_requested', threadId, turnId,
      inputId: gate.id, status: 'pending', timestamp: new Date().toISOString(), seq: 1 })
    const eventId = intent!.eventId
    expect(intent).toEqual({ eventId, resourceKind: 'code', resourceId: threadId, kind: 'input' })
    const read = (id: string) => f.call('approval.list', { threadId, notificationEventId: id })
    await expect(f.facade.execute({ ...f.envelope('approval.list', { threadId, notificationEventId: eventId }),
      scopes: ['desktop.view'] })).rejects.toThrow('REMOTE_SCOPE_REQUIRED')
    await expect(read('unknown')).resolves.toMatchObject({ status: 'missing' })
    await expect(read(eventId)).resolves.toMatchObject({ status: 'pending', input: gate })
    const notification = { threadId, turnId, itemId: gate.itemId, eventId }
    const answers = [{ id: 'answer', label: 'Answer', value: 'Yes' }]
    const write = (inputId: string, requestId: string) => f.facade.execute({
      ...f.envelope('input.resolve', { inputId, answers, notification }, requestId), scopes: ['personal'], controllerKind: 'mobile'
    })
    await expect(write('newest', 'wrong')).resolves.toMatchObject({ receipt: { error: { definitive: true } } })
    const reply = await write(gate.id, 'once')
    expect(reply).toMatchObject({ receipt: { status: 'applied', result: { inputId: gate.id, answers } } })
    await expect(write(gate.id, 'once')).resolves.toEqual(reply)
    await expect(f.call('request.get', { requestId: 'once' })).resolves.toEqual(reply)
    await expect(f.facade.execute({ ...f.envelope('request.get', { requestId: 'once' }),
      scopes: ['desktop.view'] })).rejects.toThrow('REMOTE_SCOPE_REQUIRED')
    const resolution = await waiting
    expect(resolution).toMatchObject({ answeredBy: 'mobile', answers })
    await settleUserInputResolution({ ...gate, inputId: gate.id, turns: f.h.turns, events: f.h.events,
      sessionStore: f.h.sessionStore, resolution, nowIso: () => new Date().toISOString() })
    await expect(read(eventId)).resolves.toMatchObject({ status: 'submitted', input: { id: gate.id, answers, answeredBy: 'mobile' } })
    expect((await read(eventId)).input).not.toHaveProperty('otherDevice')
    const secondPhone = await f.call('approval.list', { threadId, notificationEventId: eventId }, 'another', 'other')
    expect(secondPhone.input).toMatchObject({ id: gate.id, otherDevice: true })
    expect(secondPhone.input).not.toHaveProperty('deviceId')
    expect(f.h.userInputGate.pending(threadId).map(item => item.id)).toEqual(['newest'])
    f.h.userInputGate.resolve('newest', { status: 'cancelled' }); await next
  } finally { await f.close() }
})
