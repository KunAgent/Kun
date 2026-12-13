import { describe, expect, it, vi } from 'vitest'
import {
  type BrowserUseToolResult
} from '../../../kun/src/contracts/browser-use'
import { ToolOperationJournal } from '../../../kun/src/reliability/operation-journal'
import type { KunBrowserUseSettingsV1 } from '../../shared/app-settings'
import type { BrowserUsePreviewPointer, BrowserUseViewState } from '../../shared/browser-use'
import { BrowserUseManager } from './browser-use-manager'

vi.mock('electron', () => ({
  BrowserWindow: class {},
  WebContentsView: class {}
}))

const settings: KunBrowserUseSettingsV1 = {
  enabled: true,
  mode: 'public',
  approvalMode: 'auto-safe',
  maxTabs: 2,
  maxObservationActionsPerTurn: 30,
  maxInteractionActionsPerTurn: 12,
  maxSnapshotNodes: 250,
  maxSnapshotTextChars: 20_000,
  maxImageDimension: 1280,
  idleTimeoutMs: 300_000
}

const APPROVAL_SIGNING_KEY = 's'.repeat(43)

function expectedTarget(result: BrowserUseToolResult) {
  const snapshot = result.snapshot
  const node = snapshot?.nodes.find((candidate) => candidate.ref)
  if (!snapshot || !node?.ref) {
    throw new Error('test snapshot did not contain an actionable Browser Use target')
  }
  return {
    sessionId: snapshot.sessionId,
    tabId: snapshot.tabId,
    documentGeneration: snapshot.documentGeneration,
    origin: snapshot.origin,
    sanitizedUrl: snapshot.sanitizedUrl,
    role: node.role,
    name: node.name
  }
}

function clickAction(result: BrowserUseToolResult) {
  const target = expectedTarget(result)
  const node = result.snapshot!.nodes.find((candidate) => candidate.ref)!
  return {
    action: 'click' as const,
    ref: node.ref!,
    expectedTarget: target
  }
}

function typeAction(result: BrowserUseToolResult, text: string) {
  const target = expectedTarget(result)
  const node = result.snapshot!.nodes.find((candidate) => candidate.ref)!
  return {
    action: 'type' as const,
    ref: node.ref!,
    expectedTarget: target,
    text
  }
}

