import { desktopInputArbiter } from '../remote-desktop/input-arbiter'
import { randomUUID } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { RemoteHostController } from '../../../kun/src/adapters/computer-use/remote-host-control.js'
import type { HostControlController } from '../../../kun/src/adapters/computer-use/host-control.js'
import {
  COMPUTER_USE_BRIDGE_CONTRACT_VERSION
} from '../../../kun/src/contracts/computer-use-bridge.js'
import { ComputerUseBridgeService } from './computer-use-bridge-service'

function fakeController(): HostControlController {
  return {
    ensureReady: vi.fn(async () => ({ available: true })),
    screenSize: vi.fn(async () => ({ width: 1280, height: 720 })),
    capture: vi.fn(async (context) => ({
      mimeType: 'image/png',
      dataBase64: 'cG5n',
      width: 1280,
      height: 720,
      ...(context?.sessionId
        ? {
            frame: {
              frameId: 'frame-1',
              sessionId: context.sessionId,
              capturedAtMs: 1,
              image: { width: 1280, height: 720, mimeType: 'image/png' },
              nativeDesktop: { width: 1280, height: 720, scaleX: 1, scaleY: 1 },
              coordinateSpace: 'kun-frame-v1' as const
            }
          }
        : {})
    })),
    cursorPosition: vi.fn(async () => ({ x: 10, y: 20 })),
    moveTo: vi.fn(async () => undefined),
    click: vi.fn(async () => undefined),
    drag: vi.fn(async () => undefined),
    scroll: vi.fn(async () => undefined),
    typeText: vi.fn(async () => undefined),
    pressHotkey: vi.fn(async () => undefined),
    wait: vi.fn(async () => undefined)
  }
}

