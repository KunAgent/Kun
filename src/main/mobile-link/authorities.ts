import { createHash, randomUUID } from 'node:crypto'
import { mobileLinkScopes, computerDesktopScopes, type MobileLinkScope } from '../../shared/mobile-link-scopes'
import type { ComputerGrantPreferences } from './computer-grant-preferences'
type Grant = { id: string; controllerId: string; purpose?: 'desktop' }
type Advanced = { grantId: string; scopes: MobileLinkScope[]; version: string; lifetime: AbortController }
/** Each live permission version is tied to an exact cloud grant. */
export class MobileLinkAuthorities {
  constructor(private readonly preferences?: () => { owner?: string; store?: ComputerGrantPreferences }) {}
  private entries = new Map<string, Advanced>()
  private grants = new Map<string, Grant>()
  clear() {
    for (const peer of this.entries.keys()) this.remove(peer)
    this.grants.clear()
  }
  sync(grants: Grant[], defaults?: MobileLinkScope[], computerDefaults?: MobileLinkScope[]) {
    const changed: string[] = []
    for (const [peer, value] of this.entries) if (!grants.some((g) => g.controllerId === peer && g.id === value.grantId && g.purpose === this.grants.get(peer)?.purpose)) {
      this.remove(peer); changed.push(peer)
    }
    this.grants = new Map(grants.map(grant => [grant.controllerId, grant]))
    for (const grant of grants) {
      const scopes = grant.purpose === 'desktop' ? computerDefaults : defaults
      if (scopes && !this.entries.has(grant.controllerId)) {
        const settings = grant.purpose === 'desktop' ? this.preferences?.() : undefined
        const allowed = settings?.owner && settings.store
          ? settings.store.restrict(settings.owner, grant.controllerId, grant.id, scopes) : scopes
        this.apply(grant.controllerId, grant.id, grant.purpose === 'desktop' ? computerDesktopScopes(allowed) : mobileLinkScopes(allowed))
        if (!changed.includes(grant.controllerId)) changed.push(grant.controllerId)
      }
    }
    return changed
  }
  set(peer: string, grantId: string, scopes: unknown) {
    const normalized = this.purpose(peer, grantId) === 'desktop' ? computerDesktopScopes(scopes) : mobileLinkScopes(scopes)
    const settings = this.purpose(peer, grantId) === 'desktop' ? this.preferences?.() : undefined
    if (settings?.owner) settings.store?.save(settings.owner, peer, grantId, normalized)
    return this.apply(peer, grantId, normalized)
  }
  private apply(peer: string, grantId: string, normalized: MobileLinkScope[]) {
    const old = this.entries.get(peer)
    // Retain explicit overrides, including no desktop access, across later syncs.
    if (old?.grantId === grantId && JSON.stringify(old.scopes) === JSON.stringify(normalized)) return false
    old?.lifetime.abort()
    this.entries.set(peer, { grantId, scopes: normalized, version: randomUUID(), lifetime: new AbortController() })
    return true
  }
  remove(peer: string) {
    this.entries.get(peer)?.lifetime.abort()
    return this.entries.delete(peer)
  }
  peerAuthority(transport: string, peer: string, grantId: string | undefined) {
    const purpose = this.purpose(peer, grantId)
    const scopes = this.scopes(peer, grantId)
    // Only a live cloud phone grant can outlast its socket. Re-granting creates a new lifetime.
    const terminalGrant = grantId && this.grants.get(peer)?.id === grantId && !purpose &&
      scopes.includes('desktop.view') && scopes.includes('desktop.control')
      ? this.entries.get(peer)?.lifetime.signal : undefined
    return { grantId, purpose, scopes, terminalGrant, id: this.identity(transport, peer, grantId),
      syncKey: this.identity('', peer, grantId) }
  }
  scopes(peer: string, grantId: string | undefined): MobileLinkScope[] {
    const entry = this.entries.get(peer)
    return entry && entry.grantId === grantId ? [...entry.scopes] : this.purpose(peer, grantId) === 'desktop' ? [] : ['personal']
  }
  purpose(peer: string, grantId?: string) { const grant = this.grants.get(peer); return grant?.id === grantId ? grant?.purpose : undefined }
  identity(transport: string, peer: string, grantId: string | undefined) {
    const entry = this.entries.get(peer)
    const identity = [transport, peer, grantId ?? null, entry?.grantId === grantId ? entry?.version ?? null : null]
    if (this.purpose(peer, grantId) === 'desktop') identity.push('desktop')
    return createHash('sha256').update(JSON.stringify(identity)).digest('hex')
  }
}
