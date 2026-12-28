import { scryptSync } from 'node:crypto'
import { resolve } from 'node:path'
import type { TurnItem, UserTurnItem } from '../contracts/items.js'
import { effectiveHistoryAfterLatestCompaction } from '../loop/compaction-history.js'
import {
  DEFAULT_DELEGATED_MODEL,
  delegatedRouteKey,
  delegatedProviderStateKey,
  sameWorkspaceRoots,
  sha256,
  stableStringify
} from './delegated-session-binding-keys.js'

export { FileDelegatedSessionBindingStore } from './delegated-session-binding-store.js'
export { delegatedRouteKey, delegatedProviderStateKey } from './delegated-session-binding-keys.js'

import type { DelegatedProviderKind, DelegatedSessionRoute } from './delegated-session-route.js'
export type { DelegatedProviderKind, DelegatedContinuationMode, DelegatedSessionRoute } from './delegated-session-route.js'

/**
 * A delegated session displaced by a harness switch. The
 * provider state directory `provider-state/<thread>/<kind>/<key>` stays on
 * disk so a later turn on the same route can resume natively.
 */
export type ParkedSession = DelegatedSessionRoute & {
  /** delegatedRouteKey() of the parked route. */
  key: string
  nativeSessionId?: string
  synchronizedInstructionDigest?: string
  synchronizedHistoryDigest: string
  /** History item count at commit, used by prefix validation on restore. */
  priorItemCount?: number
  lastCommittedTurnId: string
  handoffBriefDigest?: string
  parkedAt: string
}

export type DelegatedSessionBinding = DelegatedSessionRoute & {
  schemaVersion: 2
  threadId: string
  generation: number
  nativeSessionId?: string
  synchronizedInstructionDigest?: string
  synchronizedHistoryDigest: string
  /** History item count at commit, used by prefix validation on restore. */
  priorItemCount?: number
  lastCommittedTurnId: string
  /** Digest of the last injected handoff brief, for audit. */
  handoffBriefDigest?: string
  /** Sessions parked by earlier harness switches; newest last, max 3, ≤7d. */
  parked?: ParkedSession[]
  createdAt: string
  updatedAt: string
}

export type DelegatedSessionPreparation = {
  threadId: string
  generation: number
  route: DelegatedSessionRoute
  priorHistoryDigest: string
  /** Transient receiving-window hint; not route identity or persisted session state. */
  targetWindowTokens?: number
  synchronizedInstructionDigest?: string
  /** Current instruction digest, committed only after a delivered turn. */
  instructionDigest?: string
  nativeSessionId?: string
  resumed: boolean
  /** Undelivered user requests; adapters must send these verbatim, not as a summary. */
  pendingUserMessages?: readonly UserTurnItem[]
  /** Catch-up since the last native checkpoint of a restored parked session. */
  parkedDelta?: {
    lastCommittedTurnId: string
    /** Route that ran most recently before this restore (the switch source). */
    fromRoute?: { providerKind: DelegatedProviderKind; providerId: string; model: string }
  }
  /**
   * The superseded binding's provider coordinates when a rebase switched
   * routes — used to label the handoff brief's 来源 (source) field.
   */
  rebasedFrom?: { providerKind: DelegatedProviderKind; providerId: string; model: string }
  rebaseReason?:
    | 'new'
    | 'route_changed'
    | 'capabilities_changed'
    | 'history_changed'
    | 'native_state_unavailable'
}

export interface DelegatedSessionBindingStore {
  /** Inspection only: no migration, repair, deletion or provider-state writes. */
  peek?(threadId: string): Promise<DelegatedSessionBinding | null>
  load(threadId: string): Promise<DelegatedSessionBinding | null>
  save(binding: DelegatedSessionBinding): Promise<void>
  delete(threadId: string): Promise<void>
  clearProviderState(
    providerKind: DelegatedProviderKind,
    threadId: string,
    routeKey: string
  ): Promise<void>
  /** rm-only variant for evicted/expired parked state — no dir recreation. */
  removeProviderState(
    providerKind: DelegatedProviderKind,
    threadId: string,
    routeKey: string
  ): Promise<void>
  providerStateDir(
    providerKind: DelegatedProviderKind,
    threadId: string,
    routeKey: string
  ): string
}

const BINDING_SCHEMA_VERSION = 2
const PARKED_SESSION_LIMIT = 3
const PARKED_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1_000
const MAX_NATIVE_SESSION_ID_LENGTH = 1_024

