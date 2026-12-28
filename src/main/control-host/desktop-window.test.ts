import { createHash, randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { ControlDesktop } from './desktop'
import { DesktopPorts } from './desktop-ports'
import { WINDOW_DISPLAY } from '../remote-desktop/window-share'
import type { DesktopAuthority, DesktopEngineDependencies } from '../remote-desktop/session-service'

const peer: DesktopAuthority = { accountId: 'account', deviceId: 'phone', authorizationId: 'grant',
  scopes: ['desktop.view', 'desktop.control'], current: () => true, emit() {} }
const display = { id: 7, primary: true, label: 'Shared monitor', fingerprint: 'display-7', rotation: 0, pixelWidth: 1280, pixelHeight: 720 }

function fixture(restricted = false) {
  const calls: string[] = []
  const rpc = { closed: false, call: vi.fn(async (_op: string, params: any) => {
    const { method, snapshot } = params
    calls.push(method)
    if (method === 'capabilities') return []
    if (method === 'invoke') return params.context.scopes
    if (method === 'configureRemoteAccess' || method === 'status') return {
      supported: true, enabled: true, ready: true,
      displays: snapshot.displays.map((source: typeof display) => ({ ...source, allowed: true,
        revision: createHash('sha256').update(source.fingerprint).digest('hex'), token: 'token-' + source.id }))
    }
  }) }
  const preference = { restricted: () => restricted, set: (value: boolean) => { restricted = value } }
  const deps = { supported: () => true, displays: () => [display], windowGuardDisplay: () => 7,
    windowPreference: preference, indicator: { hide() {} }, arbiter: { release: vi.fn() } } as unknown as DesktopEngineDependencies
  return { desktop: new ControlDesktop(deps, async () => rpc as any), calls, preference }
}

it('read-only sharing never confers view on a device; only existing view reaches the runtime', async () => {
  const { desktop } = fixture(true)
  await desktop.configureRemoteAccess(true)
  for (const scopes of [[], ['desktop.control']]) {
    const a = { ...peer, scopes }
    expect(await desktop.invoke('desktop.access.get', {}, a)).toMatchObject({ viewAllowed: false, controlAllowed: false })
    await expect(desktop.invoke('desktop.displays.list', {}, a)).rejects.toThrow('DESKTOP_VIEW_REQUIRED')
  }
  expect(await desktop.invoke('desktop.access.get', {}, peer)).toMatchObject({ viewAllowed: true, controlAllowed: false })
  expect(await desktop.invoke('desktop.displays.list', {}, peer)).toEqual(['desktop.view'])
  expect(desktop.descriptors(peer.scopes).find(d => d.operation === 'desktop.control.acquire')?.authorized).toBe(false)
  await expect(desktop.invoke('desktop.control.acquire', { sessionId: 'session', epoch: 1 }, peer)).rejects.toThrow('DESKTOP_CONTROL_REQUIRED')
  await expect(desktop.invoke('desktop.displays.list', {}, { ...peer, current: () => false })).rejects.toThrow('DESKTOP_AUTHORITY_CHANGED')
})

it('stops before switching source families and rejects stale tokens and mixed grants', async () => {
  const { desktop, calls, preference } = fixture()
  const full = await desktop.configureRemoteAccess(true)
  const toggle = { enabled: true, displayTokens: [], windowOnly: true }
  const window = await desktop.configure(toggle)
  expect(calls.slice(-2)).toEqual(['stopAll', 'configureRemoteAccess'])
  expect(window.windowOnly).toBe(true)
  expect(preference.restricted()).toBe(true)
  expect(window.displays[0].token).not.toBe(full.displays[0].token)
  await expect(desktop.configure({ enabled: true, displayTokens: [full.displays[0].token] })).rejects.toThrow('INVALID_REQUEST')
  await expect(desktop.configure({ enabled: true, displayTokens: [], allowPhoneMicrophone: true })).rejects.toThrow('DESKTOP_CONTROL_REQUIRED')
  await expect(desktop.configure({ ...toggle, windowOnly: false, allowGame: true })).rejects.toThrow('INVALID_REQUEST')
  expect((await desktop.configure({ ...toggle, windowOnly: false })).displays[0].token).toBe(full.displays[0].token)
  expect(preference.restricted()).toBe(false)
})

it('retains the watchdog but rejects native input, privacy, game, audio, file and microphone access', async () => {
  const start = vi.fn(), send = vi.fn(), inject = vi.fn()
  const deps = { authorizeOrigin: async () => {}, windowGuardDisplay: () => 7,
    capture: () => ({ open: vi.fn(), stop: vi.fn(), identity: async () => ({ pid: 42, birth: '1:2' }), send }),
    input: () => ({ start, input: inject, stop: vi.fn() }) } as unknown as DesktopEngineDependencies
  const ports = new DesktopPorts('test', deps, () => undefined, () => peer, id => id === WINDOW_DISPLAY, vi.fn())
  const capture = randomUUID(), input = randomUUID()
  const call = (operation: string, resourceId: string, args: unknown[] = []) => ports.call({ operation, resourceId, args,
    fields: { displayId: WINDOW_DISPLAY }, authorityId: 'grant', origin: { kind: 'device', id: 'host' } })
  await call('authorizeOrigin', '')
  await expect(ports.call({ operation: 'capture.open', resourceId: randomUUID(), fields: { displayId: 7 } })).rejects.toThrow('DESKTOP_SOURCE_CHANGED')
  await call('capture.open', capture)
  await call('input.start', input, [WINDOW_DISPLAY, 42, '1:2'])
  expect(start).toHaveBeenCalledWith(7, 42, '1:2')
  for (const method of ['input.ready', 'input.input', 'arbiter.acquire']) await expect(call(method, input)).rejects.toThrow('DESKTOP_CONTROL_REQUIRED')
  await expect(call('capture.privacy', capture, [true])).rejects.toThrow('DESKTOP_CONTROL_REQUIRED')
  for (const args of [[[], 'game60', false], [[], 'balanced', true]]) await expect(call('capture.start', capture, args)).rejects.toThrow('DESKTOP_CONTROL_REQUIRED')
  for (const label of ['kun.capture.files.v1', 'kun.capture.microphone.v1']) await expect(call('capture.send', capture, [label, { reserve: true }])).rejects.toThrow()
  expect(send).not.toHaveBeenCalled()
  expect(inject).not.toHaveBeenCalled()
  await ports.cleanup()
})
