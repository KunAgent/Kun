import { randomUUID } from 'node:crypto'
import type { BrowserWindow } from 'electron'
import type { BrowserUseBridgeRequest, BrowserUseSnapshot, BrowserUseToolResult } from '../../../kun/src/contracts/browser-use.js'
import type { KunBrowserUseSettingsV1 } from '../../shared/app-settings'
import type { BrowserUseAuditEntry } from '../../shared/browser-use'
import type { CanvasBrowserCommand, CanvasBrowserReply, CanvasBrowserState, CanvasRect } from '../../shared/canvas-browser'
import { ACTION_DECISION_TIMEOUT_MS, MAX_BROWSER_USE_SESSIONS, resultError, resultOk } from './browser-use-manager-support'
import { CanvasGuests, canvasWorktree, type CanvasGuest } from './canvas-guests'
import { mutateCanvasDocument, type CanvasMutation, type CanvasSample } from './canvas-document'

type Lease = {
  entry: CanvasGuest; generation: number; state: CanvasBrowserState; sessionId: string
  reservedRevision: string; timer?: NodeJS.Timeout; expires: number; inflight: boolean
  snapshot?: BrowserUseSnapshot; sample?: CanvasSample; decide?: (allowed: boolean) => void
  calls: Set<string>; observations: number; interactions: number
}
const expired = () => resultError('target_expired', 'The selected canvas page is no longer authorized. Stop; do not open another browser.')
const changed = () => resultError('target_changed', 'The target or viewport changed. No action was taken. Inspect a fresh snapshot.')
const unknown = () => resultError('result_unknown', 'Control was interrupted after dispatch. Do not retry. Ask the user to check the page.')
const unavailable = { ok: false, reason: 'expired' } as const

/** A reservation is a single-use correlation nonce, not a grant. Only the
 * encrypted Kun bridge can adopt it and provide a real turn and call id. */
export class CanvasBrowserHost {
  readonly guests: CanvasGuests
  private readonly leases = new Map<string, Lease>()
  private ready = false
  constructor(private readonly settings: () => KunBrowserUseSettingsV1,
    private readonly audit: (event: BrowserUseAuditEntry) => void) {
    this.guests = new CanvasGuests(settings, (entry, reason) => {
      for (const lease of this.leases.values()) if (lease.entry === entry) this.end(lease, reason)
    })
  }

  setReady(ready: boolean): void {
    this.ready = ready
    if (!ready) this.revokeAll('bridge_stopped')
  }

  revokeAll(reason: string, thread?: string): void {
    for (const lease of this.leases.values()) if (!thread || lease.state.threadId === thread) this.end(lease, reason)
  }

  async command(owner: BrowserWindow, input: CanvasBrowserCommand): Promise<CanvasBrowserReply> {
    if (input.op === 'prepare') return this.guests.prepare(owner, input)
    const entry = this.guests.get(input.instance)
    if (!entry || entry.owner !== owner) return unavailable
    if (input.op === 'dispose') {
      this.guests.dispose(input.instance)
      return { ok: true }
    }
    if (input.op === 'revoke') {
      if (input.request && this.leases.get(input.request)?.entry !== entry) return unavailable
      this.guests.revoke(entry, 'manual_control')
      return { ok: true }
    }
    try {
      const generation = entry.generation
      this.guests.current(entry, generation)
      if (input.op === 'decide') {
        const lease = this.leases.get(input.request)
        if (!lease || lease.entry !== entry || lease.generation !== generation || !this.live(lease) ||
            lease.state.approval?.decision !== input.decision || !lease.decide) return unavailable
        lease.decide(input.allow)
        return { ok: true }
      }
      if (input.op === 'inspect') {
        const sample = await this.guests.sample(entry, generation)
        entry.preview = sample
        return { ok: true, page: sample.page }
      }
      if (input.op === 'reserve' && (!this.ready || input.card !== entry.card || input.root !== entry.root ||
        input.receiver === input.card)) return unavailable
      if (!entry.preview || entry.preview.page.capture !== input.capture ||
          entry.worktree !== await canvasWorktree(entry.root)) return unavailable
      const sample = await this.guests.sample(entry, generation)
      if (!entry.preview || entry.preview.page.capture !== input.capture || entry.preview.page.revision !== sample.page.revision ||
          entry.preview.page.selection !== sample.page.selection) return { ok: false, reason: 'changed' }
      if (input.op === 'validate') return { ok: true }
      // No await between checking exclusivity and registering the new owner.
      if (!this.ready || this.leases.size >= MAX_BROWSER_USE_SESSIONS || [...this.leases.values()].some(lease =>
        lease.entry === entry || lease.state.threadId === input.threadId)) return { ok: false, reason: 'busy' }
      const request = `canvas-browser:${randomUUID()}`
      const state: CanvasBrowserState = { instance: entry.instance, card: entry.card, receiver: input.receiver,
        threadId: input.threadId, packet: input.packet, request, origin: entry.origin, phase: 'pending' }
      const lease: Lease = { entry, generation, state, sessionId: randomUUID(), reservedRevision: sample.page.revision,
        calls: new Set(), observations: 0, interactions: 0, expires: 0, inflight: false }
      entry.preview = undefined
      this.leases.set(request, lease)
      this.touch(lease)
      this.publish(lease, 'pending')
      return { ok: true, request }
    } catch { return unavailable }
  }

