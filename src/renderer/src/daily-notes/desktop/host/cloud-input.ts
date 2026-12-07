/**
 * Feeds the approved compact toolbar from the real notebook bridge.
 *
 * Rules encoded here:
 * - local save state and cloud state stay independent;
 * - raw IPC rejections are passed through unformatted so the toolbar classifies
 *   them by machine code instead of printing process text;
 * - `syncing` is never inferred from queued items, only from observed work;
 * - the organization scope is the cloud identity, never the draft scope.
 */
import type { DailyCloudAction } from '@shared/daily-notes'
import type { CloudAction, CompactCloudActivity, CompactCloudInput, CompactLocalSave } from '../../compact-toolbar'

export type CloudConflictLike = { opId: string; local: string; cloud: string; keep: boolean }

/** Structural subset of the existing `DailyCloudStatus` bridge. */
export type CloudStatusLike = {
  identity?: string | undefined
  scope?: string | undefined
  signedIn: boolean
  enabled: boolean
  pending: number
  conflicts: readonly CloudConflictLike[]
  recovery: number
  omitted: number
  pause: string | null
  lastSync: number | null
}

export type CloudBridgeLike =
  | {
      cloudStatus?: () => Promise<CloudStatusLike>
      configureCloud?: (action: DailyCloudAction, identity: string) => Promise<void>
    }
  | null
  | undefined

export type CloudCapabilities = {
  configure?: boolean
  privacy?: boolean
  recovery?: boolean
  retry?: boolean
}

export function cloudCapabilities(bridge: CloudBridgeLike): CloudCapabilities {
  const readable = typeof bridge?.cloudStatus === 'function'
  const writable = readable && typeof bridge?.configureCloud === 'function'
  return { configure: writable, privacy: writable, recovery: writable, retry: readable }
}

/**
 * `enabling` only while a configure call is genuinely in flight. Queued items
 * alone never claim to be syncing.
 */
export function cloudActivity(configuring: boolean): CompactCloudActivity {
  return configuring ? 'enabling' : 'idle'
}

export function compactCloudInput(input: {
  status?: CloudStatusLike | null
  error?: unknown
  configuring?: boolean
}): CompactCloudInput {
  const view: CompactCloudInput = {
    status: input.status ?? null,
    activity: cloudActivity(Boolean(input.configuring))
  }
  // Kept raw: the toolbar derives a machine code and shows its own copy.
  if (input.error !== undefined) view.error = input.error
  return view
}

/** Reading status never enables, resumes or uploads anything. */
export async function refreshCloudStatus(bridge: CloudBridgeLike): Promise<CloudStatusLike | null> {
  if (typeof bridge?.cloudStatus !== 'function') return null
  return bridge.cloudStatus()
}

/** The organization store is keyed by notebook identity, not by draft scope. */
export function organizationScope(status?: CloudStatusLike | null): string | null {
  const identity = status?.identity
  return typeof identity === 'string' && identity.length > 0 ? identity : null
}

export function localSaveStatus(page?: { status?: string } | null): CompactLocalSave {
  switch (page?.status) {
    case 'saving':
      return 'saving'
    case 'saved':
      return 'saved'
    case 'error':
      return 'error'
    case 'conflict':
      return 'conflict'
    default:
      return 'idle'
  }
}

/**
 * Maps one toolbar cloud action onto the real bridge. `retry-status` only reads
 * status: refreshing must never enable, resume or upload anything.
 */
export function cloudActionHandler(input: {
  capabilities: CloudCapabilities
  configure?: (action: DailyCloudAction, identity: string) => Promise<void>
  refresh?: () => Promise<void>
  identity?: string | null
}): (action: CloudAction) => Promise<void> {
  return async action => {
    if (action.kind === 'retry-status') {
      if (input.capabilities.retry) await input.refresh?.()
      return
    }
    if (!input.capabilities.configure || !input.configure || !input.identity) return
    if (action.kind === 'resolve-conflict') {
      if (!action.opId) return
      await input.configure({ opId: action.opId, keepLocal: Boolean(action.keepLocal) }, input.identity)
      return
    }
    await input.configure(action.kind, input.identity)
  }
}

/**
 * A local save is not cloud progress: the two labels are derived separately so
 * a saved draft can never read as an already synced notebook.
 */
export function notebookStatusLabels(input: {
  page?: { status?: string } | null
  status?: CloudStatusLike | null
  error?: unknown
}): { local: CompactLocalSave; cloud: CompactCloudInput; pending: number } {
  return {
    local: localSaveStatus(input.page),
    cloud: compactCloudInput({ status: input.status, error: input.error }),
    pending: input.status?.pending ?? 0
  }
}
