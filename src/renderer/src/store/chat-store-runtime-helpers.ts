import { markThreadWorkspacePrepFailed, useTaskWorkspaceStore } from './task-workspace-store'
import { markThreadWorktree, saveThreadWorktreeRegistry } from '../lib/thread-worktree-registry'
import type {
  ChatBlock,
  NormalizedThread,
  RuntimeDisclosureMetadata,
  UserMessageEventPayload
} from '../agent/types'
import {
  applyClientUserMessageSourceMeta,
  isBackgroundShellNoticeUserMessage
} from '@shared/background-shell-notice'
import { normalizeWorkspaceRoot, workspaceRootScopeKey } from '../lib/workspace-path'
import { shouldAutoTitleThread } from '../lib/thread-title'
import { getProvider } from '../agent/registry'
import { ensureThreadBinding } from './review-store'
import type { TaskWorkspaceThreadEvent } from '@shared/task-workspace'
import type { ChatState } from './chat-store-types'
import { emptyLiveProjection } from './chat-store-live-projection'
import { threadHasComposerDraft } from './composer-drafts'
import { composerSpeedState, readThreadComposerSpeed } from './thread-composer-speed'
import { queuedTaskWorkspaceMatches, queuedTaskWorkspaceRequirement, rememberQueuedTaskWorkspace } from './task-workspace-queue-identity'

type ThreadDetailProviderLike = {
  getThreadDetail: (threadId: string) => Promise<{ blocks: ChatBlock[] }>
}

export function threadBelongsToWorkspace(
  thread: { workspace?: string },
  workspaceRoot: string
): boolean {
  const normalizedWorkspace = normalizeWorkspaceRoot(workspaceRoot)
  if (!normalizedWorkspace) return false
  return workspaceRootScopeKey(thread.workspace) === workspaceRootScopeKey(normalizedWorkspace)
}

export function hasPendingRuntimeWork(block: ChatBlock): boolean {
  if (block.kind === 'tool') return block.status === 'running' && !isDetachedSubagentToolBlock(block)
  if (block.kind === 'compaction') return block.status === 'running'
  if (block.kind === 'review') return block.status === 'running'
  if (block.kind === 'approval') return block.status === 'pending'
  if (block.kind === 'approval_review') return block.status === 'in-progress'
  if (block.kind === 'user_input') return block.status === 'pending'
  return false
}

/**
 * True when the live runtime is actively awaiting a user_input answer for one
 * of these blocks (not a stale pending record rehydrated from a finished
 * thread). Shared by the timeline progress row and the top-bar badge so both
 * switch from "running" to "awaiting your input" semantics together.
 */
export function hasLivePendingUserInput(blocks: ChatBlock[]): boolean {
  return blocks.some(
    (block) => block.kind === 'user_input' && block.status === 'pending' && block.live === true
  )
}

export function isDetachedSubagentToolBlock(block: ChatBlock): boolean {
  if (block.kind !== 'tool') return false
  const child = block.meta?.child
  if (child && typeof child === 'object' && (child as Record<string, unknown>).detached === true) {
    return true
  }
  if (!block.detail?.trim()) return false
  try {
    const parsed = JSON.parse(block.detail) as unknown
    return Boolean(parsed && typeof parsed === 'object' && (parsed as Record<string, unknown>).detached === true)
  } catch {
    return false
  }
}

function assistantBlockHasVisibleContent(block: Extract<ChatBlock, { kind: 'assistant' }>): boolean {
  const withoutThink = block.text.replace(/<think>[\s\S]*?(?:<\/think>|$)/g, '').trim()
  return withoutThink.length > 0
}

const TERMINAL_INTERRUPTION_ERROR_CODES = new Set([
  'owner_lease_expired',
  'orphaned_after_restart',
  'turn_step_limit',
  'turn_wall_time_limit',
  'extension_budget_exhausted'
])