export class DelegatedSessionCoordinator {
  private readonly leases = new Map<string, Promise<void>>()

  constructor(
    readonly store: DelegatedSessionBindingStore,
    private readonly nowIso: () => string = () => new Date().toISOString()
  ) {}

  async runExclusive<T>(threadId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.leases.get(threadId) ?? Promise.resolve()
    let release!: () => void
    const current = new Promise<void>((resolveLease) => {
      release = resolveLease
    })
    const tail = previous.catch(() => undefined).then(() => current)
    this.leases.set(threadId, tail)
    await previous.catch(() => undefined)
    try {
      return await operation()
    } finally {
      release()
      if (this.leases.get(threadId) === tail) this.leases.delete(threadId)
    }
  }

  async prepare(input: {
    threadId: string
    route: DelegatedSessionRoute
    priorItems: readonly TurnItem[]
    /** An adapter with compatible native restore can validate a client-version change on resume. */
    allowNativeCapabilityResume?: boolean
    /** Only adapters with lossless pending-request delivery may opt into this. */
    replayPendingUserMessages?: boolean
    /** Observability hook runs before stale provider state is cleared or parked. */
    beforeRebase?: (binding: DelegatedSessionBinding, reason: NonNullable<DelegatedSessionPreparation['rebaseReason']>) => Promise<void>
  }): Promise<DelegatedSessionPreparation> {
    const priorHistoryDigest = delegatedHistoryDigest(input.priorItems)
    const binding = await this.store.load(input.threadId)
    const routeMatches = binding ? sameRoute(binding, input.route) || Boolean(input.allowNativeCapabilityResume &&
      sameRoute({ ...binding, capabilityFingerprint: input.route.capabilityFingerprint }, input.route)) : false
    const portableAligned = Boolean(
      binding &&
      routeMatches &&
      input.route.continuationMode === 'portable' &&
      binding.continuationMode === 'portable' &&
      binding.synchronizedHistoryDigest === priorHistoryDigest
    )
    const canResume = Boolean(
      binding &&
      routeMatches &&
      input.route.continuationMode === 'native' &&
      binding.continuationMode === 'native' &&
      binding.nativeSessionId &&
      (binding.synchronizedHistoryDigest === priorHistoryDigest || (
        input.replayPendingUserMessages && this.prefixMatches(binding, input.priorItems) && delegatedHistoryItems(input.priorItems)
          .slice(binding.priorItemCount).every((item) => item.kind === 'user_message')
      ))
    )
    if (binding && canResume) {
      return {
        threadId: input.threadId,
        generation: binding.generation,
        route: { ...input.route, providerStateKey: delegatedProviderStateKey(binding) },
        priorHistoryDigest,
        nativeSessionId: binding.nativeSessionId,
        synchronizedInstructionDigest: binding.synchronizedInstructionDigest,
        resumed: true,
        // A failed pre-turn resume leaves new user messages after the native
        // checkpoint. Catch up on the same session; do not discard its history.
        ...(binding.synchronizedHistoryDigest !== priorHistoryDigest ? {
          pendingUserMessages: delegatedHistoryItems(input.priorItems).slice(binding.priorItemCount)
            .filter((item): item is UserTurnItem => item.kind === 'user_message')
        } : {})
      }
    }
    if (binding && portableAligned) {
      return {
        threadId: input.threadId,
        generation: binding.generation,
        route: input.route,
        priorHistoryDigest,
        resumed: false
      }
    }
    if (binding) await input.beforeRebase?.(binding, rebaseReason(binding, input.route, priorHistoryDigest))
    if (binding && !routeMatches) {
      // Route switch: park the displaced session (bounded to the newest 3
      // within 7 days), then try to restore a parked session for the new route.
      const now = this.nowIso()
      const pruned = pruneParked(
        [...(binding.parked ?? []), toParkedSession(binding, now)],
        now
      )
      for (const evicted of pruned.evicted) {
        await this.store.removeProviderState(
          evicted.providerKind,
          input.threadId,
          evicted.providerStateKey ?? evicted.key
        )
      }
      const key = delegatedRouteKey(input.route)
      const candidate = pruned.kept.find((entry) => entry.key === key)
      const prefixOk = candidate
        ? this.prefixMatches(candidate, input.priorItems)
        : false
      if (
        candidate &&
        prefixOk &&
        input.route.continuationMode === 'native' &&
        candidate.nativeSessionId
      ) {
        await this.store.save({
          ...binding,
          schemaVersion: BINDING_SCHEMA_VERSION,
          parked: pruned.kept.filter((entry) => entry.key !== key),
          updatedAt: now
        })
        return {
          threadId: input.threadId,
          generation: binding.generation + 1,
          route: { ...input.route, providerStateKey: candidate.providerStateKey ?? candidate.key },
          priorHistoryDigest,
          nativeSessionId: candidate.nativeSessionId,
          synchronizedInstructionDigest: candidate.synchronizedInstructionDigest,
          resumed: true,
          parkedDelta: {
            lastCommittedTurnId: candidate.lastCommittedTurnId,
            fromRoute: {
              providerKind: binding.providerKind,
              providerId: binding.providerId,
              model: binding.model
            }
          }
        }
      }
      let retained = pruned.kept
      if (candidate) {
        // Parked but unrestorable (prefix mismatch / non-native route): the
        // fresh session reuses this route key, so drop the stale entry and
        // reset its provider state — the prefix cannot become valid again on
        // an append-only history.
        await this.store.clearProviderState(
          input.route.providerKind,
          input.threadId,
          candidate.providerStateKey ?? key
        )
        retained = pruned.kept.filter((entry) => entry.key !== key)
      }
      await this.store.save({
        ...binding,
        schemaVersion: BINDING_SCHEMA_VERSION,
        parked: retained,
        updatedAt: now
      })
      return {
        threadId: input.threadId,
        generation: binding.generation + 1,
        route: input.route,
        priorHistoryDigest,
        resumed: false,
        rebasedFrom: {
          providerKind: binding.providerKind,
          providerId: binding.providerId,
          model: binding.model
        },
        rebaseReason: rebaseReason(binding, input.route, priorHistoryDigest)
      }
    }
    if (binding) {
      // Same route but rebased in place (capability/history change): stale
      // native state for this exact route must not leak into the fresh
      // generation; parked sessions under other route keys stay parked.
      await this.store.clearProviderState(
        input.route.providerKind,
        input.threadId,
        delegatedProviderStateKey(binding)
      )
    }
    return {
      threadId: input.threadId,
      generation: (binding?.generation ?? 0) + 1,
      route: input.route,
      priorHistoryDigest,
      resumed: false,
      ...(binding
        ? {
            rebasedFrom: {
              providerKind: binding.providerKind,
              providerId: binding.providerId,
              model: binding.model
            }
          }
        : {}),
      rebaseReason: rebaseReason(binding && routeMatches && input.allowNativeCapabilityResume
        ? { ...binding, capabilityFingerprint: input.route.capabilityFingerprint } : binding, input.route, priorHistoryDigest)
    }
  }

