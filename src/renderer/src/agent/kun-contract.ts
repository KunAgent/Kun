import type { ContextSnapshotEvent } from '../../../../kun/src/contracts/context-snapshot'
import type { RoomThreadSource } from '@shared/rooms-api'
import type { ComposerContextAttachment } from '@kun/extension-api'
import type { CoreRuntimeEventJson, CoreTurnJson } from './kun-contract-runtime'
import type { DesignTaskProfile } from './design-task-profile'
import type { AdeExecutionConfigSnapshot } from '@shared/ade-execution-config'

export type CoreComposerContextAttachmentJson = ComposerContextAttachment

export type CoreThreadStatus = 'idle' | 'running' | 'archived' | 'deleted'
export type CoreTurnStatus = 'queued' | 'running' | 'completed' | 'failed' | 'aborted'
export type CoreItemStatus =
  | 'pending'
  | 'running'
  | 'completed'
  | 'failed'
  | 'aborted'
  | 'allowed'
  | 'denied'
  | 'expired'
  | string

export type CoreThreadSummaryJson = {
  historyRefId?: string
  roomContext?: RoomThreadSource
  id: string
  title: string
  /** Durable product surface that owns the thread. Absent for legacy Code threads. */
  agentSurface?: 'code' | 'write' | 'design'
  /** Owning workspace mode ('code' | 'ade'); absent counts as 'code'. */
  workspaceMode?: 'code' | 'ade'
  collaboration?: { enabled: boolean; everEnabled?: boolean }
  executionConfig?: AdeExecutionConfigSnapshot
  /** Immutable Code/Design mode derived from the first accepted turn. */
  lockedTaskSurface?: 'code' | 'write' | 'design'
  designProfile?: DesignTaskProfile
  designCloneOperation?: {
    operationId: string
    kind: 'fork' | 'resume'
    sourceId: string
  }
  /** Whether the title is auto/provisional (see ThreadSchema.titleAuto on the core). */
  titleAuto?: boolean
  /** Optional whole-conversation summary produced by the summarize route. */
  summary?: string
  workspace?: string
  additionalWorkspaces?: string[]
  knowledgeBases?: Array<{
    id: string
    root: string
    name: string
    source: 'write-workspace'
    access: 'read-only'
  }>
  model: string
  mode: string
  status: CoreThreadStatus
  /** Rebuildable event-log high-water mark available on lean list responses. */
  latestSeq?: number
  /** Accepted turns; absent on runtimes or index rows that predate it. */
  turnCount?: number
  approvalPolicy?: string
  sandboxMode?: string
  approvalReviewer?: string
  modelRequestCaptureEnabled?: boolean
  pinned?: boolean
  providerId?: string
  /** Explicit harness identity inherited by new turns. */
  harnessId?: string
  /** Host-managed task workspace bound to this thread. */
  taskWorkspaceId?: string
  agentId?: string
  systemPrompt?: string
  relation?: 'primary' | 'fork' | 'side' | 'task'
  parentThreadId?: string
  /** Host-written: the suggestion-card task a `task` session runs. */
  taskOrigin?: { intentId: string; taskId: string; index: number; total: number }
  /** Host-written ADE worker binding; absent for normal threads. */
  executionUnit?: {
    kind: 'worker'
    teamId: string
    managerThreadId: string
    label: string
    role?: string
    lifecycle: 'persistent' | 'ephemeral'
    taskWorkspaceId?: string
    control: 'manager' | 'user'
  }
  /** Host-written: a bot Agent started this Code/Work session on the user's behalf. */
  workbenchOrigin?: { kind: 'bot'; roomId: string; linkId: string; agentId: string; agentName: string; messageId?: string }
  planBuildRunId?: string
  forkedFromThreadId?: string
  forkedFromTitle?: string
  forkedAt?: string
  forkedFromMessageCount?: number
  forkedFromTurnCount?: number
  forkedFromTurnId?: string
  goal?: CoreThreadGoalJson | null
  todos?: CoreThreadTodoListJson | null
  scheduledTurnCount?: number
  nextScheduledTurnAt?: string
  missedScheduledTurnCount?: number
  createdAt: string
  activityAt?: string
  updatedAt: string
}

export type CoreThreadJson = CoreThreadSummaryJson & {
  contextSnapshot?: ContextSnapshotEvent | null
  harnessSessionState?: CoreRuntimeEventJson | null
  turns?: CoreTurnJson[]
  latestSeq?: number
  /** Request ids the runtime is still actively awaiting (live ask-user gate). */
  pendingUserInputIds?: string[]
  /** Approval ids the runtime is still actively awaiting (live approval gate). */
  pendingApprovalIds?: string[]
}