  async execute(request: BrowserUseBridgeRequest, signal: AbortSignal): Promise<BrowserUseToolResult> {
    const { canvas, threadId, turnId, action } = request
    const lease = canvas && this.leases.get(canvas.clientRequestId)
    if (!canvas || !lease || lease.state.threadId !== threadId || signal.aborted ||
        (lease.state.turnId && turnId !== lease.state.turnId)) return expired()
    if (canvas.phase === 'release') {
      if (!lease.state.turnId) return expired()
      this.end(lease, 'completed')
      return resultOk('released', 'Canvas authority released.')
    }
    if (lease.inflight) return resultError('target_busy', 'Another call is in progress. Do not replay it.')
    lease.inflight = true
    const abort = () => this.end(lease, 'aborted')
    signal.addEventListener('abort', abort, { once: true })
    try {
      if (!this.live(lease) || lease.entry.worktree !== await canvasWorktree(canvas.workspace) || !this.live(lease)) {
        this.end(lease, 'target_expired')
        return expired()
      }
      if (canvas.phase === 'bind') {
        if (lease.state.turnId || action.action !== 'snapshot') return expired()
        const fresh = await this.guests.sample(lease.entry, lease.generation)
        if (!this.live(lease) || fresh.page.revision !== lease.reservedRevision) {
          this.end(lease, 'target_changed')
          return expired()
        }
        lease.state.turnId = turnId
        this.touch(lease)
        this.record(lease, 'origin-consent', 'bind', 'success')
        this.publish(lease, 'reading')
        return resultOk('bound', 'This turn can inspect the selected canvas page.')
      }
      if (turnId !== lease.state.turnId || !canvas.callId || lease.calls.has(canvas.callId)) return expired()
      if (action.action !== 'snapshot' && action.action !== 'click' && action.action !== 'scroll') {
        return resultError('unsupported_action', 'This canvas page only supports snapshot, click and scroll. Do not use another browser.')
      }
      const policy = this.settings()
      if (action.action === 'click' && request.kunApprovalGrant?.callId !== canvas.callId) return expired()
      if (action.action === 'click' ? ++lease.interactions > policy.maxInteractionActionsPerTurn
        : ++lease.observations > policy.maxObservationActionsPerTurn) return resultError('action_budget_exhausted', 'Canvas call limit reached.')
      lease.calls.add(canvas.callId)
      this.touch(lease)
      const result = action.action === 'snapshot' ? await this.observe(lease) : await this.interact(lease, request)
      this.record(lease, 'execution', action.action, result.ok ? 'success' : 'blocked', result.code)
      return result
    } catch {
      const dispatched = lease.state.phase === 'acting'
      this.end(lease, dispatched ? 'result_unknown' : 'target_expired')
      return dispatched ? unknown() : expired()
    } finally {
      signal.removeEventListener('abort', abort)
      lease.inflight = false
    }
  }

  private async observe(lease: Lease): Promise<BrowserUseToolResult> {
    const sample = await this.guests.sample(lease.entry, lease.generation)
    if (!this.live(lease)) return expired()
    // These are per-turn aliases, never the guest/partition, webContents id,
    // raw address or an executable host handle. Only the latest refs survive.
    const page = sample.page
    const snapshot: BrowserUseSnapshot = {
      untrustedContent: true, sessionId: lease.sessionId, tabId: 'canvas', origin: page.origin,
      sanitizedUrl: `${page.origin}/`, title: 'Canvas', documentGeneration: page.generation, truncated: page.truncated,
      nodes: page.nodes.map(({ canClick, ...node }) => ({ ...node, ...(canClick ? { ref: randomUUID() } : {}) }))
    }
    lease.snapshot = snapshot
    lease.sample = sample
    return { ...resultOk('snapshot', 'Visible headings, status and buttons. Only unique low-risk buttons have refs.'), snapshot }
  }

