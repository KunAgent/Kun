import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import type { DesktopAuthority, DesktopEngineDependencies } from '../remote-desktop/session-service'
import type { CaptureEvent } from '../../shared/remote-desktop'
import { DesktopPorts } from './desktop-ports'

it('requires separate file and microphone permissions and revokes access on authority loss', async () => {
  let allowed = false, owns = false, valid = true, filePermission = true
  let output!: () => boolean, files!: () => boolean, report!: (event: CaptureEvent) => void
  const send = vi.fn(async (..._args: unknown[]) => {})
  const authority: DesktopAuthority = { accountId: 'a', deviceId: 'd', authorizationId: 'grant', purpose: 'desktop',
    scopes: ['desktop.view', 'desktop.control'], current: () => valid, validForMs: () => 1200, emit() {} }
  const deps = { authorizeOrigin: async () => {}, microphoneAllowed: () => true,
    arbiter: { acquire: async () => { owns = true }, owns: () => owns },
    capture: (_id: number, emit: typeof report) => {
      report = emit
      return { authorizeDesktopFiles: (cb: typeof files) => { files = cb }, authorizeVirtualOutput: (cb: typeof output) => { output = cb },
        open: async () => { expect(files()).toBe(false); expect(output()).toBe(false) }, send }
    }
  } as unknown as DesktopEngineDependencies
  const ports = new DesktopPorts('host', deps, () => undefined, () => authority, () => true, () => {},
    undefined, undefined, undefined, () => allowed, undefined, () => filePermission)
  const resourceId = randomUUID(), label = 'kun.capture.microphone.v1'
  const transmit = (data: unknown, ms = 6000) => ports.call({ operation: 'capture.send', resourceId, args: [label, data, ms] })
  await ports.call({ operation: 'authorizeOrigin', authorityId: 'grant' })
  await ports.call({ operation: 'capture.open', resourceId, fields: { displayId: 1 } })
  await expect(transmit({ reserve: true })).rejects.toThrow('DESKTOP_MICROPHONE_UNAVAILABLE')
  allowed = true
  await transmit({ reserve: true })
  expect(send).toHaveBeenLastCalledWith(label, { reserve: true }, 0)
  const identity = { sessionId: 's', epoch: 1 }
  report({ event: 'data', value: { raw: JSON.stringify({ ...identity, v: 1, type: 'hello' }) } } as CaptureEvent)
  report({ event: 'health', value: { trackState: 'live', muted: false, sampleId: 1, framesSent: 4, framesEncoded: 4 } } as CaptureEvent)
  await ports.call({ operation: 'capture.send', resourceId, args: ['control', { type: 'ready', ...identity }] })
  expect(files()).toBe(true); expect(output()).toBe(false)
  filePermission = false
  expect(files()).toBe(false)
  await expect(ports.call({ operation: 'capture.send', resourceId,
    args: ['kun.capture.files.v1', { reserve: true }, 0] })).rejects.toThrow('DESKTOP_FILES_UNAVAILABLE')
  filePermission = true
  await transmit({ controlEpoch: 1 })
  expect(send).toHaveBeenLastCalledWith(label, { controlEpoch: 1 }, 0)
  await ports.call({ operation: 'arbiter.acquire', session: 's' })
  await transmit({ controlEpoch: 2 })
  expect(send).toHaveBeenLastCalledWith(label, { controlEpoch: 2 }, 1200)
  expect(output()).toBe(true)
  owns = false; expect(output()).toBe(false)
  owns = true; allowed = false; expect(output()).toBe(false)
  allowed = true; valid = false; expect(output()).toBe(false); expect(() => files()).toThrow()
})

it.each([
  { scopes: ['desktop.view'], consent: true },
  { scopes: ['desktop.view', 'desktop.control'], consent: false }
])('keeps file IPC out of historical grants with %o', async ({ scopes, consent }) => {
  const authorizeDesktopFiles = vi.fn()
  const authority: DesktopAuthority = { accountId: 'a', deviceId: 'd', authorizationId: 'grant', purpose: 'desktop',
    scopes, current: () => true, emit() {} }
  const deps = { authorizeOrigin: async () => {}, capture: () => ({ authorizeDesktopFiles, open: async () => {} }) }
  const ports = new DesktopPorts('host', deps as unknown as DesktopEngineDependencies,
    () => undefined, () => authority, () => true, () => {}, undefined, undefined, undefined, undefined, undefined, () => consent)
  await ports.call({ operation: 'authorizeOrigin', authorityId: 'grant' })
  await ports.call({ operation: 'capture.open', resourceId: randomUUID(), fields: { displayId: 1 } })
  expect(authorizeDesktopFiles).not.toHaveBeenCalled()
})
