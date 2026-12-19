import { expect, it } from 'vitest'
import { runtimeRequestPayloadSchema } from '../ipc/app-ipc-schemas/runtime'
import { REMOTE_ALLOWED_EVENT_CHANNELS, REMOTE_ALLOWED_INVOKE_CHANNELS, REMOTE_BROADCAST_EVENT_CHANNELS } from '../remote/remote-allowlist'

it('keeps panel IPC and the private model route off generic Renderer and Remote bridges', () => {
  for (const channels of [REMOTE_ALLOWED_INVOKE_CHANNELS, REMOTE_ALLOWED_EVENT_CHANNELS, REMOTE_BROADCAST_EVENT_CHANNELS]) {
    expect([...channels].filter(channel => channel.startsWith('kundive:'))).toEqual([])
  }
  const body = JSON.stringify({ purpose: 'kundive-step', providerId: 'local', model: 'test' })
  for (const path of ['/v1/internal/kundive-step', 'v1/internal/kundive-step?test=1', '/v1/model-requests']) {
    expect(runtimeRequestPayloadSchema.safeParse({ path, method: 'POST', body }).success).toBe(false)
  }
  expect(runtimeRequestPayloadSchema.safeParse({ path: '/v1/model-connections', method: 'GET' }).success).toBe(true)
})