export function threadHasPendingRuntimeWork(blocks: ChatBlock[]): boolean {
  let pendingInCurrentTurn = false

  for (const block of blocks) {
    if (block.kind === 'user') {
      if (isBackgroundShellNoticeUserMessage(block)) continue
      pendingInCurrentTurn = false
      continue
    }
    if (hasPendingRuntimeWork(block)) {
      pendingInCurrentTurn = true
      continue
    }
    if (
      pendingInCurrentTurn &&
      (
        (block.kind === 'assistant' && assistantBlockHasVisibleContent(block)) ||
        (block.kind === 'system' && Boolean(block.code && TERMINAL_INTERRUPTION_ERROR_CODES.has(block.code)))
      )
    ) {
      pendingInCurrentTurn = false
    }
  }

  return pendingInCurrentTurn
}

export function settlePendingRuntimeWorkAfterInterrupt(blocks: ChatBlock[]): ChatBlock[] {
  let changed = false
  const next = blocks.map((block): ChatBlock => {
    if (block.kind === 'tool' && block.status === 'running' && !isDetachedSubagentToolBlock(block)) {
      changed = true
      return { ...block, status: 'error' as const }
    }
    if (block.kind === 'compaction' && block.status === 'running') {
      changed = true
      return { ...block, status: 'error' as const }
    }
    if (block.kind === 'review' && block.status === 'running') {
      changed = true
      return { ...block, status: 'error' as const }
    }
    if (block.kind === 'approval' && block.status === 'pending') {
      changed = true
      return { ...block, status: 'error' as const }
    }
    if (block.kind === 'approval_review' && block.status === 'in-progress') {
      changed = true
      return { ...block, status: 'aborted' as const }
    }
    if (block.kind === 'user_input' && block.status === 'pending') {
      changed = true
      return { ...block, status: 'cancelled' as const }
    }
    return block
  })
  return changed ? next : blocks
}

export function threadSnapshotLooksRunning(
  blocks: ChatBlock[],
  threadStatus?: string,
  latestTurnStatus?: string,
  activeTurn?: { id: string; status: string } | null
): boolean {
  const normalizedThreadStatus = normalizedRuntimeStatus(threadStatus)
  if (normalizedThreadStatus === 'archived' || normalizedThreadStatus === 'deleted') return false
  if (activeTurn !== undefined) return Boolean(activeTurn)

  if (latestTurnStatus != null && latestTurnStatus.trim()) {
    if (normalizedThreadStatus === 'idle' && normalizedRuntimeStatus(latestTurnStatus) === 'queued') {
      return false
    }
    return runtimeStatusLooksRunning(latestTurnStatus)
  }
  if (normalizedThreadStatus) {
    return runtimeStatusLooksRunning(normalizedThreadStatus)
  }
  return threadHasPendingRuntimeWork(blocks)
}

export function threadLooksRunning(thread: {
  status?: string
  latestTurnStatus?: string
  activeTurn?: { id: string; status: string } | null
}): boolean {
  return threadSnapshotLooksRunning([], thread.status, thread.latestTurnStatus, thread.activeTurn)
}

export function findLatestUserBlockId(blocks: ChatBlock[]): string | null {
  for (let idx = blocks.length - 1; idx >= 0; idx -= 1) {
    const block = blocks[idx]
    if (block?.kind === 'user') return block.id
  }
  return null
}

// These fields can arrive long after admission, even after a different turn has started.
export function isTurnMetadataUpdate(event: UserMessageEventPayload): boolean {
  return !event.startedAt && Boolean(event.meta?.turnChangedPaths || event.meta?.ultra)
}

export function patchTurnMetadata(blocks: ChatBlock[], event: UserMessageEventPayload): ChatBlock[] {
  const { turnChangedPaths, ultra } = event.meta ?? {}
  const target = blocks.find(block => block.kind === 'user' && block.id === event.itemId) ??
    (ultra && event.turnId ? blocks.find(block => block.kind === 'user' && isOptimisticUserBlockId(block.id) &&
      (block.turnId ?? block.meta?.turnId) === event.turnId) : undefined)
  if (!target) return blocks
  return blocks.map(block => block === target && block.kind === 'user' ? {
    ...block,
    meta: { ...block.meta, ...(turnChangedPaths ? { turnChangedPaths } : {}), ...(ultra ? { ultra } : {}) }
  } : block)
}

