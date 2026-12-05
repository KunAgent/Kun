import { expect, it } from 'vitest'
import { runtimeRequestPayloadSchema } from './app-ipc-schemas'

it.each(['claude-code', 'cursor'])('permits the %s account operations through the desktop bridge', (id) => {
  const collection = `/v1/harnesses/${id}/accounts`
  for (const [method, path] of [
    ['GET', collection], ['POST', collection], ['PATCH', `${collection}/work`],
    ['DELETE', `${collection}/work?expected_revision=1`], ['POST', `${collection}/work/models?expected_revision=1`]
  ]) expect(runtimeRequestPayloadSchema.safeParse({ method, path }).success).toBe(true)
  expect(runtimeRequestPayloadSchema.safeParse({ method: 'GET', path: `${collection}/work/credential` }).success).toBe(false)
})
