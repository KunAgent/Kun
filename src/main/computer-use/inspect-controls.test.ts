import { describe, expect, it, vi } from 'vitest'
import { readControls, type ControlReader } from './inspect-controls'
import { ComputerUseBridgeService } from './computer-use-bridge-service'
import { RemoteHostController } from '../../../kun/src/adapters/computer-use/remote-host-control.js'
import type { HostControlController } from '../../../kun/src/adapters/computer-use/host-control.js'
import { desktopInputArbiter } from '../remote-desktop/input-arbiter'

const window = { app: 'Browser', title: 'Local preview', id: 44 }
const context = { sessionId: 'test' }
function setup() {
  const windows = [window]
  const button = { ref: 3, role: 'AXButton', label: 'Next', enabled: true, actions: ['press'] }
  const stop = vi.fn(), confirm = vi.fn(async () => true)
  const request = vi.fn(async (method: string) => method === 'permissions' ? { accessibility: true } :
    method === 'windows' ? windows : { token: 'internal', controls: [button, { ...button, role: 'AXSecureTextField' }] })
  const reader: ControlReader = { open: () => ({ request: request as never, stop }), confirm, permitted: async () => true }
  return { reader, stop, windows, confirm, request }
}

describe('one-shot control observation', () => {
  it('crosses the authenticated local bridge without returning native refs or text fields', async () => {
    const { reader, stop, request } = setup()
    const bridge = new ComputerUseBridgeService({} as HostControlController, (a, t, c) => readControls(reader, a, t, c))
    const launch = await bridge.start()
    try {
      const remote = new RemoteHostController(launch.url, launch.token)
      expect(await remote.inspectControls(window.app, window.title, context)).toEqual([{ role: 'AXButton', label: 'Next', enabled: true }])
      expect(request).toHaveBeenLastCalledWith('observe', { mode: 'guide', windowId: 44, controls: true, image: false })
      expect(stop).toHaveBeenCalledOnce()
    } finally { await bridge.stop() }
  })
  it('requires explicit permission, one exact window, and an uninterrupted lease', async () => {
    for (const error of ['denied', 'ambiguous_window', 'stale', 'permissions']) {
      const { reader, confirm, stop, windows, request } = setup()
      if (error === 'denied') confirm.mockResolvedValue(false)
      if (error === 'ambiguous_window') windows.push({ ...window, id: 22 })
      if (error === 'stale') confirm.mockImplementation(async () => {
        desktopInputArbiter.acquire('user'); desktopInputArbiter.release('user'); return true
      })
      if (error === 'permissions') reader.permitted = async () => false
      await expect(readControls(reader, window.app, window.title, context)).rejects.toThrow(error)
      expect(request.mock.calls.some(([method]) => method === 'observe')).toBe(false)
      expect(stop).toHaveBeenCalledOnce()
    }
  })
})