export function upsertUserBlock(blocks: ChatBlock[], ev: UserMessageEventPayload): ChatBlock[] {
  const clientMeta: RuntimeDisclosureMetadata = { ...(ev.meta ?? {}) }
  applyClientUserMessageSourceMeta(clientMeta as Record<string, unknown>, ev.text)
  const nextBlock: ChatBlock = {
    kind: 'user',
    id: ev.itemId,
    turnId: ev.turnId,
    createdAt: ev.createdAt,
    text: ev.text,
    ...(ev.modelLabel ? { modelLabel: ev.modelLabel } : {}),
    ...(ev.managedBy ? { managedBy: ev.managedBy } : {}),
    ...(Object.keys(clientMeta).length > 0 ? { meta: clientMeta } : {})
  }
  const existingIndex = blocks.findIndex((block) => block.kind === 'user' && block.id === ev.itemId)
  if (existingIndex < 0) return [...blocks, nextBlock]
  const current = blocks[existingIndex]
  const mergedMeta = mergeRuntimeDisclosureMeta(
    current.kind === 'user' ? current.meta : undefined,
    nextBlock.kind === 'user' ? nextBlock.meta : undefined
  )
  const merged: ChatBlock = {
    ...current,
    ...nextBlock,
    createdAt: current.createdAt ?? nextBlock.createdAt,
    ...(mergedMeta ? { meta: mergedMeta } : {})
  }
  if (merged.kind === 'user') {
    const metaRecord = { ...(merged.meta ?? {}) } as Record<string, unknown>
    applyClientUserMessageSourceMeta(metaRecord, merged.text)
    merged.meta = Object.keys(metaRecord).length > 0 ? (metaRecord as RuntimeDisclosureMetadata) : undefined
  }
  const next = [...blocks]
  next[existingIndex] = merged
  return next
}

function mergeRuntimeDisclosureMeta(
  current: RuntimeDisclosureMetadata | undefined,
  next: RuntimeDisclosureMetadata | undefined
): RuntimeDisclosureMetadata | undefined {
  if (!current && !next) return undefined
  return {
    ...(current ?? {}),
    ...(next ?? {})
  }
}

export function isOptimisticUserBlockId(id: string): boolean {
  return id.startsWith('u-') ||
    id.startsWith('q-') ||
    id.startsWith('graph-steering-')
}

/**
 * Match a late/replayed stable user item to the client bubble created when the
 * request was sent. Stable SSE events may arrive after turn settlement, when
 * `currentTurnUserId` has already been cleared, so identity alone is not
 * available. Display text plus near-identical creation time keeps the fallback
 * scoped to the same submission and still allows intentionally repeated text.
 */
export function matchingOptimisticUserBlockId(
  blocks: ChatBlock[],
  event: UserMessageEventPayload
): string | null {
  const expectedTexts = new Set(
    [event.text, event.meta?.displayText]
      .map((text) => text?.trim())
      .filter((text): text is string => Boolean(text))
  )
  const eventTime = timestampMs(event.createdAt)
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    const block = blocks[index]
    if (block.kind !== 'user' || !isOptimisticUserBlockId(block.id)) continue
    if (!expectedTexts.has(block.text.trim())) continue
    const blockTurnId = block.turnId?.trim() || block.meta?.turnId?.trim()
    if (event.turnId && blockTurnId) {
      if (event.turnId !== blockTurnId) continue
      return block.id
    }
    const blockTime = timestampMs(block.createdAt)
    if (eventTime !== null && blockTime !== null && Math.abs(eventTime - blockTime) <= 60_000) {
      return block.id
    }
  }
  return null
}

function timestampMs(value: string | undefined): number | null {
  if (!value) return null
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : null
}

export function reconcileOptimisticUserBlock(
  blocks: ChatBlock[],
  optimisticId: string,
  runtimeId: string,
  fallbackText?: string,
  modelLabel?: string
): ChatBlock[] {
  return blocks.map((block) => {
    if (block.kind !== 'user' || block.id !== optimisticId) return block
    return {
      ...block,
      id: runtimeId,
      ...(fallbackText && !block.text.trim() ? { text: fallbackText } : {}),
      ...(modelLabel && !block.modelLabel ? { modelLabel } : {})
    }
  })
}