  async commit(input: {
    preparation: DelegatedSessionPreparation
    committedItems: readonly TurnItem[]
    lastCommittedTurnId: string
    nativeSessionId?: string
    handoffBriefDigest?: string
  }): Promise<DelegatedSessionBinding> {
    const previous = await this.store.load(input.preparation.threadId)
    if (
      previous &&
      previous.generation > input.preparation.generation
    ) {
      throw new Error('delegated session generation was superseded')
    }
    const now = this.nowIso()
    // Only history through this turn: a message the user queued while the
    // turn ran belongs to the next turn and must not desynchronize it.
    const committed = historyThroughDelegatedTurn(input.committedItems, input.lastCommittedTurnId)
    const nativeSessionId = validNativeSessionId(input.nativeSessionId)
    const continuationMode =
      input.preparation.route.continuationMode === 'native' && nativeSessionId
        ? 'native'
        : 'portable'
    const binding: DelegatedSessionBinding = {
      schemaVersion: BINDING_SCHEMA_VERSION,
      threadId: input.preparation.threadId,
      generation: input.preparation.generation,
      ...input.preparation.route,
      continuationMode,
      ...(nativeSessionId ? { nativeSessionId } : {}),
      synchronizedInstructionDigest: input.preparation.instructionDigest,
      synchronizedHistoryDigest: delegatedHistoryDigest(committed),
      // The prefix check counts the same identity stream the digest hashes.
      priorItemCount: delegatedHistoryItems(committed).length,
      lastCommittedTurnId: input.lastCommittedTurnId,
      ...(input.handoffBriefDigest
        ? { handoffBriefDigest: input.handoffBriefDigest }
        : {}),
      // Parked sessions live on the stored binding — carry them across
      // commits since the preparation only knows the active route.
      ...(previous?.parked?.length ? { parked: previous.parked } : {}),
      createdAt:
        previous?.generation === input.preparation.generation
          ? previous.createdAt
          : now,
      updatedAt: now
    }
    await this.store.save(binding)
    return binding
  }