describe('ComputerUseBridgeService', () => {
  it('requires the launch bearer and validates the request contract', async () => {
    const controller = fakeController()
    const service = new ComputerUseBridgeService(controller)
    const launch = await service.start()
    try {
      const unauthorized = await fetch(`${launch.url}/v1/actions`, {
        method: 'POST',
        headers: {
          authorization: 'Bearer wrong-token',
          'content-type': 'application/json'
        },
        body: '{}'
      })
      expect(unauthorized.status).toBe(401)

      const invalid = await fetch(`${launch.url}/v1/actions`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${launch.token}`,
          'content-type': 'application/json'
        },
        body: JSON.stringify({
          contractVersion: 999,
          requestId: randomUUID(),
          operation: 'ready'
        })
      })
      expect(invalid.status).toBe(400)
      expect(controller.ensureReady).not.toHaveBeenCalled()
    } finally {
      await service.stop()
    }
  })

  it('routes authenticated runtime actions through the GUI-owned controller', async () => {
    const controller = fakeController()
    const service = new ComputerUseBridgeService(controller)
    const launch = await service.start()
    const remote = new RemoteHostController(launch.url, launch.token)
    try {
      await expect(remote.ensureReady()).resolves.toEqual({ available: true })
      await expect(remote.screenSize()).resolves.toEqual({ width: 1280, height: 720 })
      await expect(remote.capture({ sessionId: 'session-a' })).resolves.toMatchObject({
        mimeType: 'image/png',
        width: 1280,
        height: 720
      })
      await remote.click(32, 48, 'right', 2, ['Shift'], {
        sessionId: 'session-a',
        frameId: 'frame-1'
      })
      expect(controller.click).toHaveBeenCalledWith(
        32,
        48,
        'right',
        2,
        ['Shift'],
        expect.objectContaining({ sessionId: 'session-a', frameId: 'frame-1' })
      )
    } finally {
      await service.stop()
    }

    await expect(remote.ensureReady()).resolves.toMatchObject({
      available: false,
      reason: expect.stringContaining('initiating GUI computer-use bridge is unavailable')
    })
  })

  it('preserves v1 requests during the bridge v2 migration', async () => {
    const controller = fakeController()
    const service = new ComputerUseBridgeService(controller)
    const launch = await service.start()
    try {
      const response = await fetch(`${launch.url}/v1/actions`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${launch.token}`,
          'content-type': 'application/json'
        },
        body: JSON.stringify({
          contractVersion: 1,
          requestId: randomUUID(),
          operation: 'capture'
        })
      })
      expect(response.status).toBe(200)
      const body = await response.json() as {
        result: { frame?: { sessionId?: string } }
      }
      expect(body.result.frame?.sessionId).toMatch(/^legacy-/)
      const click = await fetch(`${launch.url}/v1/actions`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${launch.token}`,
          'content-type': 'application/json'
        },
        body: JSON.stringify({
          contractVersion: 1,
          requestId: randomUUID(),
          operation: 'click',
          button: 'left',
          count: 1,
          modifiers: []
        })
      })
      expect(click.status).toBe(200)
      expect(controller.click).toHaveBeenCalledWith(
        undefined,
        undefined,
        'left',
        1,
        [],
        expect.objectContaining({ sessionId: body.result.frame?.sessionId })
      )
    } finally {
      await service.stop()
    }
  })

  it('returns a completed request from the journal instead of replaying the side effect', async () => {
    const controller = fakeController()
    const service = new ComputerUseBridgeService(controller)
    const launch = await service.start()
    const requestId = randomUUID()
    const call = () => fetch(`${launch.url}/v1/actions`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${launch.token}`,
        'content-type': 'application/json'
      },
      body: JSON.stringify({
        contractVersion: 2,
        requestId,
        operation: 'type_text',
        sessionId: 'session-a',
        text: 'private text'
      })
    })
    try {
      await new RemoteHostController(launch.url, launch.token).capture({ sessionId: 'session-a' })
      expect((await call()).status).toBe(200)
      expect((await call()).status).toBe(200)
      expect(controller.typeText).toHaveBeenCalledTimes(1)
    } finally {
      await service.stop()
    }
  })

  it('does not reflect its token in successful responses', async () => {
    const service = new ComputerUseBridgeService(fakeController())
    const launch = await service.start()
    try {
      const requestId = randomUUID()
      const response = await fetch(`${launch.url}/v1/actions`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${launch.token}`,
          'content-type': 'application/json'
        },
        body: JSON.stringify({
          contractVersion: COMPUTER_USE_BRIDGE_CONTRACT_VERSION,
          requestId,
          operation: 'cursor_position'
        })
      })
      const text = await response.text()
      expect(response.status).toBe(200)
      expect(text).toContain(requestId)
      expect(text).not.toContain(launch.token)
    } finally {
      await service.stop()
    }
  })
})


describe('computer input after a remote human takeover', () => {
  const ctx = { sessionId: 'turn-a' }
  const stale = { code: 'stale_frame', needsFreshFrame: true }
  const takeover = () => { desktopInputArbiter.acquire('phone'); desktopInputArbiter.release('phone') }
  it('requires a fresh, matching, single-use observation even for implicit clicks, keys and text', async () => {
    const controller = fakeController()
    const bridge = new ComputerUseBridgeService(controller)
    const launch = await bridge.start()
    const remote = new RemoteHostController(launch.url, launch.token)
    try {
      const shot = await remote.capture(ctx)
      const frame = { ...ctx, frameId: shot.frame!.frameId }
      await expect(remote.moveTo(1, 2, { ...ctx, frameId: 'other' })).rejects.toMatchObject(stale)
      await expect(remote.typeText('test', { sessionId: 'other' })).rejects.toMatchObject(stale)
      takeover()
      await expect(remote.click(20, 10, 'left', 1, [], frame)).rejects.toMatchObject(stale)
      await expect(remote.click(undefined, undefined, 'left', 1, [], ctx)).rejects.toMatchObject(stale)
      await expect(remote.pressHotkey('Return', ctx)).rejects.toMatchObject(stale)
      await expect(remote.typeText('test', ctx)).rejects.toMatchObject(stale)
      expect(controller.click).not.toHaveBeenCalled()
      expect(controller.typeText).not.toHaveBeenCalled()
      expect(controller.pressHotkey).not.toHaveBeenCalled()
      await remote.capture(ctx)
      await remote.click(20, 10, 'left', 1, [], ctx)
      await expect(remote.typeText('test', ctx)).rejects.toMatchObject(stale)
      expect(controller.click).toHaveBeenCalledTimes(1)
    } finally { await bridge.stop() }
  })

  it('refuses a capture spanning takeover and never restores the previous observation', async () => {
    const controller = fakeController()
    const capture = controller.capture
    const bridge = new ComputerUseBridgeService(controller)
    const launch = await bridge.start()
    const remote = new RemoteHostController(launch.url, launch.token)
    try {
      await remote.capture(ctx)
      controller.capture = async context => { const result = await capture(context); takeover(); return result }
      await expect(remote.capture(ctx)).rejects.toMatchObject(stale)
      await expect(remote.moveTo(1, 2, ctx)).rejects.toMatchObject(stale)
      desktopInputArbiter.acquire('phone')
      await expect(remote.capture(ctx)).rejects.toThrow()
      expect(capture).toHaveBeenCalledTimes(2)
      expect(controller.moveTo).not.toHaveBeenCalled()
    } finally { desktopInputArbiter.release('phone'); await bridge.stop() }
  })
})
