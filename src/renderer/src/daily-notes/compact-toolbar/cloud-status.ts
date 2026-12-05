import { compactToolbarCopy, type CompactToolbarCopy } from './copy'

/** Local save state is owned by the notebook editor, never by cloud status. */
export type CompactLocalSave = 'idle' | 'saving' | 'saved' | 'error' | 'conflict'

export type CompactCloudConflict = {
  opId: string
  local: string
  cloud: string
  keep: boolean
}

/** Narrow structural subset of the existing DailyCloudStatus bridge. */
export type CompactCloudStatus = {
  identity?: string
  signedIn: boolean
  bound?: boolean
  enabled: boolean
  pending: number
  conflicts: readonly CompactCloudConflict[]
  recovery: number
  omitted: number
  pause: string | null
  lastSync: number | null
}

export type CompactCloudActivity = 'idle' | 'enabling' | 'syncing'

export type CompactCloudInput = {
  status?: CompactCloudStatus | null
  /** Raw IPC rejection; its text is never displayed. */
  error?: unknown
  /** `syncing` must come from observed work, never from queued items alone. */
  activity?: CompactCloudActivity
}

export type CloudCapabilities = {
  configure?: boolean
  privacy?: boolean
  recovery?: boolean
  /** The host can read cloudStatus. Refresh never calls configureCloud. */
  retry?: boolean
}

export type CloudFailureKind =
  | 'permission-unconfirmed'
  | 'membership-required'
  | 'expired'
  | 'client-blocked'
  | 'paused'
  | 'account-changed'
  | 'login-required'
  | 'service-unavailable'
  | 'unknown'

export type CompactCloudPhase =
  | 'reading'
  | 'off'
  | 'signed-out'
  | 'enabling'
  | 'pending'
  | 'syncing'
  | 'synced'
  | 'enabled-unsynced'
  | 'conflict'
  | CloudFailureKind

/** `configureCloud(action, identity)` except `retry-status`, which only re-reads status. */
export type CloudActionKind = 'enable' | 'pause' | 'privacy' | 'recovery' | 'retry-status' | 'resolve-conflict'

export type CloudAction = {
  kind: CloudActionKind
  label: string
  tone: 'primary' | 'secondary' | 'quiet'
  opId?: string
  keepLocal?: boolean
}

export type CompactCloudView = {
  phase: CompactCloudPhase
  tone: 'neutral' | 'progress' | 'success' | 'warning' | 'danger'
  triggerLabel: string
  shortLabel: string
  badge: string
  title: string
  summary: string
  lastSyncLabel?: string
  omittedNote?: string
  optInNote?: string
  conflict?: {
    opId: string
    local: string
    cloud: string
    keepLocal: boolean
    chooseCloudLabel: string
    keepLocalLabel: string
    remaining: number
    localHeading: string
    cloudHeading: string
  }
  actions: readonly CloudAction[]
  privacy: readonly string[]
  retryable: boolean
}

const NETWORK_ERROR = /fetch failed|econn(reset|refused)|etimedout|enotfound|network|offline|socket hang up/i

function errorText(error: unknown): string | undefined {
  if (typeof error === 'string') return error
  if (error instanceof Error) return error.message
  if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string') {
    return error.message
  }
}

