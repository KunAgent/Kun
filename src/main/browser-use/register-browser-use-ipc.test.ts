import { describe, expect, it, vi } from 'vitest'

vi.mock('../main-window', () => ({
  trustedWorkbenchRendererUrl: () => 'http://127.0.0.1:5173/index.html'
}))

import { registerBrowserUseIpc } from './register-browser-use-ipc'

vi.mock('electron', () => ({
  BrowserWindow: class {}
}))

function harness() {
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const ipcMain = {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      handlers.set(channel, handler)
    }),
    removeHandler: vi.fn((channel: string) => handlers.delete(channel))
  }
  const mainFrame = {
    processId: 7,
    routingId: 9,
    url: 'http://127.0.0.1:5173/index.html'
  }
  const window = {
    isDestroyed: () => false,
    webContents: {
      id: 42,
      mainFrame
    }
  }
  let bound = false
  const manager = {
    stateForThread: vi.fn(() => ({ lifecycle: 'closed' })),
    mount: vi.fn(() => {
      bound = true
      return { lifecycle: 'ready' }
    }),
    isBoundToWindow: vi.fn((_threadId: string, candidate: unknown) =>
      bound && candidate === window
    ),
    decideOrigin: vi.fn(() => ({ lifecycle: 'ready' })),
    decideAction: vi.fn(() => ({ lifecycle: 'ready' })),
    setControlOwner: vi.fn(() => ({ lifecycle: 'manual-control' })),
    navigate: vi.fn(() => ({ lifecycle: 'ready' })),
    setZoom: vi.fn(() => ({ lifecycle: 'ready' })),
    stop: vi.fn(() => ({ lifecycle: 'stopped' })),
    clear: vi.fn(async () => true)
  }
  const dispose = registerBrowserUseIpc({
    ipcMain: ipcMain as never,
    manager: manager as never,
    getMainWindow: () => window as never
  })
  const event = {
    sender: { id: 42 },
    senderFrame: mainFrame
  }
  return { handlers, ipcMain, manager, window, event, dispose }
}