export type CoreThreadTimelineJson = CoreThreadJson & {
  activeTurn?: Omit<CoreTurnJson, 'items'> | null
  latestTurn?: Omit<CoreTurnJson, 'items'> | null
  timeline: {
    target?: { turnId: string; itemId?: string; previousCursor?: string; nextCursor?: string }
    nextCursor?: string
    hasMore: boolean
    itemCount: number
    itemBytes: number
  }
}

export type CoreThreadRuntimeStateJson = {
  schemaVersion?: number
  id: string
  status: string
  updatedAt: string
  latestSeq: number
  replayFloorSeq?: number
  /** Omitted by legacy owners; do not confuse omission with a live empty gate. */
  pendingUserInputIds?: string[]
  activeTurn?: { id: string; status: string; orchestration: 'direct' | 'graph' } | null
  latestTurn: {
    id: string
    status: string
    finishedAt?: string
    orchestration: 'direct' | 'graph'
  } | null
}

export type CoreThreadRuntimeStateBatchResponseJson = {
  results: Array<
    | { id: string; ok: true; state: CoreThreadRuntimeStateJson }
    | {
        id: string
        ok: false
        error: { code: 'not_found' | 'unavailable'; message: string }
      }
  >
}

export type CoreAttachmentMetadataJson = {
  id: string
  name: string
  kind?: 'image' | 'document'
  mimeType: string
  byteSize: number
  hash: string
  width?: number
  height?: number
  documentText?: string
  documentFormat?: 'pdf' | 'docx' | 'xlsx' | 'pptx' | 'text' | 'csv' | 'json' | 'xml'
  sourceSha256?: string
  pageCount?: number
  truncated?: boolean
  localFilePath?: string
  textFallback?: CoreAttachmentTextFallbackJson
  visualPreview?: CoreAttachmentTextFallbackJson
  threadIds?: string[]
  workspaces?: string[]
  createdAt: string
  updatedAt: string
}

export type CoreAttachmentTextFallbackJson = {
  dataBase64: string
  mimeType: string
  byteSize: number
  width?: number
  height?: number
  wasCompressed?: boolean
}

export type CoreUserFileReferenceJson = {
  path: string
  relativePath: string
  name: string
  kind?: 'file' | 'directory'
}

export type CoreAttachmentDiagnosticsJson = {
  enabled: boolean
  rootDir: string
  count: number
  totalBytes: number
}

export type CoreMemoryRecordJson = {
  timelineManaged?: true
  timelinePending?: number
  timelineUnresolved?: true
  timelineBodyUnavailable?: true
  timelineFrom?: number
  timelineUntil?: number
  schemaVersion?: 2
  revision?: number
  history?: CoreMemoryHistoryJson[]
  consolidation?: CoreMemoryConsolidationJson
  id: string
  content: string
  scope: 'user' | 'workspace' | 'project'
  workspace?: string
  project?: string
  projectIdentity?: string
  sourceThreadId?: string
  sourceTurnId?: string
  tags?: string[]
  confidence?: number
  type?: 'fact' | 'preference' | 'decision' | 'episode' | 'relationship' | 'insight'
  authority?: 'reference' | 'directive'
  importance?: number
  observedAt?: string
  validFrom?: string
  validTo?: string
  expiresAt?: string
  supersedes?: string
  supersededAt?: string
  correctedFrom?: string
  sources?: CoreMemorySourceEvidenceJson[]
  createdAt: string
  updatedAt: string
  disabledAt?: string
  deletedAt?: string
}

export type CoreMemorySourceEvidenceJson = {
  id: string
  kind: 'user' | 'tool' | 'inference' | 'file' | 'web' | 'imported' | 'legacy'
  threadId?: string
  turnId?: string
  itemId?: string
  locator?: string
  excerpt?: string
  contentHash?: string
  receiptId?: string
  repositorySha?: string
  artifactIds?: string[]
  outcome?: 'succeeded' | 'failed' | 'aborted' | 'unknown'
  trust: 'explicit-user' | 'observed' | 'inferred' | 'imported' | 'legacy'
}

export type CoreMemoryConsolidationJson = {
  sourceMemoryIds: string[]
  reason: string
  evidenceStatus: 'observed-success' | 'observed-failure' | 'aborted' | 'unverified' | 'user-stated'
  sourceSessionIds: string[]
}