/** Extracts a machine code, including the Electron IPC wrapper, but not a free-form message. */
export function cloudErrorCode(error: unknown): string | null {
  const text = errorText(error)?.trim()
  if (!text) return null
  const firstLine = text.split(/\r?\n/, 1)[0].trim()
  const wrapped = /^Error invoking remote method ['"][^'"]+['"]:\s*(?:Error:\s*)?(.+)$/.exec(firstLine)
  const candidate = (wrapped?.[1] ?? firstLine)
    .replace(/^Error:\s*/, '')
    .trim()
    .replace(/^['"]|['"]$/g, '')
  return /^[A-Za-z][A-Za-z0-9_]{2,63}$/.test(candidate) ? candidate : null
}

export function classifyCloudError(error: unknown): CloudFailureKind | null {
  const text = errorText(error)
  if (error == null || text?.trim() === '') return null
  switch (cloudErrorCode(text)?.toLowerCase()) {
    case 'todo_service_not_ready':
    case 'entitlements_unavailable': return 'permission-unconfirmed'
    case 'vip_todo_cloud_sync_required': return 'membership-required'
    case 'vip_expired': return 'expired'
    case 'todo_client_not_allowed': return 'client-blocked'
    case 'todo_sync_paused': return 'paused'
    case 'account_changed': return 'account-changed'
    case 'login_required': return 'login-required'
    case 'todo_unavailable':
    case 'network_error': return 'service-unavailable'
  }
  return text && NETWORK_ERROR.test(text) ? 'service-unavailable' : 'unknown'
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0
}

function syncTime(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null
}

export function formatSyncTime(timestamp: number, locale: string): string {
  try {
    return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(timestamp)
  } catch {
    return new Date(timestamp).toLocaleString()
  }
}

export function localSaveLabel(state: CompactLocalSave, locale = 'zh-CN'): string {
  return compactToolbarCopy(locale).local[state]
}

function toneFor(phase: CompactCloudPhase): CompactCloudView['tone'] {
  switch (phase) {
    case 'off':
    case 'signed-out':
    case 'enabled-unsynced': return 'neutral'
    case 'reading':
    case 'enabling':
    case 'pending':
    case 'syncing': return 'progress'
    case 'synced': return 'success'
    case 'expired': return 'danger'
    default: return 'warning'
  }
}

function chipFor(phase: CompactCloudPhase, copy: CompactToolbarCopy, pending: number, conflicts: number): string {
  const chips = copy.cloud.chips
  switch (phase) {
    case 'off':
    case 'signed-out': return chips.localOnly
    case 'reading': return chips.reading
    case 'enabling': return chips.enabling
    case 'pending': return `${chips.pending} ${pending}`
    case 'syncing': return chips.syncing
    case 'synced': return chips.synced
    case 'enabled-unsynced': return chips.enabled
    case 'conflict': return conflicts > 1 ? `${chips.conflict} ${conflicts}` : chips.conflict
    case 'paused': return chips.paused
    case 'expired': return chips.expired
    case 'membership-required': return chips.membershipRequired
    case 'client-blocked': return chips.clientBlocked
    case 'permission-unconfirmed': return chips.permission
    case 'service-unavailable': return chips.service
    case 'account-changed': return chips.account
    case 'login-required': return chips.login
    case 'unknown': return chips.unknown
  }
}

type ViewParts = {
  title: string
  summary: string
  status: CompactCloudStatus | null
  capabilities: CloudCapabilities
  copy: CompactToolbarCopy
  locale: string
  pending?: number
  conflicts?: readonly CompactCloudConflict[]
  failure?: CloudFailureKind | null
}

function actionsFor(phase: CompactCloudPhase, parts: ViewParts, conflict?: CompactCloudConflict): CloudAction[] {
  const { capabilities, copy: { cloud }, status, failure } = parts
  const actions: CloudAction[] = []
  const currentIdentity = status?.signedIn === true && Boolean(status.identity?.trim())
  const canConfigure = currentIdentity && capabilities.configure === true

  if (conflict?.opId && canConfigure) {
    actions.push({ kind: 'resolve-conflict', label: cloud.chooseCloud, tone: failure ? 'secondary' : 'primary',
      opId: conflict.opId, keepLocal: false })
    if (conflict.keep) {
      actions.push({ kind: 'resolve-conflict', label: cloud.keepLocal, tone: 'secondary',
        opId: conflict.opId, keepLocal: true })
    }
  }
  if (failure && capabilities.retry === true && cloud.failures[failure].retryable) {
    actions.push({ kind: 'retry-status', label: cloud.retryStatus, tone: 'primary' })
  }
  if (canConfigure && status?.enabled === true) {
    actions.push({ kind: 'pause', label: cloud.pause, tone: 'secondary' })
  } else if (canConfigure && status?.enabled === false && (phase === 'off' || (phase === 'conflict' && status.bound === true))) {
    actions.push({ kind: 'enable', label: status.bound ? cloud.resume : cloud.enable,
      tone: phase === 'conflict' ? 'secondary' : 'primary' })
  }
  if (canConfigure && count(status?.recovery) > 0 && capabilities.recovery === true) {
    actions.push({ kind: 'recovery', label: cloud.recovery, tone: 'secondary' })
  }
  if (canConfigure && capabilities.privacy === true) {
    actions.push({ kind: 'privacy', label: cloud.privacyAction, tone: 'quiet' })
  }
  return actions
}

function viewFor(phase: CompactCloudPhase, parts: ViewParts): CompactCloudView {
  const { copy, status } = parts
  const conflicts = parts.conflicts ?? []
  const first = conflicts[0]
  const conflict = first ? {
    opId: String(first.opId ?? ''),
    local: String(first.local ?? ''),
    cloud: String(first.cloud ?? ''),
    keepLocal: first.keep === true,
    chooseCloudLabel: copy.cloud.chooseCloud,
    keepLocalLabel: copy.cloud.keepLocal,
    remaining: conflicts.length - 1,
    localHeading: copy.cloud.conflictLocal,
    cloudHeading: copy.cloud.conflictCloud
  } : undefined
  const lastSync = syncTime(status?.lastSync)
  const omitted = count(status?.omitted)
  const chip = chipFor(phase, copy, count(parts.pending), conflicts.length)
  const actions = actionsFor(phase, parts, first)
  return {
    phase,
    tone: toneFor(phase),
    triggerLabel: `${chip}，${copy.cloud.heading}`,
    shortLabel: chip,
    badge: chip,
    title: parts.title,
    summary: parts.summary,
    ...(lastSync ? { lastSyncLabel: copy.cloud.lastSyncPrefix + formatSyncTime(lastSync, parts.locale) } : {}),
    ...(omitted ? { omittedNote: copy.cloud.omitted(omitted) } : {}),
    ...((phase === 'enabling' || (status?.bound !== true && actions.some(action => action.kind === 'enable')))
      ? { optInNote: copy.cloud.optIn } : {}),
    ...(conflict ? { conflict } : {}),
    actions,
    privacy: actions.some(action => action.kind === 'privacy') ? copy.cloud.privacy : [],
    retryable: actions.some(action => action.kind === 'retry-status')
  }
}

/** A failure, conflict or pending queue cannot be replaced by a historical success. */
export function buildCloudView(input: CompactCloudInput, capabilities: CloudCapabilities = {}, locale = 'zh-CN'): CompactCloudView {
  const copy = compactToolbarCopy(locale)
  const requestFailure = classifyCloudError(input.error)
  const syncFailure = classifyCloudError(input.status?.pause)
  // An identity error from either source invalidates the snapshot, even when another failure is present.
  const isIdentityFailure = (kind: CloudFailureKind | null) => kind === 'account-changed' || kind === 'login-required'
  const identityFailure = isIdentityFailure(requestFailure) ? requestFailure : isIdentityFailure(syncFailure) ? syncFailure : null
  const failure = identityFailure ?? requestFailure ?? syncFailure
  const status = input.status?.signedIn === true && !identityFailure ? input.status : null
  const conflicts = Array.isArray(status?.conflicts) ? status.conflicts : []
  const base = { status, capabilities, copy, locale, conflicts }
  const states = copy.cloud.states
  if (failure) {
    const detail = copy.cloud.failures[failure]
    const summary = !input.status?.identity || identityFailure ? states.reading.summary : detail.detail
    return viewFor(failure, { ...base, title: detail.title, summary, failure })
  }
  if (!input.status) {
    return capabilities.retry === true
      ? viewFor('reading', { ...base, ...states.reading })
      : viewFor('off', { ...base, ...states.off })
  }
  if (!status) return viewFor('signed-out', { ...base, ...states.signedOut })
  if (conflicts.length > 0) {
    return viewFor('conflict', { ...base, title: states.conflict.title(conflicts.length), summary: states.conflict.summary })
  }
  if (input.activity === 'enabling') return viewFor('enabling', { ...base, ...states.enabling })
  if (!status.enabled) {
    return viewFor('off', { ...base, ...(status.bound ? states.paused : states.off) })
  }
  if (input.activity === 'syncing') return viewFor('syncing', { ...base, ...states.syncing })
  const pending = count(status.pending)
  if (pending > 0) {
    return viewFor('pending', { ...base, title: states.pending.title(pending), summary: states.pending.summary, pending })
  }
  return syncTime(status.lastSync)
    ? viewFor('synced', { ...base, ...states.synced })
    : viewFor('enabled-unsynced', { ...base, ...states.unsynced })
}