export function collectAssistantTextForTurn(
  blocks: ChatBlock[],
  userBlockId: string,
  liveAssistant: string
): string {
  const userIndex = blocks.findIndex((block) => block.kind === 'user' && block.id === userBlockId)
  if (userIndex < 0) return liveAssistant.trim()
  const parts: string[] = []
  for (let index = userIndex + 1; index < blocks.length; index += 1) {
    const block = blocks[index]
    if (block.kind === 'user') break
    if (block.kind === 'assistant' && block.text.trim()) {
      parts.push(block.text.trim())
    }
  }
  if (liveAssistant.trim()) parts.push(liveAssistant.trim())
  return parts.join('\n\n').trim()
}

export function clearedThreadSelection(): Pick<
  ChatState,
  | 'activeThreadId'
  | 'lastContextSnapshot'
  | 'composerCollaborationEnabled'
  | 'composerSpeedTier'
  | 'composerFastMode'
  | 'threadLoadingId'
  | 'threadRefreshingId'
  | 'threadHistoryCursor'
  | 'threadHasMoreHistory'
  | 'threadHistoryLoading'
  | 'activeThreadRelation'
  | 'activeThreadParentId'
  | 'activeThreadGoal'
  | 'activeThreadTodos'
  | 'blocks'
  | 'lastSeq'
  | 'liveDeltaSeqFloor'
  | 'liveReasoning'
  | 'liveReasoningItemId'
  | 'liveReasoningTurnId'
  | 'liveReasoningCreatedAt'
  | 'liveAssistant'
  | 'liveAssistantItemId'
  | 'liveAssistantTurnId'
  | 'liveAssistantCreatedAt'
  | 'busy'
  | 'busyUnconfirmed'
  | 'currentTurnId'
  | 'currentTurnOrchestration'
  | 'currentTurnUserId'
  | 'currentTurnStartedAtMs'
  | 'turnStartedAtByUserId'
  | 'turnDurationByUserId'
  | 'turnReasoningFirstAtByUserId'
  | 'turnReasoningLastAtByUserId'
  | 'inspectorSelectedId'
  | 'queuedMessages'
> {
  return {
    activeThreadId: null,
    ...composerSpeedState(),
    lastContextSnapshot: null,
    composerCollaborationEnabled: true,
    threadLoadingId: null,
    threadRefreshingId: null,
    threadHistoryCursor: null,
    threadHasMoreHistory: false,
    threadHistoryLoading: false,
    activeThreadRelation: null,
    activeThreadParentId: null,
    activeThreadGoal: null,
    activeThreadTodos: null,
    blocks: [],
    lastSeq: 0,
    ...emptyLiveProjection(),
    busy: false,
    busyUnconfirmed: false,
    currentTurnId: null,
    currentTurnOrchestration: null,
    currentTurnUserId: null,
    currentTurnStartedAtMs: null,
    turnStartedAtByUserId: {},
    turnDurationByUserId: {},
    turnReasoningFirstAtByUserId: {},
    turnReasoningLastAtByUserId: {},
    inspectorSelectedId: null,
    queuedMessages: []
  }
}

export async function findReusableEmptyThreadId(
  state: ChatState,
  provider: ThreadDetailProviderLike,
  workspaceRoot: string,
  isReusableThread: (thread: NormalizedThread) => boolean = () => true
): Promise<string | null> {
  const normalizedWorkspace = normalizeWorkspaceRoot(workspaceRoot)
  if (!normalizedWorkspace) return null
  const usable = (thread: NormalizedThread): boolean =>
    threadBelongsToWorkspace(thread, normalizedWorkspace) &&
    thread.titleAuto !== false && shouldAutoTitleThread(thread) &&
    isThreadAvailableForNewSession(thread) && isReusableThread(thread)
  const activeThread = state.activeThreadId
    ? state.threads.find((thread) => thread.id === state.activeThreadId)
    : null
  if (
    activeThread &&
    usable(activeThread) &&
    activeThreadIsUntouched(state)
  ) {
    return activeThread.id
  }

  const candidates = state.threads
    .filter((thread) => thread.id !== activeThread?.id && usable(thread))
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))

  // The thread list already says which threads never accepted a turn, so New
  // task normally needs no timeline request. Only rows that predate that field
  // are checked, and only the newest few, concurrently.
  const unknown: NormalizedThread[] = []
  for (const thread of candidates) {
    const verdict = listedThreadEmptiness(thread)
    if (verdict === 'empty') return thread.id
    if (verdict === 'unknown') unknown.push(thread)
  }
  const checked = await Promise.all(unknown.slice(0, REUSABLE_THREAD_DETAIL_CHECKS).map(async (thread) => {
    try {
      const { blocks } = await provider.getThreadDetail(thread.id)
      return threadHasUserMessage(blocks) ? null : thread.id
    } catch {
      return null
    }
  }))
  return checked.find((id): id is string => id !== null) ?? null
}

