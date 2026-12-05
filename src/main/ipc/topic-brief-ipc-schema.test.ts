import { describe, expect, it } from 'vitest'
import { kunThreadTopicBriefPath } from '../../shared/kun-endpoints'
import { runtimeRequestPayloadSchema } from './app-ipc-schemas'

describe('topic-brief runtime IPC allowlist', () => {
  it('allows GET, PATCH, and POST on /v1/threads/:id/topic-brief and rejects disallowed methods', () => {
    const path = kunThreadTopicBriefPath('thr_wishing_well_1')
    expect(path).toBe('/v1/threads/thr_wishing_well_1/topic-brief')

    expect(runtimeRequestPayloadSchema.parse({ path, method: 'GET' }).method).toBe('GET')
    expect(runtimeRequestPayloadSchema.parse({
      path,
      method: 'PATCH',
      body: JSON.stringify({ autopilot: true })
    }).method).toBe('PATCH')
    expect(runtimeRequestPayloadSchema.parse({
      path,
      method: 'POST',
      body: JSON.stringify({ answers: [{ id: 'w1', answer: 'yes' }] })
    }).method).toBe('POST')

    expect(() => runtimeRequestPayloadSchema.parse({ path, method: 'DELETE' })).toThrow()
    expect(() => runtimeRequestPayloadSchema.parse({
      path: '/v1/threads/../escape/topic-brief',
      method: 'GET'
    })).toThrow()
  })
})