  /**
   * A native session may catch up only if the canonical prefix it was committed
   * against is still intact: digest the first `priorItemCount` prior items and
   * compare to the checkpoint's synchronized digest.
   */
  private prefixMatches(
    candidate: Pick<ParkedSession, 'priorItemCount' | 'synchronizedHistoryDigest'>,
    priorItems: readonly TurnItem[]
  ): boolean {
    const history = delegatedHistoryItems(priorItems)
    if (
      candidate.priorItemCount === undefined ||
      history.length < candidate.priorItemCount
    ) return false
    return (
      delegatedHistoryDigest(history.slice(0, candidate.priorItemCount)) ===
      candidate.synchronizedHistoryDigest
    )
  }

  async rejectResume(
    preparation: DelegatedSessionPreparation
  ): Promise<DelegatedSessionPreparation> {
    await this.store.clearProviderState(
      preparation.route.providerKind,
      preparation.threadId,
      delegatedProviderStateKey(preparation.route)
    )
    return {
      ...preparation,
      generation: preparation.generation + 1,
      nativeSessionId: undefined,
      resumed: false,
      rebaseReason: 'native_state_unavailable'
    }
  }

  /**
   * A delegated backing process died: drop the stored
   * nativeSessionId and any parked entries that lived on the same connection
   * (same providerKind + providerId + credentialIdentity, regardless of
   * model/workspace since one process hosts many sessions). The next
   * prepare() then rebases with rebaseReason 'native_state_unavailable' and
   * rebuilds portable.
   */
  async markNativeStateUnavailable(input: {
    threadId: string
    providerKind: DelegatedProviderKind
    providerId: string
    credentialIdentity: string
  }): Promise<boolean> {
    const binding = await this.store.load(input.threadId)
    if (!binding) return false
    const onConnection = (route: DelegatedSessionRoute) =>
      route.providerKind === input.providerKind &&
      route.providerId === input.providerId &&
      route.credentialIdentity === input.credentialIdentity
    const parked = binding.parked ?? []
    const deadParked = parked.filter(onConnection)
    for (const entry of deadParked) {
      await this.store.removeProviderState(
        entry.providerKind,
        input.threadId,
        entry.providerStateKey ?? entry.key
      )
    }
    const keptParked = parked.filter((entry) => !onConnection(entry))
    const clearActive =
      onConnection(binding) && binding.nativeSessionId !== undefined
    if (!clearActive && deadParked.length === 0) return false
    const { nativeSessionId: _cleared, ...rest } = binding
    const next: DelegatedSessionBinding = {
      ...rest,
      ...(clearActive ? {} : { nativeSessionId: binding.nativeSessionId }),
      parked: keptParked.length ? keptParked : undefined,
      updatedAt: this.nowIso()
    }
    await this.store.save(next)
    return true
  }

  async invalidate(threadId: string): Promise<void> {
    // The local lease orders one Runtime's calls; store.delete() obtains the
    // Manager resource fence required to coordinate separate Runtime instances.
    await this.runExclusive(threadId, () => this.store.delete(threadId))
  }
}

/**
 * Items that make up a delegated session's history identity. Error records are
 * Kun-side notices the Agent never sees, and a failed turn appends its record
 * after the session commit; counting it would discard every native session
 * that survives a failed turn.
 */
function delegatedHistoryItems(items: readonly TurnItem[]): TurnItem[] {
  return items.filter((item) => item.kind !== 'runtime_context_source' && item.kind !== 'error')
}

export function delegatedHistoryDigest(items: readonly TurnItem[]): string {
  const effective = effectiveHistoryAfterLatestCompaction(delegatedHistoryItems(items))
  return sha256(stableStringify(effective.map(digestItem)))
}

export function delegatedCapabilityFingerprint(value: unknown): string {
  return sha256(stableStringify(value))
}