describe('registerBrowserUseIpc', () => {
  it('rejects forged renderer frames before reading Browser Use state', () => {
    const h = harness()
    const handler = h.handlers.get('browser-use:state:get')!
    expect(() => handler({
      sender: { id: 999 },
      senderFrame: {
        processId: 7,
        routingId: 9,
        url: 'http://127.0.0.1:5173/index.html'
      }
    }, { threadId: 'thread-1' })).toThrow('trusted workbench')
    expect(() => handler({
      sender: { id: 42 },
      senderFrame: {
        processId: 7,
        routingId: 9,
        url: 'https://example.com'
      }
    }, { threadId: 'thread-1' })).toThrow('trusted workbench')
    expect(h.manager.stateForThread).not.toHaveBeenCalled()
  })

  it('strictly validates mount payload and binds the session to the trusted window', () => {
    const h = harness()
    const mount = h.handlers.get('browser-use:mount')!
    expect(() => mount(h.event, {
      threadId: 'thread-1',
      visible: true,
      supervisionActive: true,
      bounds: { x: 0, y: 0, width: 800, height: 600 },
      genericWebContentsId: 123
    })).toThrow()
    expect(mount(h.event, {
      threadId: 'thread-1',
      visible: true,
      supervisionActive: true,
      cornerRadius: 12,
      bounds: { x: 0, y: 0, width: 800, height: 600 }
    })).toEqual({ lifecycle: 'ready' })
    expect(h.manager.mount).toHaveBeenCalledWith(
      'thread-1',
      h.window,
      { x: 0, y: 0, width: 800, height: 600 },
      true,
      true,
      undefined,
      12
    )
    expect(mount(h.event, {
      threadId: 'thread-1',
      visible: true,
      supervisionActive: true,
      cornerRadius: 12,
      fitWidth: 1280,
      bounds: { x: 0, y: 0, width: 320, height: 200 }
    })).toEqual({ lifecycle: 'ready' })
    expect(h.manager.mount).toHaveBeenLastCalledWith(
      'thread-1',
      h.window,
      { x: 0, y: 0, width: 320, height: 200 },
      true,
      true,
      undefined,
      12,
      1280
    )
    expect(() => mount(h.event, {
      threadId: 'thread-1',
      visible: true,
      supervisionActive: true,
      fitWidth: 100,
      bounds: { x: 0, y: 0, width: 320, height: 200 }
    })).toThrow()
  })

  it('does not accept a consent decision before the exact session/window binding exists', () => {
    const h = harness()
    const decide = h.handlers.get('browser-use:action:decide')!
    expect(() => decide(h.event, {
      threadId: 'thread-1',
      requestId: 'request-identifier-1234',
      decision: 'allow-once'
    })).toThrow('not bound')
    expect(h.manager.decideAction).not.toHaveBeenCalled()
  })

  it('requires a trusted, bound renderer and a strict bounded zoom payload', () => {
    const h = harness(), zoom = h.handlers.get('browser-use:zoom')!
    const input = { threadId: 'thread-1', expectedTurnId: 'turn-1', zoomPercent: 125 }
    expect(() => zoom({ ...h.event, sender: { id: 99 } }, input)).toThrow('trusted workbench')
    expect(() => zoom(h.event, input)).toThrow('not bound')
    h.handlers.get('browser-use:mount')!(h.event, {
      threadId: 'thread-1', visible: true, supervisionActive: true,
      bounds: { x: 0, y: 0, width: 640, height: 400 }
    })
    for (const percent of [49, 201, 125.5, Infinity]) {
      expect(() => zoom(h.event, { ...input, zoomPercent: percent })).toThrow()
    }
    expect(() => zoom(h.event, { ...input, webContentsId: 77 })).toThrow()
    expect(h.manager.setZoom).not.toHaveBeenCalled()
    zoom(h.event, input)
    expect(h.manager.setZoom).toHaveBeenCalledWith('thread-1', 125, 'turn-1')
  })

  it('offers only allow-once/deny and removes every handler on dispose', () => {
    const h = harness()
    h.handlers.get('browser-use:mount')!(h.event, {
      threadId: 'thread-1',
      visible: true,
      supervisionActive: true,
      bounds: { x: 0, y: 0, width: 800, height: 600 }
    })
    const decide = h.handlers.get('browser-use:action:decide')!
    expect(() => decide(h.event, {
      threadId: 'thread-1',
      requestId: 'request-identifier-1234',
      decision: 'always'
    })).toThrow()
    expect(decide(h.event, {
      threadId: 'thread-1',
      requestId: 'request-identifier-1234',
      decision: 'deny'
    })).toEqual({ lifecycle: 'ready' })

    h.dispose()
    expect(h.handlers.size).toBe(0)
  })
})

it('forwards exact expected turn identity on every browser read and mutation', async () => {
  const h = harness(), identity = { threadId: 'thread-1', expectedTurnId: 'turn-current' }
  const invoke = (channel: string, input: unknown) => h.handlers.get('browser-use:' + channel)!(h.event, input)
  invoke('state:get', identity)
  expect(h.manager.stateForThread).toHaveBeenLastCalledWith('thread-1', 'turn-current')
  invoke('mount', { ...identity, visible: true, supervisionActive: true, bounds: { x: 0, y: 0, width: 400, height: 300 } })
  expect(h.manager.mount).toHaveBeenLastCalledWith('thread-1', h.window, { x: 0, y: 0, width: 400, height: 300 }, true, true, 'turn-current', undefined)
  invoke('control', { ...identity, controlOwner: 'manual' })
  expect(h.manager.setControlOwner).toHaveBeenLastCalledWith('thread-1', 'manual', 'turn-current')
  invoke('navigate', { ...identity, command: 'back' })
  expect(h.manager.navigate).toHaveBeenLastCalledWith('thread-1', 'back', 'turn-current')
  const decision = { ...identity, requestId: 'consent-request-identifier', decision: 'deny' }
  invoke('origin:decide', decision)
  invoke('action:decide', decision)
  expect(h.manager.decideOrigin).toHaveBeenLastCalledWith(decision)
  expect(h.manager.decideAction).toHaveBeenLastCalledWith(decision)
  invoke('stop', identity)
  expect(h.manager.stop).toHaveBeenLastCalledWith('thread-1', 'turn-current')
  await invoke('clear', identity)
  expect(h.manager.clear).toHaveBeenLastCalledWith('thread-1', 'cleared', 'turn-current')
})
