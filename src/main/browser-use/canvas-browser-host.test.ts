import { randomUUID } from 'node:crypto'
import { dirname } from 'node:path'
import type { BrowserWindow, WebContents } from 'electron'
import { afterEach, expect, it, vi } from 'vitest'
import { BROWSER_USE_BRIDGE_CONTRACT_VERSION, type BrowserUseBridgeRequest } from '../../../kun/src/contracts/browser-use.js'
import type { KunBrowserUseSettingsV1 } from '../../shared/app-settings'
import type { CanvasBrowserState } from '../../shared/canvas-browser'
import { CanvasBrowserHost } from './canvas-browser-host'
import { canvasWorktree, type CanvasGuest } from './canvas-guests'
import type { CanvasSample } from './canvas-document'

vi.mock('electron', () => ({ BrowserWindow: class {}, WebContentsView: class {}, session: {} }))
const settings: KunBrowserUseSettingsV1 = {
  enabled: true, mode: 'public', approvalMode: 'auto-safe', maxTabs: 2,
  maxObservationActionsPerTurn: 12, maxInteractionActionsPerTurn: 3,
  maxSnapshotNodes: 100, maxSnapshotTextChars: 2000, maxImageDimension: 1280, idleTimeoutMs: 300_000
}
const cleanup: CanvasBrowserHost[] = []
afterEach(() => {
  for (const host of cleanup.splice(0)) host.setReady(false)
  vi.useRealTimers(); vi.restoreAllMocks()
})

async function fixture() {
  const events: CanvasBrowserState[] = [], audit = vi.fn()
  const host = new CanvasBrowserHost(() => settings, audit)
  cleanup.push(host)
  host.setReady(true)
  const root = process.cwd(), origin = 'https://example.test', worktree = await canvasWorktree(root)
  const owner = { isDestroyed: () => false, isFocused: () => true, isMinimized: () => false, isVisible: () => true,
    webContents: { isDestroyed: () => false, send: (_channel: string, event: CanvasBrowserState) => events.push(event) }
  } as unknown as BrowserWindow
  const execute = vi.fn(async () => true)
  const entry = (card: string) => {
    const session = {}
    const guest = { isDestroyed: () => false, hostWebContents: owner.webContents, isLoadingMainFrame: () => false,
      getURL: () => `${origin}/do-not-share`, session, executeJavaScriptInIsolatedWorld: execute } as unknown as WebContents
    return { card, instance: randomUUID(), origin, session, owner, root, worktree, generation: 1, guest,
      policy: JSON.stringify(settings) } as CanvasGuest
  }
  const a = entry('page-a'), b = entry('page-b')
  vi.spyOn(host.guests, 'get').mockImplementation(id => [a, b].find(page => page.instance === id))
  let revision = 'v1'
  vi.spyOn(host.guests, 'sample').mockImplementation(async (page, generation): Promise<CanvasSample> => {
    host.guests.current(page, generation)
    return { version: revision, indices: [1], page: { origin, generation, revision, capture: randomUUID(), width: 500, height: 300,
      truncated: false, selection: 'review only', nodes: [{ name: 'Show more', role: 'button', canClick: true, disabled: false,
        rect: { x: 12, y: 44, width: 80, height: 25 } }] } }
  })
  async function reserve(page: CanvasGuest, threadId: string) {
    const inspected = await host.command(owner, { op: 'inspect', instance: page.instance })
    if (!inspected.ok || !inspected.page) throw new Error('no inspection')
    return host.command(owner, { op: 'reserve', root, card: page.card, threadId, receiver: 'agent-' + threadId,
      instance: page.instance, capture: inspected.page.capture, packet: randomUUID() })
  }
  const initial = await reserve(a, 'alpha')
  if (!initial.ok || !initial.request) throw new Error('no reservation')
  const clientRequestId = initial.request
  const request = (phase: 'bind' | 'action' | 'release', callId?: string): BrowserUseBridgeRequest => ({
    contractVersion: BROWSER_USE_BRIDGE_CONTRACT_VERSION, requestId: randomUUID(), threadId: 'alpha', turnId: 'turn-1',
    action: { action: 'snapshot' }, canvas: { phase, clientRequestId, workspace: root, callId }
  })
  const run = (input: BrowserUseBridgeRequest, signal = new AbortController().signal) => host.execute(input, signal)
  async function scroll() {
    expect((await run(request('bind'))).code).toBe('bound')
    expect((await run(request('action', 'look'))).code).toBe('snapshot')
    const pending = run({ ...request('action', 'scroll'), action: { action: 'scroll', direction: 'down', amount: 40 } })
    await vi.waitFor(() => expect(events.at(-1)?.phase).toBe('confirm'))
    const decide = (allow: boolean) => host.command(owner, { op: 'decide', request: clientRequestId, instance: a.instance,
      decision: events.find(e => e.approval)!.approval!.decision, allow })
    return { pending, decide }
  }
  return { host, owner, a, b, reserve, request, run, scroll, events, execute, audit, change: () => { revision = 'v2' } }
}