export function delegatedCredentialIdentity(input: {
  providerId: string
  accountId?: string
  credentialSourceId?: string
  credentialSecret?: string
}): string {
  const parts = [
    ...(input.accountId?.trim() ? [`account:${input.accountId.trim()}`] : []),
    ...(input.credentialSourceId?.trim()
      ? [`credential-source:${input.credentialSourceId.trim()}`]
      : []),
    ...(input.credentialSecret?.trim()
      ? [`credential-secret:${input.credentialSecret.trim()}`]
      : [])
  ]
  if (parts.length === 0) {
    parts.push(`provider-config:${input.providerId.trim() || 'default'}`)
  }
  return `scrypt-v1:${credentialIdentityDigest(parts.join('\n'))}`
}

/**
 * Items grouped by turn in turn-creation order (a turn's first item marks its
 * creation). A queued user message is persisted while the previous turn is
 * still streaming, so raw item order interleaves turns; grouping keeps a
 * committed history an exact prefix of every later turn's prior history.
 */
function turnOrderedItems(items: readonly TurnItem[]): { ordered: TurnItem[]; rank: Map<string, number> } {
  const rank = new Map<string, number>()
  for (const item of items) if (!rank.has(item.turnId)) rank.set(item.turnId, rank.size)
  const ordered = items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => rank.get(a.item.turnId)! - rank.get(b.item.turnId)! || a.index - b.index)
    .map((entry) => entry.item)
  return { ordered, rank }
}

/** History a delegated session has seen once `turnId` finished: that turn and every earlier one. */
export function historyThroughDelegatedTurn(items: readonly TurnItem[], turnId: string): TurnItem[] {
  const { ordered, rank } = turnOrderedItems(items)
  const last = rank.get(turnId)
  return last === undefined ? ordered : ordered.filter((item) => rank.get(item.turnId)! <= last)
}

export function priorItemsForDelegatedTurn(
  items: readonly TurnItem[],
  currentTurnId: string
): TurnItem[] {
  const { ordered, rank } = turnOrderedItems(items)
  const current = rank.get(currentTurnId)
  // Later turns (messages queued behind this one) are not history yet.
  const prior = ordered.filter((item) =>
    item.turnId !== currentTurnId && item.kind !== 'runtime_context_source' &&
    (current === undefined || rank.get(item.turnId)! < current)
  )
  const priorGoalKeys = new Set(
    prior
      .filter((item): item is Extract<TurnItem, { kind: 'goal_context' }> => item.kind === 'goal_context')
      .map((item) => item.goalKey ?? item.id)
  )
  // A native provider session does not yet contain a newly materialized goal
  // generation. Include that first current-turn record so prepare() rebases
  // safely. For later turns of the same generation, the one thread-level
  // context is already in `prior`; omitting it preserves native resumption.
  // Other current-turn items remain omitted because the live user request is
  // sent separately by each delegated runtime.
  return [
    ...prior,
    ...ordered.filter((item) =>
      item.turnId === currentTurnId &&
      item.kind === 'goal_context' &&
      !priorGoalKeys.has(item.goalKey ?? item.id)
    )
  ]
}

function toParkedSession(
  binding: DelegatedSessionBinding,
  parkedAt: string
): ParkedSession {
  return {
    key: delegatedRouteKey(binding),
    providerKind: binding.providerKind,
    providerId: binding.providerId,
    credentialIdentity: binding.credentialIdentity,
    workspace: binding.workspace,
    ...(binding.additionalWorkspaceRoots?.length
      ? { additionalWorkspaceRoots: [...binding.additionalWorkspaceRoots] }
      : {}),
    model: binding.model,
    modelScope: binding.modelScope,
    providerStateKey: delegatedProviderStateKey(binding),
    capabilityFingerprint: binding.capabilityFingerprint,
    continuationMode: binding.continuationMode,
    ...(binding.nativeSessionId ? { nativeSessionId: binding.nativeSessionId } : {}),
    synchronizedInstructionDigest: binding.synchronizedInstructionDigest,
    synchronizedHistoryDigest: binding.synchronizedHistoryDigest,
    ...(binding.priorItemCount !== undefined
      ? { priorItemCount: binding.priorItemCount }
      : {}),
    lastCommittedTurnId: binding.lastCommittedTurnId,
    ...(binding.handoffBriefDigest
      ? { handoffBriefDigest: binding.handoffBriefDigest }
      : {}),
    parkedAt
  }
}

/**
 * Bound the parked list to the newest PARKED_SESSION_LIMIT entries younger
 * than PARKED_SESSION_TTL_MS. Later duplicates of the same route key replace
 * earlier ones. Returns the retained list plus every evicted entry so the
 * caller can remove their provider-state directories.
 */
