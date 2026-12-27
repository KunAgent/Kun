import { expect, it } from 'vitest'
import { runtimeRequestPayloadSchema } from './app-ipc-schemas'

it('allows only POST to a single ordinary memory timeline', () => {
  const path = '/v1/memory/mem_one/timeline'
  const payload = { path: `${path}?workspace=%2Fwork&project=%2Frepo`, method: 'POST', body: '{"action":"query"}' }
  expect(runtimeRequestPayloadSchema.parse(payload)).toEqual(payload)
  for (const method of ['GET', 'PATCH', 'PUT', 'DELETE']) {
    expect(runtimeRequestPayloadSchema.safeParse({ path, method }).success).toBe(false)
  }
  for (const invalid of [`${path}/commit`, '/v1/agents/agent_one/memories/mem_one/timeline']) {
    expect(runtimeRequestPayloadSchema.safeParse({ ...payload, path: invalid }).success).toBe(false)
  }
})