export type CoreMemoryHistoryJson = {
  revision: number
  changedAt: string
  operation: 'create' | 'update' | 'disable' | 'restore' | 'forget' | 'rollback' | 'supersede'
  snapshot: Pick<CoreMemoryRecordJson, 'content' | 'tags' | 'type' | 'authority' | 'confidence' |
    'importance' | 'sources' | 'observedAt' | 'expiresAt' | 'validFrom' | 'validTo' | 'disabledAt' | 'consolidation'>
}

export type CorePendingMemoryCandidateJson = {
  schemaVersion: 1
  id: string
  fingerprint: string
  threadId: string
  turnId: string
  target: { scope: 'workspace'; workspace: string }
  candidate: {
    content: string
    type: NonNullable<CoreMemoryRecordJson['type']>
    confidence: number
    importance: number
    observedAt: string
    tags: string[]
    sources: CoreMemorySourceEvidenceJson[]
  }
  proposedAction:
    | { action: 'create' }
    | { action: 'update' | 'supersede'; memoryId: string; targetUpdatedAt: string; targetFingerprint?: string }
  status: 'pending' | 'applying' | 'allowed' | 'denied' | 'timed-out' |
    'expired' | 'withdrawn' | 'conflicted' | 'failed'
  createdAt: string
  expiresAt: string
  history: Array<{ status: string; at: string; reason?: string }>
  applyReceipt?: { operationId: string; expectedMemoryId: string; targetUpdatedAt?: string }
  memoryId?: string
}

export type CoreThreadGoalStatusJson =
  | 'active'
  | 'paused'
  | 'blocked'
  | 'usageLimited'
  | 'budgetLimited'
  | 'complete'

export type CoreThreadGoalJson = {
  threadId: string
  objective: string
  status: CoreThreadGoalStatusJson
  tokenBudget?: number | null
  tokensUsed: number
  timeUsedSeconds: number
  createdAt: string
  updatedAt: string
}

export type CoreThreadGoalResponseJson = {
  goal: CoreThreadGoalJson | null
}

export type CoreClearThreadGoalResponseJson = {
  cleared: boolean
}

export type CoreThreadTodoStatusJson = 'pending' | 'in_progress' | 'completed'

export type CoreThreadTodoSourceJson = {
  kind: 'plan'
  planId: string
  relativePath: string
  ordinal: number
  contentHash: string
}

export type CoreThreadTodoItemJson = {
  id: string
  content: string
  status: CoreThreadTodoStatusJson
  taskStatus?: 'pending' | 'running' | 'waiting' | 'blocked' | 'paused' | 'succeeded' | 'failed' | 'cancelled'
  taskRevision?: number
  ownerThreadId?: string
  reason?: string
  source?: CoreThreadTodoSourceJson
  createdAt: string
  updatedAt: string
}

export type CoreThreadTodoListJson = {
  threadId: string
  revision?: number
  items: CoreThreadTodoItemJson[]
  updatedAt: string
}

export type CoreThreadTodosResponseJson = {
  todos: CoreThreadTodoListJson | null
}

export type CoreClearThreadTodosResponseJson = {
  cleared: boolean
}

export type CoreMemoryDiagnosticsJson = {
  enabled: boolean
  rootDir: string
  activeCount: number
  tombstoneCount: number
  lastInjectedIds?: string[]
  recentFeedback?: { memoryId: string; retrieved: number; confirmed: number; corrected: number; signals?: Record<string, number> }[]
  canonicalCount?: number
  malformedCount?: number
  indexState?: 'disabled' | 'ready' | 'backfilling' | 'degraded' | 'filesystem'
  indexSchemaVersion?: number
  indexedCount?: number
  staleCount?: number
  backfill?: { running: boolean; scanned: number; remaining: number }
  degradedReason?: string
  feedback?: {
    enabled: boolean
    state: 'disabled' | 'ready' | 'degraded'
    projection: 'missing' | 'ready' | 'rebuilding' | 'degraded'
    eventCount: number
    aggregateCount: number
    duplicateCount: number
    malformedCount: number
    lastCheckpointAt?: string
    degradedReason?: string
  }
  directiveCount?: number
  lastDirectiveInjection?: {
    ids: string[]
    excludedByBudget: string[]
    truncatedIds: string[]
    characters: number
  }
  lastRetrieval?: {
    shadow?: { compared: number; selected: number; overlap: number; additional?: number; topChanged: boolean; characters: number; elapsedMs: number }
    timestamp: string
    mode: 'sqlite-fts5' | 'filesystem-fallback'
    queryTokenCount: number
    queryTokensTruncated: boolean
    candidateCount: number
    filtered: { scope: number; lifecycle: number; irrelevant: number; duplicate?: number; conflicting?: number }
    rankings: Array<{
      memoryId: string
      revision?: number
      channel: 'fts5' | 'type-affinity' | 'filesystem'
      features: {
        lexical: number
        concept?: number
        scopeAffinity: number
        typeAffinity: number
        freshness: number
        importance: number
        confidence: number
        finalScore: number
      }
      selected: boolean
    }>
    selectedIds: string[]
    excludedByPromptBudget: string[]
    truncatedIds: string[]
    selectedCharacters: number
    recordLimit: number
    promptCharacterBudget: number
    rankingWeights: Record<string, number>
  }
}

