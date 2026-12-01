import { randomUUID } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { DesktopPorts } from './desktop-ports'
import type { DesktopAuthority, DesktopEngineDependencies } from '../remote-desktop/session-service'
import type { CaptureEvent } from '../../shared/remote-desktop'

afterEach(() => vi.restoreAllMocks())

it('gives a newly authorized desktop its own setup deadline after the previous foreground lease expires', async () => {
  let clock = 1000, authorizedMs = 60_000
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
  const authority: DesktopAuthority = { accountId: 'owner', deviceId: 'peer', authorizationId: 'grant',
    scopes: ['desktop.view', 'desktop.control'], current: () => true, validForMs: () => authorizedMs, emit() {} }
  const setupLease = vi.fn(), end = vi.fn()
  const receivers: Array<(event: CaptureEvent) => void> = [], losses: Array<() => void> = []
  const deps = { authorizeOrigin: async () => {}, capture: (_id: number, receive: (event: CaptureEvent) => void) => {
    receivers.push(receive)
    return { open: vi.fn(), stop: vi.fn(), identity: async () => ({ pid: 42, birth: '1:2' }), send: vi.fn() }
  }, input: (lost: () => void) => { losses.push(lost); return { start: vi.fn(), setupLease, stop: vi.fn() } } } as unknown as DesktopEngineDependencies
  const ports = new DesktopPorts('test', deps, () => undefined, () => authority, id => id === 1, end)
  const call = (operation: string, resourceId?: string, args: unknown[] = []) =>
    ports.call({ operation, resourceId, args, fields: { displayId: 1 }, authorityId: 'grant', origin: { kind: 'device', id: 'host' } })
  async function start() {
    const capture = randomUUID(), input = randomUUID()
    await call('authorizeOrigin')
    await call('capture.open', capture)
    await call('input.start', input, [1, 42, '1:2'])
    await call('input.setupLease', input, [14500])
    return { capture, input }
  }
  const first = await start()
  const identity = { sessionId: 'first', epoch: 1 }
  const hello: CaptureEvent = { event: 'data', value: { raw: JSON.stringify({ v: 1, type: 'hello', ...identity }) } }
  receivers[0](hello)
  await call('capture.send', first.capture, ['kun.desktop.control.v1', { type: 'ready', ...identity }])
  await call('capture.stop', first.capture)
  losses[0]()
  expect(end).not.toHaveBeenCalled()
  await call('input.stop', first.input)

  clock += 20_000
  authorizedMs = 9100
  const second = await start()
  expect(setupLease.mock.calls).toEqual([[14500], [9100]])
  losses[0](); receivers[0](hello)
  expect(end).not.toHaveBeenCalled()
  await expect(call('capture.send', second.capture, ['kun.desktop.control.v1', { type: 'ready', ...identity }]))
    .rejects.toThrow('DESKTOP_AUTHORITY_CHANGED')
  await expect(call('authorizeOrigin')).rejects.toThrow('DESKTOP_BUSY')
  losses[1]()
  expect(end).toHaveBeenCalledWith('input_helper_lost')
})

it('cancels a pending native input start when the associated capture has already stopped', async () => {
  let confirmIdentity!: () => void
  const identity = new Promise(resolve => { confirmIdentity = () => resolve({ pid: 42, birth: '1:2' }) })
  const input = vi.fn()
  const deps = { authorizeOrigin: async () => {}, capture: () => ({ open: vi.fn(), stop: vi.fn(), identity: () => identity }),
    input } as unknown as DesktopEngineDependencies
  const authority: DesktopAuthority = { accountId: 'owner', deviceId: 'peer', authorizationId: 'grant',
    current: () => true, scopes: ['desktop.view'], emit() {} }
  const ports = new DesktopPorts('test', deps, () => undefined, () => authority, () => true, vi.fn())
  const capture = randomUUID()
  await ports.call({ operation: 'authorizeOrigin', authorityId: 'grant' })
  await ports.call({ operation: 'capture.open', resourceId: capture, fields: { displayId: 1 } })
  const starting = ports.call({ operation: 'input.start', resourceId: randomUUID(), args: [1, 42, '1:2'] })
  await ports.call({ operation: 'capture.stop', resourceId: capture })
  confirmIdentity()
  await expect(starting).rejects.toThrow('DESKTOP_START_CANCELLED')
  expect(input).not.toHaveBeenCalled()
  expect(ports.busy()).toBe(false)
})