/**
 * A thread is only reusable as a New-session landing page when it never
 * belonged to a workflow: no side/task relation, no room, no bot origin, no
 * team or worker binding, and no running turn. Archiving hides it entirely.
 */
export function isThreadAvailableForNewSession(thread: NormalizedThread): boolean {
  if (thread.archived === true || threadHasComposerDraft(thread.id)) return false
  if (thread.historyRefId || thread.forkedFromThreadId || thread.scheduledTurnCount) return false
  if (!thread.turnCount && readThreadComposerSpeed(thread.id).composerSpeedTier !== 'standard') return false
  if (thread.roomContext || thread.workbenchOrigin || thread.taskOrigin || thread.executionUnit) return false
  if (thread.relation === 'side' || thread.relation === 'task' || thread.relation === 'fork') return false
  if (thread.status && runtimeStatusLooksRunning(thread.status)) return false
  if (thread.latestTurnStatus && runtimeStatusLooksRunning(thread.latestTurnStatus)) return false
  return true
}

/**
 * The selected thread is reusable only while nothing is in flight on it: a
 * queued message, an unconfirmed send, an unfinished tool block, or a pending
 * hydration all mean the user already started something there.
 */
export function activeThreadIsUntouched(
  state: Pick<ChatState,
    'busy' | 'busyUnconfirmed' | 'blocks' | 'queuedMessages' | 'threadLoadingId' |
    'threadRefreshingId' | 'activeThreadId' | 'lastSeq' | 'threads' | 'currentTurnId'>
): boolean {
  if (state.busy || state.busyUnconfirmed || state.currentTurnId) return false
  if (state.queuedMessages.length > 0) return false
  if (state.activeThreadId && state.threadLoadingId === state.activeThreadId) return false
  if (state.activeThreadId && state.threadRefreshingId === state.activeThreadId) return false
  const active = state.threads.find((thread) => thread.id === state.activeThreadId)
  const verdict = active ? listedThreadEmptiness(active) : 'unknown'
  if (verdict === 'used') return false
  // thread_created and metadata updates advance the event cursor before the
  // first message. Only trust a nonzero cursor with an explicitly empty row
  // and an empty projection; legacy rows without a turn count stay guarded.
  if ((state.lastSeq ?? 0) > 0) return verdict === 'empty' && state.blocks.length === 0
  if (threadHasUserMessage(state.blocks)) return false
  return !threadHasPendingRuntimeWork(state.blocks)
}

/** Legacy rows without `turnCount` still need a detail request; cap how many New task may wait on. */
export const REUSABLE_THREAD_DETAIL_CHECKS = 2

/**
 * `turnCount` comes from the list; `latestTurnId` is stamped locally on send,
 * so a list that has not refreshed since a message was sent still counts it.
 * History references and forks can show content that lives outside `turns`.
 */
export function listedThreadEmptiness(thread: NormalizedThread): 'empty' | 'used' | 'unknown' {
  if (thread.latestTurnId || (thread.turnCount ?? 0) > 0) return 'used'
  if (thread.historyRefId || thread.forkedFromThreadId) return 'unknown'
  return thread.turnCount === 0 ? 'empty' : 'unknown'
}

function normalizedRuntimeStatus(status?: string): string {
  return status?.trim().toLowerCase() ?? ''
}

function runtimeStatusLooksRunning(status?: string): boolean {
  const normalized = normalizedRuntimeStatus(status)
  return normalized === 'running'
    || normalized === 'in_progress'
    || normalized === 'queued'
    || normalized === 'started'
}

function threadHasUserMessage(blocks: ChatBlock[]): boolean {
  return blocks.some((block) => block.kind === 'user')
}

const readyWorkspaceBindings = new Map<string, Promise<unknown>>()

