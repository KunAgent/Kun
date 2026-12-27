/**
 * One stale-while-revalidate cache behind every quota surface in the renderer
 * (the composer's subscription popover and the right panel's quota tab). A
 * surface shows whatever the cache holds at once and only asks Kun again when
 * the answer is older than {@link QUOTA_FRESH_MS}, so opening a panel never
 * costs a round trip of its own. Kun's per-account TTL cache sits below this
 * one; this layer only decides whether to ask it.
 */
import { SETTINGS_CHANGED_EVENT } from './keyboard-shortcut-settings'

/** Inside this age an answer is served as is, without any request. */
export const QUOTA_FRESH_MS = 60_000
/** Past this age an answer is no longer shown, so a surface reads as "checking" again. */
export const QUOTA_MAX_STALE_MS = 15 * 60_000
const MAX_ENTRIES = 32

export type QuotaCacheEntry<T> = {
  readonly value: T
  readonly fetchedAt: number
  readonly writeOrder: number
  /** Set when another surface forced a refresh: show this, but re-read it soon. */
  readonly stale: boolean
}

export type QuotaReadState = {
  readonly fetching: boolean
  readonly manual: boolean
  readonly order: number
  readonly manualAt?: number
  readonly failedAt?: number
}

type Staleable = { markStale(): void; settingsChanged(): void }

/**
 * Caches that belong together. A manual refresh in one of them asks the
 * vendors again, so the others hold older numbers than Kun now has: they are
 * marked stale and re-read (cheaply, from Kun's refreshed cache).
 */
export class QuotaCacheGroup {
  private readonly members = new Set<Staleable>()
  join(member: Staleable): void { this.members.add(member) }
  markOthersStale(source: Staleable): void {
    for (const member of this.members) if (member !== source) member.markStale()
  }
  settingsChanged(): void {
    for (const member of this.members) member.settingsChanged()
  }
}

export const quotaCacheGroup = new QuotaCacheGroup()

// Quota caches that carry an account identity must forget it on settings changes.
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener(SETTINGS_CHANGED_EVENT, () => quotaCacheGroup.settingsChanged())
}

export class QuotaCache<T> implements Staleable {
  private readonly entries = new Map<string, QuotaCacheEntry<T>>()
  private readonly inflight = new Map<string, { promise: Promise<T>; force: boolean; preview?: QuotaCacheEntry<T> }>()
  private readonly listeners = new Set<() => void>()

  private readonly readStates = new Map<string, QuotaReadState>()
  private revision = 0
  private writeOrder = 0

  constructor(private readonly options: {
    group?: QuotaCacheGroup
    now?: () => number
    accountScoped?: boolean
  } = {}) {
    ;(options.group ?? quotaCacheGroup).join(this)
  }

  private now(): number { return (this.options.now ?? Date.now)() }

  readState = (key: string): QuotaReadState | undefined => this.readStates.get(key)
  invalidationRevision = (): number => this.revision

  settingsChanged(): void {
    if (this.options.accountScoped) this.clear()
    else this.markStale()
  }

  /** The held entry, or undefined when there is none or it is too old to show. */
  peek = (key: string): QuotaCacheEntry<T> | undefined => {
    const entry = this.entries.get(key)
    return entry && this.now() - entry.fetchedAt <= QUOTA_MAX_STALE_MS ? entry : undefined
  }

  /** A partial answer belongs only to its live request. It never satisfies load() or renews the TTL. */
  preview = (key: string): QuotaCacheEntry<T> | undefined => this.inflight.get(key)?.preview

  isFresh(entry: QuotaCacheEntry<T>): boolean {
    return !entry.stale && this.now() - entry.fetchedAt < QUOTA_FRESH_MS
  }

  /**
   * The answer for `key`: the held one while fresh, otherwise a request. Callers
   * for the same key share one request. Normally a forced read replaces a plain
   * one, unless the caller opts to wait for the existing request.
   */
  load(key: string, fetcher: (publishPreview: (value: T) => void) => Promise<T>, force = false, joinPending = false): Promise<T> {
    const held = this.peek(key)
    if (!force && held && this.isFresh(held)) return Promise.resolve(held.value)
    const pending = this.inflight.get(key)
    if (pending && (pending.force || !force || joinPending)) return pending.promise
    const manualAt = force ? this.now() : this.readState(key)?.manualAt
    const writeOrder = ++this.writeOrder
    const settle = (failedAt?: number): boolean => {
      // Only the latest request can publish. A clear also retires in-flight requests.
      if (this.inflight.get(key)?.promise !== promise) return false
      this.inflight.delete(key)
      this.setReadState(key, { fetching: false, manual: false, order: writeOrder, manualAt, failedAt })
      return true
    }
    const publishPreview = (value: T): void => {
      const request = this.inflight.get(key)
      if (!request || request.promise !== promise) return
      request.preview = { value, fetchedAt: this.now(), writeOrder, stale: true }
      this.notify()
    }
    const promise: Promise<T> = (async () => fetcher(publishPreview))().then((value) => {
      if (settle()) this.write(key, value, force, writeOrder)
      return value
    }, (error: unknown) => {
      if (settle(this.now()) && this.options.accountScoped) this.notify()
      throw error
    })
    this.inflight.set(key, { promise, force })
    this.setReadState(key, { fetching: true, manual: force, order: writeOrder, manualAt, failedAt: this.readState(key)?.failedAt })
    if (this.options.accountScoped) this.notify()
    return promise
  }

  /** Update only an existing snapshot without extending its freshness. */
  update(key: string, transform: (value: T) => T): void {
    const held = this.peek(key)
    if (!held) return
    const value = transform(held.value)
    if (value === held.value) return
    this.entries.set(key, { ...held, value })
    this.notify()
  }

  /** Forget an answer that could not be verified, so it is not shown any more. */
  drop(key: string): void {
    if (this.entries.delete(key)) this.notify()
  }

  markStale(): void {
    if (!this.entries.size) return
    for (const [key, entry] of this.entries) if (!entry.stale) this.entries.set(key, { ...entry, stale: true })
    this.notify()
  }

  clear(): void {
    this.entries.clear()
    this.inflight.clear()
    this.readStates.clear()
    this.revision += 1
    this.notify()
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private write(key: string, value: T, force: boolean, writeOrder: number): void {
    this.entries.delete(key)
    this.entries.set(key, { value, fetchedAt: this.now(), writeOrder, stale: false })
    while (this.entries.size > MAX_ENTRIES) this.entries.delete(this.entries.keys().next().value!)
    this.notify()
    if (force) (this.options.group ?? quotaCacheGroup).markOthersStale(this)
  }

  private setReadState(key: string, state: QuotaReadState): void {
    if (!this.options.accountScoped) return
    this.readStates.delete(key)
    this.readStates.set(key, state)
    if (this.readStates.size <= MAX_ENTRIES) return
    for (const [oldest, value] of this.readStates) {
      if (value.fetching) continue
      this.readStates.delete(oldest)
      break
    }
  }

  private notify(): void {
    for (const listener of [...this.listeners]) listener()
  }
}
