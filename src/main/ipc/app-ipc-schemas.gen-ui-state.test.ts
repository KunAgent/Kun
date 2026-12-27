import { expect, it } from 'vitest'
import { runtimeRequestPayloadSchema } from './app-ipc-schemas'

it('permits fetching and saving one widget snapshot, not arbitrary paths or methods', () => {
  const path = `/v1/threads/thread-1/gen-ui/state/gw_${'a'.repeat(64)}`
  for (const method of ['GET', 'PUT']) expect(runtimeRequestPayloadSchema.safeParse({ path, method }).success).toBe(true)
  for (const method of ['DELETE', 'POST']) expect(runtimeRequestPayloadSchema.safeParse({ path, method }).success).toBe(false)
  expect(runtimeRequestPayloadSchema.safeParse({ path: `${path}/extra`, method: 'GET' }).success).toBe(false)
})
