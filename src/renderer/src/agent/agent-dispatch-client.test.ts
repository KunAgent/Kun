import { beforeEach, describe, expect, it, vi } from 'vitest'

const runtimeRequest = vi.hoisted(() => vi.fn())
vi.mock('./runtime-client', () => ({ rendererRuntimeClient: { runtimeRequest } }))

import { agentDispatchClient } from './agent-dispatch-client'

describe('agentDispatchClient', () => {
  beforeEach(() => {
    runtimeRequest.mockReset()
  })

  it.each(['get', 'act'] as const)('hides raw Zod JSON behind the fallback message when %s receives an invalid payload', async (method) => {
    runtimeRequest.mockResolvedValue({ ok: true, status: 200, body: JSON.stringify({ intent: { unexpected: true } }) })
    const call = method === 'get'
      ? agentDispatchClient.get('intent-1')
      : agentDispatchClient.act({ intentId: 'intent-1', revision: 1 }, 'resume')
    await expect(call).rejects.toThrow(/^Invalid Agent task$/)
  })
})
