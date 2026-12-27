import { expect, it, vi } from 'vitest'
import { RequestBudget, type Frame } from '@kun/remote-protocol'
import { dispatchMobileInvoke } from './invoke-dispatch'

it('only forwards explicit authorized mobile reads of the latest finished turn', async () => {
  const completionRead = vi.fn(), sent: Frame[] = []
  const latest = { id: 'new', status: 'completed' }
  const request = vi.fn(async () => ({ ok: true, status: 200, body: JSON.stringify({ turns: [latest] }) }))
  const deps = { link: { completionRead, lease: async () => ({ request }) }, owner: 'owner', filePeers: new Set(),
    requestBudget: new RequestBudget(), totalRequestBudget: new RequestBudget(), subscriptions: {},
    send: (frame: Frame) => sent.push(frame) } as unknown as Parameters<typeof dispatchMobileInvoke>[4]
  const invoke = (params: object) => dispatchMobileInvoke({ kind: 'invoke', id: 'read', payload: {
    method: 'code.history', params: { threadId: 'thread', ...params }, requestId: 'read', expiresAt: Date.now() + 60000
  } }, 'phone', { id: 'grant', syncKey: 'grant', scopes: ['personal'] }, () => true, deps)
  await invoke({})
  await invoke({ readTurnId: 'old' })
  await invoke({ readTurnId: 'new', cursor: 'previous' })
  latest.status = 'running'
  await invoke({ readTurnId: 'new' })
  latest.status = 'completed'
  request.mockResolvedValueOnce({ ok: false, status: 403, body: '{}' })
  await invoke({ readTurnId: 'new' })
  expect(completionRead).not.toHaveBeenCalled()
  await invoke({ readTurnId: 'new' })
  expect(sent.at(-1)?.payload).toEqual({ accepted: true })
  expect(completionRead).toHaveBeenCalledExactlyOnceWith('thread', 'new')
})
