/** Workspace removal is irreversible and never inherits consent to slim threads. */
export const WORKSPACE_LOW_BYTES = 10 * 1024 ** 3
export const WORKSPACE_CRITICAL_BYTES = 2 * 1024 ** 3
export const WORKSPACE_RULES_VERSION = 2
export const WORKSPACE_RULES = ['archived', 'merged', 'unchanged', 'inactive'] as const
export type WorkspaceRule = typeof WORKSPACE_RULES[number]
export type WorkspaceRules = {
  selected: WorkspaceRule[]
  idleDays: number
  retentionDays?: number
  lowGiB?: number
  intervalDays?: number // zero means pressure only
  caches?: boolean
  registrations?: boolean
}
export const DEFAULT_WORKSPACE_RULES: WorkspaceRules = { selected: ['merged', 'unchanged'], idleDays: 30 }
export function scheduleFor(rules: WorkspaceRules) {
  return {
    retentionDays: rules.retentionDays ?? 7,
    lowGiB: rules.lowGiB ?? WORKSPACE_LOW_BYTES / 1024 ** 3,
    intervalDays: rules.intervalDays ?? 7,
    caches: rules.caches ?? false,
    registrations: rules.registrations ?? false
  }
}

export type WorkspaceCleanupPreference = {
  rules: WorkspaceRules
  consent?: { version: number; at: string; rules: WorkspaceRules }
  lastScheduledAt?: string
}

export type WorkspaceReason = 'merged' | 'unchanged' | 'protected' | 'active' | 'copies' | 'retained' | 'unverified' |
  'orphan' | 'missing' | 'excluded' | 'changed' | 'cache' | 'dependencies' | 'build' | 'registration' | 'temporary' | 'shared' | 'agentOutput' | 'buildLog'
export type WorkspaceDetail = {
  workspaceId: string; title: string; path: string; bytes: number; branch?: string; updatedAt?: string
  verdict: 'safe' | 'review' | 'keep'; reason: WorkspaceReason
  /** Opaque selection key. No filesystem path or Git token is accepted from the renderer. */
  actionId?: string
  pinned?: boolean
  mergedBranch?: boolean
}
export type WorkspaceCleanupPreview = {
  items: { workspaceId: string; title: string; path: string; bytes: number; matches: WorkspaceRule[] }[]
  skipped: number
  freeBytes?: number
  details?: WorkspaceDetail[]
  previewId?: string
  projects?: { path: string; count: number; bytes: number }[]
  unavailable?: boolean
}
export type WorkspaceRun = { previewId: string; actionIds: string[]; confirmed: true; deleteMergedBranches?: true }
export type WorkspaceIssue = 'unavailable' | 'changed' | 'active' | 'failed' | 'limit' | 'branchKept' | 'interrupted'
export type WorkspaceResult = {
  workspaces: number; estimatedBytes: number; quarantined: number; trashBytes: number; skipped: number
  status?: 'completed' | 'empty' | 'retry' | 'partial' | 'failed'
  issues?: { reason: WorkspaceIssue; workspaceId?: string }[]
  /** Observed change in available bytes on the task volume, not the sum of file sizes. */
  actualBytes?: number
  deletedBranches?: number
}
export type WorkspaceProtection = { threadIds: string[]; workspaceIds: string[]; paths: string[] }

export function validWorkspaceRules(raw: unknown): raw is WorkspaceRules {
  const value = raw as Partial<WorkspaceRules> | null
  if (!value) return false
  const keys = value.selected
  const integer = (n: unknown, min: number, max: number) => typeof n === 'number' && Number.isInteger(n) && n >= min && n <= max
  return Array.isArray(keys) && keys.length > 0 && keys.length <= WORKSPACE_RULES.length &&
    keys.every(key => WORKSPACE_RULES.includes(key)) && new Set(keys).size === keys.length &&
    integer(value.idleDays, 2, 3650) && (value.retentionDays === undefined || integer(value.retentionDays, 2, 3650)) &&
    (value.lowGiB === undefined || integer(value.lowGiB, 6, 100)) &&
    (value.intervalDays === undefined || integer(value.intervalDays, 0, 365)) &&
    (value.caches === undefined || typeof value.caches === 'boolean') &&
    (value.registrations === undefined || typeof value.registrations === 'boolean')
}

export function workspacePreference(raw: unknown): WorkspaceCleanupPreference | undefined {
  const value = raw as Partial<WorkspaceCleanupPreference> | null
  if (!validWorkspaceRules(value?.rules)) return undefined
  const { rules, consent, lastScheduledAt } = value
  if (consent?.version !== WORKSPACE_RULES_VERSION || typeof consent.at !== 'string' || !Number.isFinite(Date.parse(consent.at)) ||
      !validWorkspaceRules(consent.rules) || consent.rules.idleDays !== rules.idleDays ||
      JSON.stringify(scheduleFor(consent.rules)) !== JSON.stringify(scheduleFor(rules)) ||
      consent.rules.selected.length !== rules.selected.length || !rules.selected.every(key => consent.rules.selected.includes(key))) {
    return { rules }
  }
  return { rules, consent, ...(typeof lastScheduledAt === 'string' && Date.parse(lastScheduledAt) >= Date.parse(consent.at) ? { lastScheduledAt } : {}) }
}