function fakeHarness(settingsPatch: Partial<KunBrowserUseSettingsV1> = {}) {
  const effectiveSettings = { ...settings, ...settingsPatch }
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>()
  const debuggerListeners = new Map<string, Array<(...args: unknown[]) => void>>()
  let currentUrl = ''
  let currentZoom = 1
  let currentTitle = 'Example'
  let currentBox = [10, 10, 110, 10, 110, 50, 10, 50]
  let currentTarget = {
    role: 'button',
    name: 'Continue',
    localName: 'button',
    nodeName: 'BUTTON',
    attributes: ['type', 'button']
  }
  let heldCommand: string | undefined
  let heldFunctionNeedle: string | undefined
  let releaseCommand: (() => void) | undefined
  const sendCommand = vi.fn(async (method: string, params?: unknown) => {
    if (
      method === heldCommand &&
      (!heldFunctionNeedle || String((params as { functionDeclaration?: string } | undefined)
        ?.functionDeclaration).includes(heldFunctionNeedle))
    ) {
      heldCommand = undefined
      heldFunctionNeedle = undefined
      await new Promise<void>((resolve) => {
        releaseCommand = resolve
      })
    }
    if (method === 'Accessibility.getFullAXTree') {
      return {
        nodes: [{
          backendDOMNodeId: 7,
          role: { value: currentTarget.role },
          name: { value: currentTarget.name },
          properties: [{ name: 'focusable', value: { value: true } }]
        }]
      }
    }
    if (method === 'Accessibility.getPartialAXTree') {
      return {
        nodes: [{
          backendDOMNodeId: 7,
          role: { value: currentTarget.role },
          name: { value: currentTarget.name }
        }]
      }
    }
    if (method === 'DOM.describeNode') {
      return {
        node: {
          backendNodeId: 7,
          localName: currentTarget.localName,
          nodeName: currentTarget.nodeName,
          attributes: currentTarget.attributes
        }
      }
    }
    if (method === 'DOM.getBoxModel') return { model: { border: currentBox } }
    if (method === 'DOM.resolveNode') return { object: { objectId: 'target-object' } }
    if (method === 'Runtime.callFunctionOn') return { result: { value: true } }
    return {}
  })
  const session = {
    setProxy: vi.fn(async () => undefined),
    setPermissionRequestHandler: vi.fn(),
    setPermissionCheckHandler: vi.fn(),
    setDevicePermissionHandler: vi.fn(),
    on: vi.fn(),
    closeAllConnections: vi.fn(async () => undefined),
    clearCache: vi.fn(async () => undefined),
    clearStorageData: vi.fn(async () => undefined),
    webRequest: { onBeforeRequest: vi.fn() }
  }
  const image = {
    getSize: () => ({ width: 800, height: 600 }),
    resize: () => image,
    toPNG: () => Buffer.from('bounded-image')
  }
  let holdCapture = false
  let releaseCapture: (() => void) | undefined
  const webContents = {
    id: 77,
    session,
    debugger: {
      attach: vi.fn(),
      sendCommand,
      on: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
        debuggerListeners.set(event, [...(debuggerListeners.get(event) ?? []), listener])
      })
    },
    navigationHistory: {
      canGoBack: () => false,
      canGoForward: () => false
    },
    setAudioMuted: vi.fn(),
    setIgnoreMenuShortcuts: vi.fn(),
    setWindowOpenHandler: vi.fn(),
    on: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
      listeners.set(event, [...(listeners.get(event) ?? []), listener])
    }),
    once: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
      listeners.set(event, [...(listeners.get(event) ?? []), listener])
    }),
    loadURL: vi.fn(async (url: string) => {
      currentUrl = url
      for (const listener of listeners.get('did-start-loading') ?? []) listener()
      for (const listener of listeners.get('did-stop-loading') ?? []) listener()
    }),
    stop: vi.fn(),
    getURL: () => currentUrl,
    getZoomFactor: () => currentZoom,
    setZoomFactor: vi.fn((factor: number) => { currentZoom = factor }),
    getTitle: () => currentTitle,
    capturePage: vi.fn(async () => {
      if (holdCapture) {
        holdCapture = false
        await new Promise<void>((resolve) => {
          releaseCapture = resolve
        })
      }
      return image
    }),
    isDestroyed: () => false,
    close: vi.fn()
  }
  const view = {
    webContents,
    setBackgroundColor: vi.fn(),
    setBounds: vi.fn(),
    setVisible: vi.fn(),
    setBorderRadius: vi.fn()
  }
  const children: unknown[] = []
  const window = {
    isDestroyed: () => false,
    getContentBounds: () => ({ x: 0, y: 0, width: 1200, height: 900 }),
    contentView: {
      children,
      addChildView: (child: unknown) => children.push(child),
      removeChildView: (child: unknown) => {
        const index = children.indexOf(child)
        if (index >= 0) children.splice(index, 1)
      }
    },
    webContents: {
      getZoomFactor: () => 1,
      isDestroyed: () => false,
      send: vi.fn<(channel: string, payload: BrowserUseViewState | BrowserUsePreviewPointer) => void>()
    }
  }
  const proxy = {
    start: vi.fn(async () => 'http://127.0.0.1:34567'),
    stop: vi.fn(async () => undefined)
  }
  const states: BrowserUseViewState[] = []
  const manager = new BrowserUseManager({
    settings: () => effectiveSettings,
    createView: () => view as never,
    createProxy: () => proxy as never,
    onState: (state) => states.push(state)
  })
  return {
    manager,
    settings: effectiveSettings,
    states,
    view,
    webContents,
    sendCommand,
    proxy,
    window,
    setBox: (box: number[]) => {
      currentBox = box
    },
    setTarget: (target: typeof currentTarget) => {
      currentTarget = target
    },
    setTitle: (title: string) => {
      currentTitle = title
    },
    emitWebContents: (event: string, ...args: unknown[]) => {
      for (const listener of listeners.get(event) ?? []) listener(...args)
    },
    holdNextCommand: (method: string) => {
      heldCommand = method
    },
    holdNextFunction: (needle: string) => {
      heldCommand = 'Runtime.callFunctionOn'
      heldFunctionNeedle = needle
    },
    finishCommand: () => releaseCommand?.(),
    holdNextCapture: () => {
      holdCapture = true
    },
    finishCapture: () => releaseCapture?.()
  }
}

