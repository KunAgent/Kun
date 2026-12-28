import { expect, it, vi } from 'vitest'
import { installMobileQueueSync } from './mobile-queue-sync'
import { reconcileQueuedMessages } from './queued-message-persistence'
import type { QueuedUserMessage } from './chat-store-types'

const phone = { turnId: 'q', clientRequestId: 'mobile-' + 'a'.repeat(64), displayText: 'phone', position: 0 }
it('recovers a remote-only queue without resending after promotion or removal', () => {
  const state = { busy: true, turnId: 'running' }
  const rows = reconcileQueuedMessages([], state, [phone])
  expect(rows).toMatchObject([{ text: 'phone', deliveryTurnId: 'q', deliveryState: 'in_flight' }])
  expect(reconcileQueuedMessages(rows, state, [phone])).toEqual(rows)
  expect(reconcileQueuedMessages(rows, { busy: false })).toEqual(rows)
  expect(reconcileQueuedMessages(rows, state, [])).toEqual([])
  expect(reconcileQueuedMessages(rows, { busy: true, turnId: 'q' })).toEqual([])
})
it('updates the open conversation in runtime order and preserves desktop rows', async () => {
  const desktop = { id: 'local', text: 'desktop', deliveryTurnId: 'other' }
  const state = { activeThreadId: 'task', currentTurnId: 'running', busy: true, queuedMessages: [desktop] as QueuedUserMessage[] }
  let notify!: (id: string) => void
  let queuedTurns = [phone]
  const getQueuedTurns = vi.fn(async () => ({ queuedTurns: [...queuedTurns, { turnId: 'other', position: 1 }] }))
  const stop = installMobileQueueSync(listener => { notify = listener; return vi.fn() }, {
    getState: () => state, setState: patch => Object.assign(state, patch)
  }, { getQueuedTurns })
  notify('other')
  expect(getQueuedTurns).not.toHaveBeenCalled()
  notify('task')
  await vi.waitFor(() => expect(state.queuedMessages.map(row => row.text)).toEqual(['phone', 'desktop']))
  queuedTurns = [{ ...phone, displayText: 'edited' }]
  notify('task')
  await vi.waitFor(() => expect(state.queuedMessages[0].text).toBe('edited'))
  queuedTurns = []
  notify('task')
  await vi.waitFor(() => expect(state.queuedMessages).toEqual([desktop]))
  stop()
})