function pruneParked(
  list: readonly ParkedSession[],
  nowIso: string
): { kept: ParkedSession[]; evicted: ParkedSession[] } {
  const byKey = new Map<string, ParkedSession>()
  for (const entry of list) {
    byKey.delete(entry.key)
    byKey.set(entry.key, entry)
  }
  const cutoff = Date.parse(nowIso) - PARKED_SESSION_TTL_MS
  const fresh: ParkedSession[] = []
  const evicted: ParkedSession[] = []
  for (const entry of byKey.values()) {
    const parkedAtMs = Date.parse(entry.parkedAt)
    if (Number.isFinite(parkedAtMs) && parkedAtMs >= cutoff) {
      fresh.push(entry)
    } else {
      evicted.push(entry)
    }
  }
  const overflow = Math.max(0, fresh.length - PARKED_SESSION_LIMIT)
  return {
    kept: fresh.slice(overflow),
    evicted: [...evicted, ...fresh.slice(0, overflow)]
  }
}

function sameRoute(
  binding: DelegatedSessionBinding,
  route: DelegatedSessionRoute
): boolean {
  return binding.providerKind === route.providerKind &&
    binding.providerId === route.providerId &&
    binding.credentialIdentity === route.credentialIdentity &&
    binding.workspace === route.workspace &&
    sameWorkspaceRoots(binding.additionalWorkspaceRoots, route.additionalWorkspaceRoots) &&
    sameModel(binding, route) &&
    binding.capabilityFingerprint === route.capabilityFingerprint &&
    binding.continuationMode === route.continuationMode
}

/**
 * The model only identifies a session for routes that pin it. The route being
 * asked for decides, not the stored binding: an older binding of the same
 * transport holds a native session that takes any model just the same.
 *
 * Moving to the Agent's default model is the exception. A live session keeps
 * the last model it ran with and "no model" is never sent to it, so the
 * default can only be had from a fresh session.
 */
function sameModel(
  binding: Pick<DelegatedSessionBinding, 'model'>,
  route: Pick<DelegatedSessionRoute, 'model' | 'modelScope'>
): boolean {
  if (binding.model === route.model) return true
  return route.modelScope === 'session' && route.model !== DEFAULT_DELEGATED_MODEL
}

function rebaseReason(
  binding: DelegatedSessionBinding | null,
  route: DelegatedSessionRoute,
  historyDigest: string
): NonNullable<DelegatedSessionPreparation['rebaseReason']> {
  if (!binding) return 'new'
  if (
    binding.providerKind !== route.providerKind ||
    binding.providerId !== route.providerId ||
    binding.credentialIdentity !== route.credentialIdentity ||
    binding.workspace !== route.workspace ||
    !sameModel(binding, route) ||
    binding.continuationMode !== route.continuationMode
  ) return 'route_changed'
  if (!sameWorkspaceRoots(binding.additionalWorkspaceRoots, route.additionalWorkspaceRoots)) {
    return 'route_changed'
  }
  if (binding.capabilityFingerprint !== route.capabilityFingerprint) {
    return 'capabilities_changed'
  }
  if (binding.synchronizedHistoryDigest !== historyDigest) return 'history_changed'
  return 'native_state_unavailable'
}

/**
 * Conversational identity only: which items exist, in which turn, and what
 * the user said. Status, timing and tool payload fields are rewritten after a
 * turn commits (an abort cancels a pending question, tool rows finalize), and
 * hashing them made every such follow-up discard the native session and
 * re-send a full handoff to the same Agent.
 */
function digestItem(item: TurnItem): unknown {
  const record = item as TurnItem & { text?: unknown; goalKey?: unknown }
  return {
    id: item.id,
    turnId: item.turnId,
    kind: item.kind,
    ...(item.kind === 'user_message' && typeof record.text === 'string' ? { text: record.text } : {}),
    ...(item.kind === 'goal_context' && typeof record.goalKey === 'string' ? { goalKey: record.goalKey } : {})
  }
}

function credentialIdentityDigest(value: string): string {
  return scryptSync(value, 'kun-delegated-session-credential-identity-v1', 32).toString('hex')
}

function validNativeSessionId(value: string | undefined): string | undefined {
  const normalized = value?.trim()
  return normalized && normalized.length <= MAX_NATIVE_SESSION_ID_LENGTH
    ? normalized
    : undefined
}

export function delegatedSessionRoot(dataDir: string): string {
  return resolve(dataDir, 'delegated-sessions')
}