async function openAuthorized(
  harness: ReturnType<typeof fakeHarness>,
  url = 'https://example.com/start?secret=redacted'
): Promise<void> {
  const pending = harness.manager.execute(
    'thread-1',
    'turn-1',
    { action: 'open', url }
  )
  await vi.waitFor(() => {
    expect(harness.states.at(-1)?.sessionId).toBeTruthy()
  })
  harness.manager.mount(
    'thread-1',
    harness.window as never,
    { x: 10, y: 10, width: 800, height: 600 },
    true
  )
  if (harness.settings.approvalMode === 'always-ask' ||
    harness.settings.mode === 'local-development') {
    await vi.waitFor(() => {
      expect(harness.manager.stateForThread('thread-1').pendingOriginConsent).toBeTruthy()
    })
    const request = harness.manager.stateForThread('thread-1').pendingOriginConsent!
    harness.manager.decideOrigin({
      threadId: 'thread-1',
      requestId: request.id,
      decision: 'allow-once'
    })
  }
  await expect(pending).resolves.toMatchObject({ ok: true, code: 'opened' })
}

describe('BrowserUseManager', () => {
  it('zooms only the isolated page and rejects stale turns or invalid percentages', async () => {
    const h = fakeHarness()
    await openAuthorized(h)
    const beforeBounds = h.view.setBounds.mock.calls.length
    expect(h.manager.setZoom('thread-1', 125, 'turn-1').tabs[0].zoomPercent).toBe(125)
    expect(h.webContents.setZoomFactor).toHaveBeenLastCalledWith(1.25)
    expect(h.states.at(-1)?.tabs[0].zoomPercent).toBe(125)
    expect(h.window.webContents.getZoomFactor()).toBe(1)
    expect(h.view.setBounds).toHaveBeenCalledTimes(beforeBounds)
    h.webContents.setZoomFactor.mockClear()
    expect(() => h.manager.setZoom('thread-1', 100, 'old-turn')).toThrow('turn')
    for (const zoom of [49, 201, 100.5, NaN]) expect(() => h.manager.setZoom('thread-1', zoom, 'turn-1')).toThrow()
    expect(h.webContents.setZoomFactor).not.toHaveBeenCalled()
    h.manager.stop('thread-1', 'turn-1')
    expect(() => h.manager.setZoom('thread-1', 100, 'turn-1')).toThrow()
  })

  it('scales the page proportionally for frameless picture-in-picture bounds while preserving user zoom', async () => {
    const h = fakeHarness()
    await openAuthorized(h)
    const pip320 = h.manager.mount('thread-1', h.window as never, { x: 10, y: 20, width: 320, height: 200 }, true, true, 'turn-1', 12, 1280)
    expect(h.view.setBorderRadius).toHaveBeenLastCalledWith(12)
    expect(h.webContents.setZoomFactor).toHaveBeenLastCalledWith(0.25)
    expect(pip320.tabs[0].zoomPercent).toBe(100)

    h.manager.mount('thread-1', h.window as never, { x: 10, y: 20, width: 640, height: 400 }, true, true, 'turn-1', 12, 1280)
    expect(h.webContents.setZoomFactor).toHaveBeenLastCalledWith(0.5)

    const zoomed = h.manager.setZoom('thread-1', 125, 'turn-1')
    expect(zoomed.tabs[0].zoomPercent).toBe(125)
    expect(h.webContents.setZoomFactor).toHaveBeenLastCalledWith(0.625)

    const docked = h.manager.mount('thread-1', h.window as never, { x: 0, y: 0, width: 700, height: 600 }, true, true, 'turn-1', 0)
    expect(h.view.setBorderRadius).toHaveBeenLastCalledWith(0)
    expect(h.webContents.setZoomFactor).toHaveBeenLastCalledWith(1.25)
    expect(docked.tabs[0].zoomPercent).toBe(125)
  })

  it('re-applies fit and restored zoom across navigation commits, dom-ready, and view reveal', async () => {
    const h = fakeHarness({ approvalMode: 'always-ask' })
    let committed = false
    let hostZoom = 1
    let viewVisible = false
    h.webContents.getZoomFactor = () => hostZoom
    h.webContents.setZoomFactor.mockImplementation((factor: number) => {
      if (committed) hostZoom = factor
    })
    ;(h.view as { getVisible?: () => boolean }).getVisible = () => viewVisible
    h.view.setVisible.mockImplementation((visible: boolean) => {
      viewVisible = visible
    })

    const pending = h.manager.execute('thread-1', 'turn-1', { action: 'open', url: 'https://github.com/getpaseo/paseo' })
    await vi.waitFor(() => {
      expect(h.states.at(-1)?.sessionId).toBeTruthy()
    })
    h.manager.mount('thread-1', h.window as never, { x: 10, y: 20, width: 320, height: 200 }, true, true, 'turn-1', 12, 1280)
    await vi.waitFor(() => {
      expect(h.manager.stateForThread('thread-1').pendingOriginConsent).toBeTruthy()
    })
    const consent = h.manager.stateForThread('thread-1').pendingOriginConsent!
    h.manager.decideOrigin({ threadId: 'thread-1', requestId: consent.id, decision: 'allow-once' })
    await expect(pending).resolves.toMatchObject({ ok: true, code: 'opened' })
    // Pre-navigation setZoomFactor calls are ignored by Chromium before commit.
    expect(hostZoom).toBe(1)

    h.webContents.setZoomFactor.mockClear()
    committed = true
    hostZoom = 1
    h.emitWebContents('did-navigate')
    expect(hostZoom).toBe(0.25)
    expect(h.webContents.setZoomFactor).toHaveBeenCalledTimes(1)

    // dom-ready force-pushes the zoom factor even when getZoomFactor already matches.
    h.emitWebContents('dom-ready')
    expect(h.webContents.setZoomFactor).toHaveBeenCalledTimes(2)
    expect(h.webContents.setZoomFactor).toHaveBeenLastCalledWith(0.25)

    // Cross-host navigation resets host zoom to 1; manager restores active fit zoom after resize.
    h.manager.mount('thread-1', h.window as never, { x: 10, y: 20, width: 640, height: 400 }, true, true, 'turn-1', 12, 1280)
    hostZoom = 1
    h.emitWebContents('did-navigate')
    expect(hostZoom).toBe(0.5)

    // did-finish-load corrects host zoom drift without repeating an already-synced zoom call.
    h.webContents.setZoomFactor.mockClear()
    h.emitWebContents('did-finish-load')
    expect(h.webContents.setZoomFactor).not.toHaveBeenCalled()
    hostZoom = 1
    h.emitWebContents('did-finish-load')
    expect(hostZoom).toBe(0.5)

    // Transient zero-width PiP mount must not overwrite zoom with 100%.
    h.webContents.setZoomFactor.mockClear()
    h.manager.mount('thread-1', h.window as never, { x: 10, y: 20, width: 0, height: 0 }, false, true, 'turn-1', 12, 1280)
    expect(h.webContents.setZoomFactor).not.toHaveBeenCalled()

    // Re-showing the hidden view force-syncs effective zoom once visible bounds return.
    h.manager.mount('thread-1', h.window as never, { x: 10, y: 20, width: 640, height: 400 }, true, true, 'turn-1', 12, 1280)
    expect(h.webContents.setZoomFactor).toHaveBeenLastCalledWith(0.5)

    // After docking back without fitWidth, navigating to an origin with stale PiP zoom restores 100%.
    h.manager.mount('thread-1', h.window as never, { x: 0, y: 0, width: 700, height: 600 }, true, true, 'turn-1', 0)
    expect(hostZoom).toBe(1)
    hostZoom = 0.25
    h.emitWebContents('did-navigate')
    expect(hostZoom).toBe(1)

    // Explicit user zoom also survives cross-host navigation while docked.
    h.manager.setZoom('thread-1', 125, 'turn-1')
    expect(hostZoom).toBe(1.25)
    hostZoom = 1
    h.emitWebContents('did-navigate')
    expect(hostZoom).toBe(1.25)
  })

  it('cancels a pending decision when the owning supervision surface is hidden', async () => {
    const harness = fakeHarness({ approvalMode: 'always-ask' })
    await openAuthorized(harness)
    const snapshot = await harness.manager.execute('thread-1', 'turn-1', { action: 'snapshot' })
    const pending = harness.manager.execute(
      'thread-1',
      'turn-1',
      clickAction(snapshot)
    )
    await vi.waitFor(() => {
      expect(harness.manager.stateForThread('thread-1').pendingActionConsent).toBeTruthy()
    })

    harness.manager.mount(
      'thread-1',
      harness.window as never,
      { x: 10, y: 10, width: 800, height: 600 },
      false,
      false
    )

    await expect(pending).resolves.toMatchObject({ ok: false, code: 'consent_cancelled' })
    expect(harness.sendCommand).not.toHaveBeenCalledWith(
      'Input.dispatchMouseEvent',
      expect.anything()
    )
  })

  it('relays only blocked guest input from the mounted agent preview, stopping on Escape or docking', async () => {
    const harness = fakeHarness()
    await openAuthorized(harness)
    const bounds = { x: 10, y: 10, width: 400, height: 300 }
    const pointers = () => harness.window.webContents.send.mock.calls
      .filter(([channel]) => channel === 'browser-use:preview-pointer')
      .map(([, payload]) => payload as BrowserUsePreviewPointer)
    const down = () => {
      const event = { preventDefault: vi.fn() }
      harness.emitWebContents('before-mouse-event', event, {
        type: 'mouseDown', button: 'left', globalX: 30, globalY: 50
      })
      return event.preventDefault
    }
    expect(down()).toHaveBeenCalledOnce()
    expect(pointers()).toEqual([])
    harness.manager.mount('thread-1', harness.window as never, bounds, true, true, 'turn-1', 0, 1280)
    expect(down()).toHaveBeenCalledOnce()
    harness.emitWebContents('before-input-event', { preventDefault: vi.fn() }, { type: 'keyDown', key: 'Escape' })
    expect(pointers().map(({ type }) => type)).toEqual(['enter', 'down', 'cancel'])
    expect(pointers()[1]).toMatchObject({ threadId: 'thread-1', turnId: 'turn-1', x: 30, y: 50 })
    harness.holdNextCommand('Input.dispatchMouseEvent')
    const scroll = harness.manager.execute('thread-1', 'turn-1', { action: 'scroll', direction: 'down', amount: 240 })
    await vi.waitFor(() => expect(harness.sendCommand).toHaveBeenCalledWith(
      'Input.dispatchMouseEvent', expect.objectContaining({ type: 'mouseWheel' })
    ))
    try {
      expect(down()).not.toHaveBeenCalled()
      expect(pointers().map(({ type }) => type)).toEqual(['enter', 'down', 'cancel'])
    } finally {
      harness.finishCommand()
      await scroll
    }
    harness.manager.mount('thread-1', harness.window as never, bounds, true)
    expect(down()).toHaveBeenCalledOnce()
    expect(pointers().map(({ type }) => type)).toEqual(['enter', 'down', 'cancel', 'leave'])
    await harness.manager.clear('thread-1')
  })

  it('revokes refs during manual takeover and destroys temporary session state', async () => {
    const harness = fakeHarness()
    await openAuthorized(harness)
    const blockedMouse = { preventDefault: vi.fn() }
    harness.emitWebContents('before-mouse-event', blockedMouse)
    expect(blockedMouse.preventDefault).toHaveBeenCalledOnce()

    const snapshot = await harness.manager.execute('thread-1', 'turn-1', { action: 'snapshot' })
    const click = clickAction(snapshot)
    harness.manager.setControlOwner('thread-1', 'manual')
    const manualMouse = { preventDefault: vi.fn() }
    harness.emitWebContents('before-mouse-event', manualMouse)
    expect(manualMouse.preventDefault).not.toHaveBeenCalled()
    await expect(harness.manager.execute(
      'thread-1',
      'turn-1',
      click
    )).resolves.toMatchObject({ ok: false, code: 'manual_control_active' })

    harness.manager.setControlOwner('thread-1', 'agent')
    await expect(harness.manager.execute(
      'thread-1',
      'turn-1',
      click
    )).resolves.toMatchObject({ ok: false, code: 'stale_reference' })

    await expect(harness.manager.clear('thread-1')).resolves.toBe(true)
    expect(harness.webContents.close).toHaveBeenCalledOnce()
    expect(harness.proxy.stop).toHaveBeenCalledOnce()
    const closedState = harness.manager.stateForThread('thread-1')
    expect(closedState.lifecycle).toBe('closed')
    expect(closedState).not.toHaveProperty('sessionId')
  })

  it('returns manual control to the agent when the floating preview closes', async () => {
    const harness = fakeHarness()
    await openAuthorized(harness)
    harness.manager.setControlOwner('thread-1', 'manual')

    harness.manager.mount(
      'thread-1',
      harness.window as never,
      { x: 10, y: 10, width: 420, height: 640 },
      false,
      false
    )

    expect(harness.manager.stateForThread('thread-1')).toMatchObject({
      visible: false,
      controlOwner: 'agent',
      lifecycle: 'ready'
    })
    expect(harness.webContents.setIgnoreMenuShortcuts).toHaveBeenLastCalledWith(true)
  })

  it('keeps Stop fail-closed until the user clears the session', async () => {
    const harness = fakeHarness()
    await openAuthorized(harness)
    expect(harness.manager.stop('thread-1').lifecycle).toBe('stopped')
    await expect(harness.manager.execute('thread-1', 'turn-2', { action: 'snapshot' }))
      .resolves.toMatchObject({ ok: false, code: 'session_stopped' })
    await expect(harness.manager.execute('thread-1', 'turn-2', {
      action: 'open',
      url: 'https://example.com/again'
    })).resolves.toMatchObject({ ok: false, code: 'session_stopped' })
    await expect(harness.manager.clear('thread-1')).resolves.toBe(true)
  })

  it('fails closed when the concurrent session cap is reached', async () => {
    const harness = fakeHarness()
    for (let index = 0; index < 4; index += 1) {
      await expect(harness.manager.execute(
        `thread-${index}`,
        `turn-${index}`,
        { action: 'open', url: `https://example.com/${index}` }
      )).resolves.toMatchObject({ ok: true, code: 'opened' })
    }
    await expect(harness.manager.execute(
      'thread-over-limit',
      'turn-over-limit',
      { action: 'open', url: 'https://example.com/limit' }
    )).resolves.toMatchObject({ ok: false, code: 'session_limit_reached' })
  })

  it('creates explicit new tabs up to maxTabs and leaves existing tabs intact at the cap', async () => {
    const harness = fakeHarness({ maxTabs: 2 })
    await openAuthorized(harness)
    await expect(harness.manager.execute(
      'thread-1',
      'turn-2',
      { action: 'open', url: 'https://example.com/second', newTab: true }
    )).resolves.toMatchObject({ ok: true, code: 'opened' })
    expect(harness.manager.stateForThread('thread-1').tabs).toHaveLength(2)

    await expect(harness.manager.execute(
      'thread-1',
      'turn-3',
      { action: 'open', url: 'https://example.com/third', newTab: true }
    )).resolves.toMatchObject({ ok: false, code: 'tab_limit_reached' })
    expect(harness.manager.stateForThread('thread-1').tabs).toHaveLength(2)
  })

  it('does not repopulate refs or audit snapshot success after Stop', async () => {
    const harness = fakeHarness()
    await openAuthorized(harness)
    harness.holdNextCommand('DOM.getBoxModel')
    const pending = harness.manager.execute('thread-1', 'turn-2', { action: 'snapshot' })
    await vi.waitFor(() => {
      expect(harness.sendCommand).toHaveBeenCalledWith('DOM.getBoxModel', expect.anything())
    })

    harness.manager.stop('thread-1')
    harness.finishCommand()
    await expect(pending).resolves.toMatchObject({ ok: false, code: 'aborted' })
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(harness.manager.auditSnapshot()).not.toContainEqual(expect.objectContaining({
      category: 'execution',
      action: 'snapshot',
      outcome: 'success'
    }))
  })

  it('aborts a held screenshot and a queued tab close without late tab mutation', async () => {
    const harness = fakeHarness()
    await openAuthorized(harness)
    const tabId = harness.manager.stateForThread('thread-1').activeTabId!
    harness.holdNextCapture()
    const screenshot = harness.manager.execute('thread-1', 'turn-2', { action: 'screenshot' })
    await vi.waitFor(() => expect(harness.webContents.capturePage).toHaveBeenCalled())
    const closeTab = harness.manager.execute('thread-1', 'turn-2', {
      action: 'tabs',
      operation: 'close',
      tabId
    })

    harness.manager.stop('thread-1')
    harness.finishCapture()
    await expect(screenshot).resolves.toMatchObject({ ok: false, code: 'aborted' })
    await expect(closeTab).resolves.toMatchObject({ ok: false, code: 'aborted' })
    expect(harness.manager.stateForThread('thread-1').tabs).toHaveLength(1)
    expect(harness.webContents.close).not.toHaveBeenCalled()
  })

  it('clear cancels queued operations so none can revive the removed session', async () => {
    const harness = fakeHarness()
    await openAuthorized(harness)
    harness.holdNextCapture()
    const screenshot = harness.manager.execute('thread-1', 'turn-2', { action: 'screenshot' })
    await vi.waitFor(() => expect(harness.webContents.capturePage).toHaveBeenCalled())
    const queuedScroll = harness.manager.execute('thread-1', 'turn-2', {
      action: 'scroll',
      direction: 'down',
      amount: 120
    })

    const clearing = harness.manager.clear('thread-1')
    harness.finishCapture()
    await expect(screenshot).resolves.toMatchObject({ ok: false, code: 'aborted' })
    await expect(queuedScroll).resolves.toMatchObject({ ok: false, code: 'aborted' })
    await expect(clearing).resolves.toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(harness.sendCommand).not.toHaveBeenCalledWith(
      'Input.dispatchMouseEvent',
      expect.objectContaining({ type: 'mouseWheel' })
    )
    expect(harness.manager.stateForThread('thread-1').lifecycle).toBe('closed')
  })

  it('returns aborted when Stop interrupts an in-flight scroll command', async () => {
    const harness = fakeHarness()
    await openAuthorized(harness)
    harness.holdNextCommand('Input.dispatchMouseEvent')
    const pending = harness.manager.execute('thread-1', 'turn-2', {
      action: 'scroll',
      direction: 'down',
      amount: 240
    })
    await vi.waitFor(() => {
      expect(harness.sendCommand).toHaveBeenCalledWith(
        'Input.dispatchMouseEvent',
        expect.objectContaining({ type: 'mouseWheel' })
      )
    })

    harness.manager.stop('thread-1')
    harness.finishCommand()
    await expect(pending).resolves.toMatchObject({ ok: false, code: 'aborted' })
  })

  it('does not insert text when Stop interrupts editable-target focus', async () => {
    const harness = fakeHarness({ approvalMode: 'always-ask' })
    harness.setTarget({
      role: 'textbox',
      name: 'Search',
      localName: 'input',
      nodeName: 'INPUT',
      attributes: ['type', 'search']
    })
    await openAuthorized(harness)
    const snapshot = await harness.manager.execute('thread-1', 'turn-1', { action: 'snapshot' })
    const pending = harness.manager.execute(
      'thread-1',
      'turn-2',
      typeAction(snapshot, 'must-not-be-inserted')
    )
    await vi.waitFor(() => {
      expect(harness.manager.stateForThread('thread-1').pendingActionConsent).toBeTruthy()
    })
    harness.holdNextFunction('textTypes')
    const request = harness.manager.stateForThread('thread-1').pendingActionConsent!
    harness.manager.decideAction({
      threadId: 'thread-1',
      requestId: request.id,
      decision: 'allow-once'
    })
    await vi.waitFor(() => {
      expect(harness.sendCommand).toHaveBeenCalledWith(
        'Runtime.callFunctionOn',
        expect.objectContaining({ functionDeclaration: expect.stringContaining('textTypes') })
      )
    })

    harness.manager.stop('thread-1')
    harness.finishCommand()
    await expect(pending).resolves.toMatchObject({ ok: false, code: 'aborted' })
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(harness.sendCommand).not.toHaveBeenCalledWith('Input.dispatchMouseEvent', expect.anything())
    expect(harness.sendCommand).not.toHaveBeenCalledWith('Input.insertText', expect.anything())
    expect(harness.manager.auditSnapshot()).not.toContainEqual(expect.objectContaining({
      category: 'execution',
      action: 'type',
      outcome: 'success'
    }))
  })

  it('does not dispatch a late mouse release when Stop interrupts a click', async () => {
    const harness = fakeHarness({ approvalMode: 'always-ask' })
    await openAuthorized(harness)
    const snapshot = await harness.manager.execute('thread-1', 'turn-1', { action: 'snapshot' })
    const pending = harness.manager.execute('thread-1', 'turn-2', clickAction(snapshot))
    await vi.waitFor(() => {
      expect(harness.manager.stateForThread('thread-1').pendingActionConsent).toBeTruthy()
    })
    harness.holdNextCommand('Input.dispatchMouseEvent')
    const request = harness.manager.stateForThread('thread-1').pendingActionConsent!
    harness.manager.decideAction({
      threadId: 'thread-1',
      requestId: request.id,
      decision: 'allow-once'
    })
    await vi.waitFor(() => {
      expect(harness.sendCommand).toHaveBeenCalledWith(
        'Input.dispatchMouseEvent',
        expect.objectContaining({ type: 'mousePressed' })
      )
    })

    harness.manager.stop('thread-1')
    harness.finishCommand()
    await expect(pending).resolves.toMatchObject({ ok: false, code: 'aborted' })
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(harness.sendCommand).not.toHaveBeenCalledWith(
      'Input.dispatchMouseEvent',
      expect.objectContaining({ type: 'mouseReleased' })
    )
    expect(harness.manager.auditSnapshot()).not.toContainEqual(expect.objectContaining({
      category: 'execution',
      action: 'click',
      outcome: 'success'
    }))
  })
})
