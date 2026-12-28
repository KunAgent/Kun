import { WINDOW_DISPLAY } from '../remote-desktop/window-share'
import type { RpcPeer } from '@kun/control-host'
import type { DesktopAuthority, DesktopEngineDependencies, DesktopInputPort } from '../remote-desktop/session-service'
import type { DesktopCapturePort } from '../remote-desktop/capture-host'
import type { CaptureEvent } from '../../shared/remote-desktop'
import { validateDesktopViewport } from '@kun/remote-protocol'

type Resource = { kind: 'capture' | 'input' | 'virtual'; port: any; authority: DesktopAuthority; capture?: string; displayId?: number; gaming?: boolean; stopping?: boolean }
export class DesktopPorts {
  private resources = new Map<string, Resource>()
  private authority?: DesktopAuthority
  private session?: string
  private healthAt = 0
  private healthSequence = 0
  private foregroundUntil = 0
  private setupUntil = 0
  private challenges = new Map<string, number>()
  private hello?: { sessionId: string; epoch: number }
  private media?: { sessionId: string; epoch: number }
  private closing = false
  constructor(readonly id: string, readonly deps: DesktopEngineDependencies,
    private rpc: () => RpcPeer | undefined, private context: (id: string) => DesktopAuthority | undefined,
    private allowedDisplay: (id: number) => boolean, private end: (reason: 'host_user_ended' | 'input_helper_lost' | 'virtual_display_lost') => void,
    private allowVirtual: () => boolean = () => false, private allowGame: () => boolean = () => false,
    private allowSystemAudio: () => boolean = () => false,
    private allowDesktopMicrophone: () => boolean = () => false,
    private allowPhoneMicrophone: () => boolean = () => false,
    private allowDesktopFiles: () => boolean = () => false) {}
  private get windowOnly() {
    return [...this.resources.values()].some(r => r.kind === 'capture' && r.displayId === WINDOW_DISPLAY)
  }
  private filesAllowed(authority: DesktopAuthority) {
    return !this.windowOnly && authority.purpose === 'desktop' && authority.scopes.includes('desktop.view') &&
      authority.scopes.includes('desktop.control') && this.allowDesktopFiles()
  }
  private microphoneAllowed(authority: DesktopAuthority) {
    if (this.windowOnly || !authority.scopes.includes('desktop.control')) return false
    return authority.purpose === 'desktop' ? this.allowDesktopMicrophone() :
      authority.purpose === undefined && this.allowPhoneMicrophone()
  }
  private microphoneLease(source: Resource) {
    const now = performance.now(), authority = source.authority
    if (this.closing || source.stopping || !this.microphoneAllowed(authority) || this.authority !== authority ||
        !authority.current() || !authority.scopes.includes('desktop.view') || source.displayId === undefined ||
        !this.admittedDisplay(source.displayId, authority) || !this.session || this.session !== this.media?.sessionId ||
        !this.deps.arbiter.owns(this.session) || !this.healthSequence || now - this.healthAt >= 2000) return 0
    return Math.max(0, Math.min(6000, this.foregroundUntil - now, authority.validForMs?.() ?? 6000))
  }
  /** Capture and input must both stay on the one monitor owned by this authority. */
  private admittedDisplay(id: number, authority: DesktopAuthority) {
    const virtual = [...this.resources.values()].find(resource => resource.kind === 'virtual')
    return virtual ? this.allowVirtual() && virtual.authority === authority && virtual.displayId === id : this.allowedDisplay(id)
  }
  relevantDisplay(id: number) {
    const virtual = [...this.resources.values()].find(resource => resource.kind === 'virtual')
    if (virtual) return virtual.displayId === id
    const capture = [...this.resources.values()].find(resource => resource.kind === 'capture')
    return !capture || capture.displayId === id
  }
  private emit(id: string, event: CaptureEvent) {
    const source = this.resources.get(id)
    if (this.closing || source?.kind !== 'capture' || source.stopping) return
    if (event.event === 'health') {
      const value = event.value as any
      if (value?.trackState === 'live' && value.muted === false && Number.isSafeInteger(value.sampleId) && value.sampleId > this.healthSequence &&
          Number.isSafeInteger(value.framesSent) && value.framesSent >= 0 && Number.isSafeInteger(value.framesEncoded) && value.framesEncoded >= 0) {
        this.healthSequence = value.sampleId; this.healthAt = performance.now()
      }
      else this.healthAt = 0
    }
    if (event.event === 'data') {
      try {
        const data = JSON.parse((event.value as any).raw)
        if (data.v === 1 && data.type === 'hello') this.hello = { sessionId: data.sessionId, epoch: data.epoch }
        if (data.type === 'probe.ack' && this.media && this.media.sessionId === data.sessionId && this.media.epoch === data.epoch &&
            this.challenges.has(data.challenge) && performance.now() - this.challenges.get(data.challenge)! <= 3000) {
          this.challenges.delete(data.challenge); this.foregroundUntil = performance.now() + 6000
        }
      } catch { /* The control engine also validates the full channel schema. */ }
    }
    const rpc = this.rpc()
    if (rpc && !rpc.closed) rpc.notify('desktop.resource', { id, event })
  }
  private clearMediaLease() {
    this.media = this.hello = undefined
    this.healthAt = this.healthSequence = this.foregroundUntil = this.setupUntil = 0
    this.challenges.clear()
  }
  private require(authority = this.authority, control = false) {
    if (this.closing || !authority?.current() || (authority.validForMs?.() ?? 1) <= 0 ||
        !authority.scopes.includes(control ? 'desktop.control' : 'desktop.view')) throw Error('DESKTOP_AUTHORITY_CHANGED')
    return authority
  }
  async call(value: any) {
    const { operation, resourceId, args = [] } = value
    if (operation === 'permissions') return this.deps.permissions()
    if (operation === 'authorizeOrigin' || operation === 'ice') {
      const context = this.context(value.authorityId)
      if (!context) throw Error('DESKTOP_AUTHORITY_CHANGED')
      const authority = this.require(context)
      if (operation === 'ice') return this.deps.ice(authority)
      await this.deps.authorizeOrigin(authority, value.origin)
      this.require(authority)
      if (this.resources.size || this.session) throw Error('DESKTOP_BUSY')
      this.clearMediaLease()
      this.authority = authority
      this.setupUntil = performance.now() + 15000
      return
    }
    if (operation === 'arbiter.acquire') {
      if (this.windowOnly) throw Error('DESKTOP_CONTROL_REQUIRED')
      this.require(undefined, true)
      if (performance.now() - this.healthAt > 2000 || performance.now() >= this.foregroundUntil) throw Error('DESKTOP_CONTROL_REQUIRED')
      await this.deps.arbiter.acquire(value.session); this.session = value.session; return
    }
    if (operation === 'arbiter.release') { await this.deps.arbiter.release(value.session); if (this.session === value.session) this.session = undefined; return }
    if (operation === 'indicator.hide') { this.deps.indicator?.hide(); return }
    if (operation === 'indicator.show' || operation === 'indicator.update') {
      const authority = this.require()
      const status = { ...value.value, peer: authority.deviceId }
      if (operation === 'indicator.show') this.deps.indicator?.show(status, () => this.end('host_user_ended'))
      else this.deps.indicator?.update(status)
      return
    }
    if (typeof resourceId !== 'string' || !/^[a-f0-9-]{36}$/.test(resourceId)) throw Error('CONTROL_RPC_REJECTED')
    const [kind, method] = String(operation).split('.')
    if (kind === 'virtual') {
      let resource = this.resources.get(resourceId)
      if (resource && resource.kind !== 'virtual') throw Error('CONTROL_RPC_REJECTED')
      if (method === 'stop' && args.length === 0) {
        await resource?.port.stop(); this.resources.delete(resourceId); return
      }
      if (!['open', 'resize'].includes(method) || !Array.isArray(args) || args.length !== 1) throw Error('CONTROL_RPC_REJECTED')
      const size = validateDesktopViewport(args[0]), authority = this.require(resource?.authority)
      if (!this.allowVirtual() || authority.purpose === 'desktop' || !this.deps.virtualDisplay) throw Error('DESKTOP_VIRTUAL_UNAVAILABLE')
      if (method === 'open') {
        if (this.resources.size || performance.now() >= this.setupUntil) throw Error('DESKTOP_BUSY')
        resource = { kind, authority, port: this.deps.virtualDisplay(() => this.end('virtual_display_lost')) }
        this.resources.set(resourceId, resource)
      } else if (!resource || !this.media || !this.foregroundUntil || performance.now() >= this.foregroundUntil || this.session) throw Error('DESKTOP_AUTHORITY_CHANGED')
      if (!resource) throw Error('CONTROL_RPC_REJECTED')
      const result = await resource.port[method](size)
      this.require(authority)
      if (this.resources.get(resourceId) !== resource || !this.allowVirtual()) throw Error('DESKTOP_AUTHORITY_CHANGED')
      resource.displayId = result.id
      return result
    }
    const methods = kind === 'capture' ? ['open', 'identity', 'start', 'answer', 'ice', 'send', 'quality', 'privacy', 'stop'] : kind === 'input' ? ['start', 'ready', 'setupLease', 'lease', 'input', 'release', 'stop'] : []
    if (!methods.includes(method) || !Array.isArray(args) || args.length > 5) throw Error('CONTROL_RPC_REJECTED')
    let resource = this.resources.get(resourceId)
    const cleanup = ['stop', 'release'].includes(method)
    if (!cleanup) this.require(resource?.authority)
    if (!resource) {
      if (cleanup) return
      if (this.resources.size >= 4) throw Error('DESKTOP_BUSY')
      const authority = this.require()
      if (kind === 'capture' && method === 'open') {
        const displayId = value.fields?.displayId
        if (!this.admittedDisplay(displayId, authority)) throw Error('DESKTOP_SOURCE_CHANGED')
        resource = { kind, authority, displayId, port: this.deps.capture(displayId, event => this.emit(resourceId, event)) }
        const source = resource
        source.port.authorizeVirtualOutput?.(() => this.resources.get(resourceId) === source && this.microphoneLease(source) > 0)
        if (this.filesAllowed(authority)) {
          source.port.authorizeDesktopFiles?.(() => {
            this.require(authority)
            return this.filesAllowed(authority) && this.authority === authority && !source.stopping && this.resources.get(resourceId) === source &&
              !!this.media && this.foregroundUntil > performance.now() && this.admittedDisplay(displayId, authority)
          })
        }
        this.healthSequence = 0; this.healthAt = 0; this.hello = undefined; this.challenges.clear()
      } else if (kind === 'input' && method === 'start') {
        if (!this.admittedDisplay(args[0], authority)) throw Error('DESKTOP_SOURCE_CHANGED')
        const capture = [...this.resources.entries()].find(([, entry]) => entry.kind === 'capture')
        if (!capture || capture[1].displayId !== args[0]) throw Error('DESKTOP_CAPTURE_NOT_ISOLATED')
        const identity = await (capture[1].port as DesktopCapturePort).identity()
        if (identity.pid !== args[1] || identity.birth !== args[2]) throw Error('DESKTOP_CAPTURE_NOT_ISOLATED')
        this.require(authority)
        if (this.resources.get(capture[0]) !== capture[1] || capture[1].stopping || this.authority !== authority) throw Error('DESKTOP_START_CANCELLED')
        // Keep the native watchdog for capture isolation and process cleanup. Never
        // map a window pointer to this monitor or permit injection on it.
        if (args[0] === WINDOW_DISPLAY) {
          const monitor = this.deps.windowGuardDisplay?.()
          if (!Number.isSafeInteger(monitor)) throw Error('DESKTOP_SOURCE_CHANGED')
          args[0] = monitor
        }
        resource = { kind, authority, capture: capture[0], port: this.deps.input(() => {
          const active = this.resources.get(resourceId)
          if (!this.closing && active && active === resource && !active.stopping &&
            this.resources.get(capture[0]) === capture[1] && !capture[1].stopping) this.end('input_helper_lost')
        }) }
      } else throw Error('CONTROL_RPC_REJECTED')
      this.resources.set(resourceId, resource)
    }
    if (this.windowOnly && (method === 'privacy' || method === 'input' || method === 'ready' ||
      kind === 'capture' && method === 'start' && (args[1] === 'game60' || args[2]))) throw Error('DESKTOP_CONTROL_REQUIRED')
    if (resource.kind !== kind) throw Error('CONTROL_RPC_REJECTED')
    if (resource.stopping && !cleanup) throw Error('DESKTOP_SESSION_EXPIRED')
    if (method === 'stop') {
      resource.stopping = true
      // Runtime-driven stops may fail before indicator.hide, including on reconnect.
      if (kind === 'capture' && ![...this.resources.values()].some(r => r.kind === 'capture' && !r.stopping))
        this.releasePower()
    }
    if (kind === 'capture' && method === 'privacy') {
      const source = resource, media = this.media
      const authorized = () => {
        this.require(source.authority); this.require(source.authority, true)
        if (this.media !== media || !this.media || !this.deps.privacySupported?.() || !source.port.privacy || source.authority.purpose === 'desktop' ||
            this.resources.get(resourceId) !== source || source.displayId === undefined || !this.admittedDisplay(source.displayId, source.authority))
          throw Error('DESKTOP_PRIVACY_UNAVAILABLE')
        if (args[0] === true && (this.session !== this.media.sessionId || !this.deps.arbiter.owns(this.session) ||
            performance.now() >= this.foregroundUntil || performance.now() - this.healthAt > 2000)) throw Error('DESKTOP_CONTROL_REQUIRED')
      }
      if (args.length > 1 || (args.length === 1 && typeof args[0] !== 'boolean')) throw Error('CONTROL_RPC_REJECTED')
      authorized()
      const enabled = await source.port.privacy(args[0], authorized)
      try { authorized() } catch (error) {
        if (enabled) await source.port.privacy(false)
        throw error
      }
      return enabled
    }
    if (kind === 'capture' && method === 'start') {
      resource.gaming = args[1] === 'game60'
      if (resource.gaming && (resource.authority.purpose !== 'desktop' || !this.allowGame())) throw Error('DESKTOP_GAME_UNAVAILABLE')
      args[2] = resource.gaming && this.allowSystemAudio() && args[2] === true
    }
    if (kind === 'capture' && method === 'quality' && (args[0] === 'game60') !== Boolean(resource.gaming)) throw Error('DESKTOP_MEDIA_RESTART_REQUIRED')
    if (kind === 'input' && method === 'input' && ['pointer.relative', 'pointer.gameButton'].includes(args[0]?.type) &&
        (!this.allowGame() || !resource.capture || !this.resources.get(resource.capture)?.gaming)) throw Error('DESKTOP_GAME_UNAVAILABLE')
    if (kind === 'input') {
      if (method === 'input' || method === 'ready') {
        this.require(resource.authority, true)
        if (method === 'input' && (!this.session || !this.deps.arbiter.owns(this.session) || performance.now() - this.healthAt > 2000 || performance.now() >= this.foregroundUntil))
          throw Error('DESKTOP_CONTROL_REQUIRED')
      }
      if (method === 'lease' || method === 'setupLease') {
        const remaining = (this.media ? this.foregroundUntil : this.setupUntil) - performance.now()
        args[0] = Math.max(0, Math.min(Number(args[0]) || 0, method === 'setupLease' ? 15000 : 6000, remaining, resource.authority.validForMs?.() ?? 6000))
      }
    }
    if (kind === 'capture' && method === 'send') {
      const data = args[1]
      if (args[0] === 'kun.capture.files.v1') {
        if (!this.filesAllowed(resource.authority) || data?.reserve !== true) throw Error('DESKTOP_FILES_UNAVAILABLE')
        return resource.port.send(args[0], { reserve: true }, 0)
      }
      if (args[0] === 'kun.capture.microphone.v1') {
        if (data?.reserve === true) {
          if (!this.microphoneAllowed(resource.authority)) throw Error('DESKTOP_MICROPHONE_UNAVAILABLE')
          args[2] = 0
        } else {
          if (!Number.isSafeInteger(data?.controlEpoch) || data.controlEpoch < 1) throw Error('CONTROL_RPC_REJECTED')
          args[2] = Number.isFinite(args[2]) ? Math.max(0, Math.min(args[2], this.microphoneLease(resource))) : 0
        }
        return resource.port.send(args[0], data, args[2])
      }
      if (data?.type === 'ready') {
        if (this.hello?.sessionId !== data.sessionId || this.hello?.epoch !== data.epoch) throw Error('DESKTOP_AUTHORITY_CHANGED')
        this.media = { sessionId: data.sessionId, epoch: data.epoch }; this.foregroundUntil = performance.now() + 6000
      }
      if (data?.type === 'probe') {
        if (this.challenges.size >= 8) this.challenges.clear()
        this.challenges.set(data.challenge, performance.now())
      }
    }
    const result = await resource.port[method](...args)
    if (method === 'stop') this.resources.delete(resourceId)
    return result
  }
  busy() { return this.resources.size > 0 }
  ownsPeer(peer: string) { return this.authority?.deviceId === peer }
  private releasePower() {
    try { this.deps.indicator?.releasePower?.() }
    catch { /* A power service failure must not block safety cleanup. */ }
  }
  beginStop() {
    this.closing = true
    // Do not wait for RPC or native teardown. Keep authority, resources and tray on failure.
    this.releasePower()
  }
  reopen() { this.closing = false }
  async cleanup() {
    this.beginStop()
    const results = await Promise.allSettled([...this.resources.entries()].filter(([, resource]) => resource.kind !== 'virtual').map(async ([id, resource]) => {
      if (resource.kind === 'input') await (resource.port as DesktopInputPort).stop()
      else await (resource.port as DesktopCapturePort).stop()
      this.resources.delete(id)
    }))
    if (results.some(result => result.status === 'rejected')) throw Error('DESKTOP_CLEANUP_UNCONFIRMED')
    for (const [id, resource] of this.resources) if (resource.kind === 'virtual') { await resource.port.stop(); this.resources.delete(id) }
    if (this.session) await this.deps.arbiter.release(this.session)
    this.session = undefined; this.authority = undefined; this.clearMediaLease(); this.deps.indicator?.hide()
  }
}