it('locks both the guest and thread before binding, without affecting another guest on the same URL', async () => {
  const { host, owner, a, b, reserve, request, run } = await fixture()
  expect(await host.command({} as BrowserWindow, { op: 'inspect', instance: a.instance })).toMatchObject({ ok: false })
  expect(await reserve(a, 'beta')).toMatchObject({ ok: false, reason: 'busy' })
  expect(await reserve(b, 'alpha')).toMatchObject({ ok: false, reason: 'busy' })
  expect(await reserve(b, 'beta')).toMatchObject({ ok: true })
  expect((await run({ ...request('bind'), threadId: 'beta' })).code).toBe('target_expired')
  expect((await run(request('action', 'before-bind'))).code).toBe('target_expired')
  expect((await run(request('bind'))).code).toBe('bound')
  expect((await run(request('bind'))).code).toBe('target_expired')
  expect((await run({ ...request('release'), turnId: 'turn-2' })).code).toBe('target_expired')
  const result = await run(request('action', 'read'))
  expect(result.snapshot?.nodes[0].ref).toBeTruthy()
  expect(JSON.stringify(result)).not.toMatch(/do-not-share|review only|page-a/)
  expect(JSON.stringify(result)).not.toContain(a.instance)
  expect((await run(request('action', 'read'))).code).toBe('target_expired')
  expect((await run(request('release'))).code).toBe('released')
  expect((await run(request('action', 'again'))).code).toBe('target_expired')
  expect(await host.command(owner, { op: 'revoke', instance: b.instance, request: request('bind').canvas!.clientRequestId })).toMatchObject({ ok: false })
  expect(await reserve(a, 'alpha')).toMatchObject({ ok: true })
})

it('checks worktree identity at binding and cannot re-admit a rejected reservation', async () => {
  const { request, run, events } = await fixture()
  const wrong = request('bind')
  wrong.canvas!.workspace = dirname(process.cwd())
  expect((await run(wrong)).code).toBe('target_expired')
  expect((await run(request('bind'))).code).toBe('target_expired')
  expect(events.at(-1)?.phase).toBe('ended')
})

it('rechecks the reviewed revision at bind and before accepting an action', async () => {
  const first = await fixture()
  first.change()
  expect((await first.run(first.request('bind'))).code).toBe('target_expired')
  const second = await fixture()
  const { pending, decide } = await second.scroll()
  second.change()
  expect(await decide(true)).toMatchObject({ ok: true })
  expect((await pending).code).toBe('target_changed')
  expect(second.execute).not.toHaveBeenCalled()
  expect(await decide(true)).toMatchObject({ ok: false })
})

it('expires after 60s even when the ordinary browser has a longer timeout', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  const { request, run, events } = await fixture()
  expect((await run(request('bind'))).code).toBe('bound')
  vi.advanceTimersByTime(60_000)
  expect(events.at(-1)).toMatchObject({ phase: 'ended', code: 'expired' })
  expect((await run(request('action', 'late'))).code).toBe('target_expired')
})

it.each(['manual_control', 'navigation', 'bridge_stopped', 'denied'])('cancels pending consent on %s without replay', async reason => {
  const { scroll, a, host, events, execute } = await fixture()
  const { pending, decide } = await scroll()
  if (reason === 'denied') await decide(false)
  else if (reason === 'bridge_stopped') host.setReady(false)
  else host.guests.revoke(a, reason)
  expect((await pending).code).toBe(reason === 'denied' ? 'action_denied' : 'target_expired')
  expect(await decide(true)).toMatchObject({ ok: false })
  expect(events.at(-1)).toMatchObject({ phase: 'ended', code: reason })
  expect(execute).not.toHaveBeenCalled()
})

it('reports an unknown outcome on interruption after dispatch, and never replays the action', async () => {
  const { host, scroll, a, events, execute, run, request, audit } = await fixture()
  execute.mockImplementationOnce(async () => { host.guests.revoke(a, 'closed'); return true })
  const { pending, decide } = await scroll()
  await decide(true)
  expect((await pending).code).toBe('result_unknown')
  expect(events.at(-1)).toMatchObject({ phase: 'ended', code: 'result_unknown' })
  expect((await run(request('action', 'scroll'))).code).toBe('target_expired')
  expect(execute).toHaveBeenCalledOnce()
  expect(JSON.stringify(audit.mock.calls)).not.toMatch(/do-not-share|review only|Show more/)
})
