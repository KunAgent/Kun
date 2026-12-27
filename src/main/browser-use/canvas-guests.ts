import { randomUUID } from 'node:crypto'
import { realpath, stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { session, type BrowserWindow, type Session, type WebContents, type WebPreferences } from 'electron'
import type { KunBrowserUseSettingsV1 } from '../../shared/app-settings'
import { CANVAS_PARTITION, type CanvasBrowserCommand, type CanvasBrowserReply } from '../../shared/canvas-browser'
import { hardenedRemoteWebPreferences, hardenRemoteSession } from '../browser-security/web-contents-hardening'
import { browserUseProxyConfiguration, BrowserUsePolicyProxy, normalizeBrowserUseOrigin } from './network-policy'
import { resolveBrowserUseUpstreamProxy } from './browser-use-upstream-proxy'
import { sampleCanvasDocument, type CanvasSample } from './canvas-document'

export type CanvasGuest = {
  instance: string; owner: BrowserWindow; session: Session; proxy: BrowserUsePolicyProxy
  root: string; worktree: string; card: string; origin: string; url: string; policy: string
  guest?: WebContents; attaching: boolean; generation: number; cleanup: () => void
  preview?: CanvasSample
}

type Prepare = Extract<CanvasBrowserCommand, { op: 'prepare' }>
export async function canvasWorktree(path: string): Promise<string> {
  if (!isAbsolute(path)) throw new Error('Invalid workspace')
  const absolute = await realpath(path)
  const folder = await stat(absolute, { bigint: true })
  if (!folder.isDirectory()) throw new Error('Not a directory')
  return JSON.stringify([absolute, String(folder.dev), String(folder.ino)])
}

export class CanvasGuests {
  private readonly instances = new Map<string, CanvasGuest>()
  private preparing = 0
  constructor(readonly settings: () => KunBrowserUseSettingsV1,
    private readonly invalidate: (entry: CanvasGuest, reason: string) => void) {}

  get(instance: string): CanvasGuest | undefined { return this.instances.get(instance) }

  async prepare(owner: BrowserWindow, input: Prepare): Promise<CanvasBrowserReply> {
    const policy = this.settings()
    if (!policy.enabled) return { ok: false, reason: 'policy' }
    let origin: string
    try { origin = normalizeBrowserUseOrigin(input.url, policy.mode) }
    catch { return { ok: false, reason: 'policy' } }
    if (this.instances.size + this.preparing >= 16) return { ok: false, reason: 'busy' }
    this.preparing++
    const instance = randomUUID()
    const proxy = new BrowserUsePolicyProxy({ mode: policy.mode,
      exactLocalOrigin: policy.mode === 'local-development' ? origin : undefined,
      resolveUpstreamProxy: resolveBrowserUseUpstreamProxy })
    try {
      const worktree = await canvasWorktree(input.root)
      if (owner.isDestroyed()) throw new Error('Workbench closed')
      const isolated = session.fromPartition(CANVAS_PARTITION + instance, { cache: false })
      hardenRemoteSession(isolated)
      await isolated.setProxy(browserUseProxyConfiguration(await proxy.start()))
      if (owner.isDestroyed() || owner.webContents.isDestroyed() || JSON.stringify(policy) !== JSON.stringify(this.settings())) {
        throw new Error('Stale preparation')
      }
      // No script, cross-origin frame, redirect or popup can expand the exact
      // origin selected in the address bar. Subresources also use the policy proxy.
      isolated.webRequest.onBeforeRequest((details, reply) => {
        let allowed = false
        try {
          const url = new URL(details.url)
          if (url.protocol === 'ws:') url.protocol = 'http:'
          if (url.protocol === 'wss:') url.protocol = 'https:'
          allowed = this.instances.has(instance) && details.resourceType !== 'subFrame' &&
            normalizeBrowserUseOrigin(url.href, policy.mode) === origin
        } catch { /* Deny malformed and non-HTTP destinations. */ }
        reply({ cancel: !allowed })
      })
      const dispose = () => this.dispose(instance)
      const pause = () => this.revoke(entry, 'manual_control')
      const timer = setTimeout(() => { if (!entry.guest) dispose() }, 15_000)
      const entry: CanvasGuest = { instance, owner, session: isolated, proxy, worktree, root: input.root,
        card: input.card, origin, url: input.url, generation: 0, attaching: false, policy: JSON.stringify(policy),
        cleanup: () => {
          clearTimeout(timer)
          owner.off('blur', pause).off('hide', pause).off('minimize', pause).off('closed', dispose)
        } }
      this.instances.set(instance, entry)
      owner.on('blur', pause).on('hide', pause).on('minimize', pause).once('closed', dispose)
      return { ok: true, instance }
    } catch {
      await proxy.stop().catch(() => undefined)
      return { ok: false, reason: 'unavailable' }
    } finally { this.preparing-- }
  }

  // Two identical URLs prepared concurrently still have distinct, one-use
  // sessions. Never bind the next guest in FIFO order or trust a renderer id.
  prepareAttach(parent: WebContents, partition: string, url: string, prefs: WebPreferences): boolean {
    const entry = this.get(partition.slice(CANVAS_PARTITION.length))
    if (!entry || entry.attaching || entry.guest || entry.owner.isDestroyed() || entry.owner.webContents !== parent ||
        entry.url !== url || entry.policy !== JSON.stringify(this.settings())) return false
    entry.attaching = true
    delete prefs.preload
    delete (prefs as { preloadURL?: string }).preloadURL
    Object.assign(prefs, hardenedRemoteWebPreferences(partition), { devTools: false })
    return true
  }

  didAttach(parent: WebContents, guest: WebContents): boolean {
    const entry = [...this.instances.values()].find(item => item.session === guest.session)
    if (!entry) return false
    guest.setWindowOpenHandler(() => ({ action: 'deny' }))
    if (!entry.attaching || entry.guest || entry.owner.isDestroyed() || parent !== entry.owner.webContents ||
        guest.hostWebContents !== parent || guest.getType() !== 'webview') {
      guest.close()
      return true
    }
    entry.guest = guest
    guest.on('will-attach-webview', event => event.preventDefault())
    guest.on('will-prevent-unload', event => event.preventDefault())
    guest.on('did-start-navigation', (_event, _url, _same, top) => {
      if (top) this.revoke(entry, 'navigation')
    })
    guest.on('did-navigate-in-page', (_event, _url, top) => { if (top) this.revoke(entry, 'navigation') })
    guest.on('before-input-event', () => this.revoke(entry, 'manual_control'))
    guest.on('before-mouse-event', (_event, mouse) => {
      if (mouse.type === 'mouseDown' || String(mouse.type) === 'mouseWheel') this.revoke(entry, 'manual_control')
    })
    guest.on('zoom-changed', () => this.revoke(entry, 'manual_control'))
    guest.once('destroyed', () => this.dispose(entry.instance))
    guest.once('render-process-gone', () => this.dispose(entry.instance))
    return true
  }

  revoke(entry: CanvasGuest, reason: string): void {
    entry.generation++
    entry.preview = undefined
    this.invalidate(entry, reason)
  }

  current(entry: CanvasGuest, generation: number): WebContents {
    const { guest, owner } = entry
    if (this.get(entry.instance) !== entry || entry.generation !== generation || !guest || guest.isDestroyed() ||
        owner.isDestroyed() || owner.webContents.isDestroyed() || !owner.isFocused() || !owner.isVisible() || owner.isMinimized() ||
        guest.hostWebContents !== owner.webContents || guest.session !== entry.session || guest.isLoadingMainFrame() ||
        entry.policy !== JSON.stringify(this.settings()) || normalizeBrowserUseOrigin(guest.getURL(), this.settings().mode) !== entry.origin) {
      throw new Error('Canvas target expired')
    }
    return guest
  }

  async sample(entry: CanvasGuest, generation: number): Promise<CanvasSample> {
    const guest = this.current(entry, generation)
    const policy = this.settings()
    const sample = await sampleCanvasDocument(guest, generation, entry.origin, policy.maxSnapshotNodes, policy.maxSnapshotTextChars)
    this.current(entry, generation)
    return sample
  }

  dispose(instance: string): void {
    const entry = this.get(instance)
    if (!entry) return
    this.instances.delete(instance)
    this.revoke(entry, 'closed')
    entry.cleanup()
    void entry.proxy.stop().catch(() => undefined)
    void entry.session.closeAllConnections().catch(() => undefined)
    void entry.session.clearStorageData().catch(() => undefined)
  }

  closeAll(): void { for (const id of this.instances.keys()) this.dispose(id) }
}