/** Ready task workspace: PATCH the binding, patch the thread, drain queue. */
export async function bindReadyTaskWorkspace(
  event: TaskWorkspaceThreadEvent,
  set: (partial: Partial<ChatState> | ((state: ChatState) => Partial<ChatState>)) => void,
  get: () => ChatState,
  stillCurrent: () => boolean = () => true
): Promise<void> {
  if (!stillCurrent() || event.unitId || event.state !== 'ready') return
  const thread = get().threads.find((item) => item.id === event.threadId) ??
    get().adeThreads?.find((item) => item.id === event.threadId)
  if (thread?.taskWorkspaceId && thread.taskWorkspaceId !== event.workspaceId) return
  const path = event.workspace?.path?.trim()
  if (!path) return
  const prep = useTaskWorkspaceStore.getState().prepByThread[event.threadId]
  const requirement = queuedTaskWorkspaceRequirement(event.threadId)
  const identity = { ownerThreadId: event.threadId, workspaceId: event.workspaceId,
    sourceRoot: event.workspace?.sourceRoot ?? prep?.sourceRoot }
  if (requirement && (!queuedTaskWorkspaceMatches(requirement, identity) || !identity.sourceRoot ||
    workspaceRootScopeKey(path) === workspaceRootScopeKey(identity.sourceRoot))) return
  if (requirement && !rememberQueuedTaskWorkspace(identity, set, get)) return
  const alreadyBound = (thread?.taskWorkspaceId === event.workspaceId &&
    workspaceRootScopeKey(thread.workspace) === workspaceRootScopeKey(path)) ||
    (prep?.bound && prep.workspaceId === event.workspaceId &&
      workspaceRootScopeKey(prep.path) === workspaceRootScopeKey(path))
  try {
    useTaskWorkspaceStore.setState((state) => {
      const prep = state.prepByThread[event.threadId]
      return prep ? { prepByThread: { ...state.prepByThread,
        [event.threadId]: { ...prep, state: 'setting-up' as const } } } : {}
    })
    const provider = getProvider()
    if (!provider.bindThreadTaskWorkspace && !alreadyBound) {
      throw new Error('Task workspace binding is unavailable')
    }
    if (provider.bindThreadTaskWorkspace && !alreadyBound) {
      const key = JSON.stringify([event.threadId, event.workspaceId, path])
      let binding = readyWorkspaceBindings.get(key)
      if (!binding) {
        binding = provider.bindThreadTaskWorkspace(event.threadId, {
          taskWorkspaceId: event.workspaceId, workspace: path
        })
        readyWorkspaceBindings.set(key, binding)
      }
      try {
        await binding
      } finally {
        if (readyWorkspaceBindings.get(key) === binding) readyWorkspaceBindings.delete(key)
      }
    }
    const sourceRoot = useTaskWorkspaceStore.getState().prepByThread[event.threadId]?.sourceRoot
    if (sourceRoot && normalizeWorkspaceRoot(sourceRoot) !== normalizeWorkspaceRoot(path)) {
      saveThreadWorktreeRegistry(markThreadWorktree(event.threadId, {
        projectPath: sourceRoot, worktreePath: path, branch: 'task-workspace'
      }))
    }
    if (!stillCurrent()) return
    // Mid-session binds must refresh the review binding so the Review tab
    // appears without waiting for a thread re-selection.
    void ensureThreadBinding(event.threadId)
    set((s) => ({
      threads: s.threads.map((thread) => thread.id === event.threadId
        ? { ...thread, taskWorkspaceId: event.workspaceId, workspace: path }
        : thread),
      adeThreads: (s.adeThreads ?? []).map((thread) => thread.id === event.threadId
        ? { ...thread, taskWorkspaceId: event.workspaceId, workspace: path }
        : thread)
    }))
    useTaskWorkspaceStore.setState((state) => {
      const prep = state.prepByThread[event.threadId]
      return prep ? { prepByThread: { ...state.prepByThread,
        [event.threadId]: { ...prep, state: 'ready' as const, bound: true } } } : {}
    })
    await get().drainQueuedMessages(event.threadId)
  } catch (error) {
    markThreadWorkspacePrepFailed(event.threadId, error instanceof Error ? error.message : String(error))
    if (!stillCurrent() || get().activeThreadId !== event.threadId) return
    set({ error: error instanceof Error ? error.message : String(error) })
  }
}