  private async interact(lease: Lease, request: BrowserUseBridgeRequest): Promise<BrowserUseToolResult> {
    const { snapshot, sample } = lease, { action } = request
    if (!snapshot || !sample) return resultError('snapshot_required', 'Take a fresh snapshot of this canvas page first.')
    lease.snapshot = undefined
    lease.sample = undefined
    let mutation: CanvasMutation, label: string, rect: CanvasRect | undefined
    if (action.action === 'click') {
      const expected = action.expectedTarget
      const index = snapshot.nodes.findIndex(node => node.ref === action.ref)
      const node = snapshot.nodes[index]
      if (!node || !sample.page.nodes[index].canClick || expected.sessionId !== snapshot.sessionId ||
          expected.tabId !== snapshot.tabId || expected.documentGeneration !== snapshot.documentGeneration ||
          expected.origin !== snapshot.origin || expected.sanitizedUrl !== snapshot.sanitizedUrl ||
          expected.name !== node.name || expected.role !== node.role) return changed()
      mutation = { kind: 'click', index: sample.indices[index], version: sample.version }
      label = node.name
      rect = node.rect
    } else if (action.action === 'scroll') {
      const { amount = 400, direction } = action
      mutation = { kind: 'scroll', version: sample.version, x: direction === 'left' ? -amount : direction === 'right' ? amount : 0,
        y: direction === 'up' ? -amount : direction === 'down' ? amount : 0 }
      label = `${direction} · ${amount}px`
    } else return expired()
    const fresh = async () => (await this.guests.sample(lease.entry, lease.generation)).page.revision === sample.page.revision && this.live(lease)
    if (!await fresh()) return changed()
    const approved = await new Promise<boolean>(resolve => {
      const timeout = setTimeout(() => lease.decide?.(false), ACTION_DECISION_TIMEOUT_MS)
      lease.decide = allow => { clearTimeout(timeout); lease.decide = undefined; resolve(allow) }
      this.publish(lease, 'confirm', undefined, { decision: randomUUID(), label, rect,
        width: sample.page.width, height: sample.page.height })
    })
    if (!this.live(lease)) return expired()
    this.record(lease, 'action-consent', action.action, approved ? 'success' : 'blocked')
    if (!approved) {
      this.end(lease, 'denied')
      return resultError('action_denied', 'The user declined or did not confirm. Stop.')
    }
    this.publish(lease, 'reading')
    if (await canvasWorktree(lease.entry.root) !== lease.entry.worktree || !this.live(lease) || !await fresh() ||
        (request.kunApprovalGrant && Date.parse(request.kunApprovalGrant.expiresAt) <= Date.now())) return changed()
    const guest = this.guests.current(lease.entry, lease.generation)
    this.publish(lease, 'acting')
    const dispatched = await mutateCanvasDocument(guest, mutation)
    if (!this.live(lease)) return unknown()
    this.publish(lease, 'reading', dispatched ? 'dispatched' : 'target_changed')
    return dispatched ? resultOk('dispatched', 'Action dispatched, not proof of success. Take a new snapshot to verify.') : changed()
  }

  private touch(lease: Lease): void {
    clearTimeout(lease.timer)
    const delay = Math.min(60_000, this.settings().idleTimeoutMs)
    lease.expires = Date.now() + delay
    lease.timer = setTimeout(() => this.end(lease, 'expired'), delay)
  }
  private live(lease: Lease): boolean {
    if (this.leases.get(lease.state.request) !== lease || Date.now() >= lease.expires || !this.ready) return false
    this.guests.current(lease.entry, lease.generation)
    return true
  }
  private end(lease: Lease, reason: string): void {
    if (!this.leases.delete(lease.state.request)) return
    clearTimeout(lease.timer)
    lease.decide?.(false)
    const code = lease.state.phase === 'acting' ? 'result_unknown' : reason
    this.publish(lease, 'ended', code)
    this.record(lease, 'lifecycle', code, code === 'completed' ? 'success' : 'aborted')
  }
  private publish(lease: Lease, phase: CanvasBrowserState['phase'], code?: string, approval?: CanvasBrowserState['approval']): void {
    lease.state = { ...lease.state, phase, code, approval }
    const { owner } = lease.entry
    if (!owner.isDestroyed() && !owner.webContents.isDestroyed()) owner.webContents.send('browser-use:canvas-state', lease.state)
  }
  private record(lease: Lease, category: BrowserUseAuditEntry['category'], action: string,
    outcome: BrowserUseAuditEntry['outcome'], errorCode?: string): void {
    this.audit({ id: randomUUID(), sessionId: lease.sessionId, timestamp: new Date().toISOString(),
      threadId: lease.state.threadId, origin: lease.entry.origin, category, action: `canvas:${action}`, outcome,
      ...(errorCode && outcome !== 'success' ? { errorCode } : {}) })
  }
}