export type CoreMemoryConfirmResultJson = {
  memoryId: string
  eventId: string
  confirmedAt: string
  replayed: boolean
}

export type CoreMemoryCorrectResultJson = {
  previousMemoryId: string
  replacementMemoryId: string
  eventId: string
  correctedAt: string
  replayed: boolean
}

export type CoreRuntimeCapabilityStateJson = {
  status: 'available' | 'disabled' | 'unavailable' | 'interaction-required'
  enabled: boolean
  available: boolean
  reason?: string
}

export type CoreRuntimeCapabilityManifestJson = {
  contractVersion: number
  model: {
    id: string
    inputModalities: Array<'text' | 'image'>
    outputModalities: Array<'text' | 'image'>
    supportsToolCalling: boolean
    contextWindowTokens?: number
    messageParts: Array<'text' | 'image_url' | 'input_image'>
  }
  cli: Record<'serve' | 'run' | 'chat' | 'exec', CoreRuntimeCapabilityStateJson>
  mcp: CoreRuntimeCapabilityStateJson & {
    configuredServers: number
    connectedServers: number
    toolCount: number
    search?: {
      enabled: boolean
      mode: 'direct' | 'search' | 'auto'
      active: boolean
      indexedToolCount: number
      advertisedToolCount: number
    }
  }
  web: CoreRuntimeCapabilityStateJson & {
    fetch: CoreRuntimeCapabilityStateJson
    search: CoreRuntimeCapabilityStateJson
    provider?: string
  }
  skills: CoreRuntimeCapabilityStateJson & {
    configuredRoots: number
    discoveredSkills: number
  }
  /** Optional so the GUI keeps working against older Kun builds without the capability. */
  instructions?: CoreRuntimeCapabilityStateJson & {
    lastSourceCount?: number
    lastInjectedBytes?: number
  }
  subagents: CoreRuntimeCapabilityStateJson & {
    useExistingAgents?: boolean
    maxParallel: number
    proactiveRetry?: { enabled: boolean; maxAttempts: number }
    defaultToolPolicy?: 'readOnly' | 'inherit'
    defaultProfile?: string
    profiles?: Array<{ name: string; model?: string; toolPolicy: 'readOnly' | 'inherit' }>
  }
  attachments: CoreRuntimeCapabilityStateJson & {
    maxImageBytes: number
    maxImageDimension: number
    allowedMimeTypes: string[]
    allowedDocumentMimeTypes?: string[]
    maxDocumentBytes?: number
    maxDocumentTextChars?: number
    textFallbackMaxBase64Bytes?: number
    textFallbackMaxImageDimension?: number
    textFallbackPreferredMimeType?: string
  }
  memory: CoreRuntimeCapabilityStateJson & {
    scopes: Array<'user' | 'workspace' | 'project'>
    maxInjectedRecords: number
  }
  /** Optional so the GUI keeps working against older Kun builds without the capability. */
  imageGen?: CoreRuntimeCapabilityStateJson & {
    model?: string
    supportsReferenceEdit?: boolean
  }
  speechGen?: CoreRuntimeCapabilityStateJson & {
    model?: string
  }
  musicGen?: CoreRuntimeCapabilityStateJson & {
    model?: string
  }
  videoGen?: CoreRuntimeCapabilityStateJson & {
    model?: string
  }
  computerUse?: CoreRuntimeCapabilityStateJson & {
    mode?: 'auto' | 'always' | 'off'
  }
  browserUse?: CoreRuntimeCapabilityStateJson & {
    mode?: 'public' | 'local-development'
  }
}

export * from './kun-contract-runtime'
export * from './kun-contract-approval'
