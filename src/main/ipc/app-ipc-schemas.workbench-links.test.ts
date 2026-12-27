import { describe, expect, it } from 'vitest'
import { runtimeRequestPayloadSchema } from './app-ipc-schemas'

describe('Room workbench link IPC boundary', () => {
  it('only exposes scoped project reads and explicit user action endpoints', () => {
    const root = '/v1/rooms/room-1/project-inbox'
    const allowed = (path: string, method: string) => runtimeRequestPayloadSchema.safeParse({ path, method }).success
    expect(allowed(root, 'GET')).toBe(true)
    expect(allowed(`${root}/room-2?linkId=link-1`, 'GET')).toBe(true)
    expect(allowed(`${root}/room-2`, 'POST')).toBe(false)
    for (const action of ['handoff', 'explain']) {
      expect(allowed(`${root}/room-2/${action}`, 'POST')).toBe(true)
      expect(allowed(`${root}/room-2/${action}`, 'GET')).toBe(false)
    }
    expect(allowed(`${root}/room-2/approve`, 'POST')).toBe(false)
    expect(allowed('/v1/rooms/room-1/workbench-links/link-1/accept', 'POST')).toBe(true)
  })

  it('only exposes session watch reads and commands on the room itself', () => {
    const path = '/v1/rooms/room-1/session-watch'
    const allowed = (url: string, method: string) => runtimeRequestPayloadSchema.safeParse({ path: url, method }).success
    expect(allowed(path, 'GET')).toBe(true)
    expect(allowed(`${path}?candidates=1&threadId=thread-1`, 'GET')).toBe(true)
    expect(allowed(path, 'POST')).toBe(true)
    expect(allowed(path, 'DELETE')).toBe(false)
    expect(allowed(`${path}/approve`, 'POST')).toBe(false)
  })

  it('allows reading links and the user decisions on a card, and nothing an Agent tool owns', () => {
    for (const [path, method] of [
      ['/v1/rooms/room-1/workbench-links?limit=50&status=running,needs_attention', 'GET'],
      ['/v1/rooms/room-1/workbench-links/link-1', 'GET'],
      ['/v1/rooms/room-1/workbench-links/watch', 'POST'],
      ...['confirm', 'dismiss', 'cancel', 'update', 'run-now', 'pause', 'resume', 'build', 'skip']
        .map((action) => [`/v1/rooms/room-1/workbench-links/link-1/${action}`, 'POST'])
    ] as const) {
      expect(runtimeRequestPayloadSchema.parse({ path, method, ...(method === 'POST' ? { body: '{}' } : {}) }).method, path).toBe(method)
    }
    for (const [path, method] of [
      ['/v1/rooms/room-1/workbench-links/link-1/confirm', 'GET'],
      ['/v1/rooms/room-1/workbench-links/link-1', 'DELETE'],
      ['/v1/rooms/room-1/workbench-links/link-1/run', 'POST'],
      ['/v1/rooms/room-1/workbench-links', 'POST']
    ] as const) {
      expect(() => runtimeRequestPayloadSchema.parse({ path, method }), `${method} ${path}`).toThrow(/runtime request/)
    }
  })

  it('exposes the workspace directory only for reading and replacing', () => {
    expect(runtimeRequestPayloadSchema.parse({ path: '/v1/workbench/directory', method: 'GET' }).method).toBe('GET')
    expect(runtimeRequestPayloadSchema.parse({ path: '/v1/workbench/directory', method: 'PUT', body: '{}' }).method).toBe('PUT')
    expect(() => runtimeRequestPayloadSchema.parse({ path: '/v1/workbench/directory', method: 'DELETE' })).toThrow(/runtime request/)
  })
})
