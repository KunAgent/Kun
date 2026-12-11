import { expect, it } from 'vitest'
import { runtimeRequestPayloadSchema } from './app-ipc-schemas'

it('bridges only the private-room patrol resource reads and explicit decisions', () => {
  const base = '/v1/rooms/private-room/github-patrols'
  for (const path of [base, `${base}/patrol-id`, `${base}/events/event-id`]) {
    expect(runtimeRequestPayloadSchema.safeParse({ path, method: 'GET' }).success).toBe(true)
    expect(runtimeRequestPayloadSchema.safeParse({ path, method: 'POST', body: '{}' }).success).toBe(true)
    expect(runtimeRequestPayloadSchema.safeParse({ path, method: 'DELETE' }).success).toBe(false)
  }
  for (const path of [`${base}/patrol-id/run-now`, `${base}/events/event-id/handoff`, '/v1/github-patrols']) {
    expect(runtimeRequestPayloadSchema.safeParse({ path, method: 'POST', body: '{}' }).success).toBe(false)
  }
})
