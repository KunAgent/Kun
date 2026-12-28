import type {
  AgentProvider,
  ChatBlock,
  CompactionBlock,
  ThreadDetail,
  ThreadEventSink,
  ToolBlock,
  ToolEventPayload,
  TurnTerminalEvent
} from '../agent/types'
import { DEFAULT_KUN_MODEL, TurnReasoningEffortSchema } from '@shared/app-settings'
import { resolveUserInputBlocks } from './user-input-resolution'
import { recordComposerPredictionTurn } from './composer-prediction-turns'
import type { ChatState, SideConversation, SidePanelState } from './chat-store-types'
import { providerIdForComposerModel } from './chat-store-helpers'
import { isTurnMetadataUpdate, patchTurnMetadata, threadSnapshotLooksRunning, upsertUserBlock } from './chat-store-runtime-helpers'
import { createBatchedStoreAccess } from './chat-store-batch'
import { liveBufferMatchesTurn, monotonicToolStatus } from './chat-projection-reducer'
import {
  clearUnreadCompletion,
  completionIsCurrentlyVisible,
  markUnreadCompletion
} from './unread-completions'
import { unseenDeltaText } from './chat-projection-reducer-support'

export type SideContext = {
  subscribe?: import('./turn-stop').SubscribeToTurns
  set: (partial: Partial<ChatState> | ((state: ChatState) => Partial<ChatState>)) => void
  get: () => ChatState
  getProvider: () => AgentProvider
  /** i18n reference (kept loose; the host already imports the default). */
  t: (key: string) => string
  formatRuntimeError: (error: unknown) => string
  shouldOpenSettingsForError: (error: unknown) => boolean
}

const SIDE_RECONNECT_BASE_DELAY_MS = 250
const SIDE_RECONNECT_MAX_DELAY_MS = 15_000
const MAX_COMPLETED_SIDE_TURNS = 64

const sideAbortControllers = new Map<string, AbortController>()
const sideReconnectTimers = new Map<string, ReturnType<typeof setTimeout>>()
const sideReconnectAttempts = new Map<string, number>()
const completedSideTurns = new Map<string, Set<string>>()

export function sideReconnectBackoffMs(attempt: number): number {
  const safeAttempt = Math.max(0, Math.floor(attempt))
  return Math.min(SIDE_RECONNECT_BASE_DELAY_MS * 2 ** safeAttempt, SIDE_RECONNECT_MAX_DELAY_MS)
}

function isOwnedSideController(sideId: string, ac: AbortController): boolean {
  return !ac.signal.aborted && sideAbortControllers.get(sideId) === ac
}

export function recordCompletedSideTurn(sideId: string, turnId: string | null | undefined): void {
  const trimmed = turnId?.trim()
  if (!trimmed) return
  let turns = completedSideTurns.get(sideId)
  if (!turns) {
    turns = new Set<string>()
    completedSideTurns.set(sideId, turns)
  }
  turns.delete(trimmed)
  turns.add(trimmed)
  while (turns.size > MAX_COMPLETED_SIDE_TURNS) {
    const oldest = turns.values().next().value
    if (oldest === undefined) break
    turns.delete(oldest)
  }
}

export function hasCompletedSideTurn(sideId: string, turnId: string | null | undefined): boolean {
  const trimmed = turnId?.trim()
  if (!trimmed) return false
  return completedSideTurns.get(sideId)?.has(trimmed) ?? false
}

function sideBusyStateFromDetail(
  detail: ThreadDetail,
  fallbackTurnId: string | null
): { busy: boolean; turnId: string | null } {
  if (detail.activeTurn !== undefined) {
    return {
      busy: Boolean(detail.activeTurn),
      turnId: detail.activeTurn?.id ?? null
    }
  }
  const busy = threadSnapshotLooksRunning(
    detail.blocks,
    detail.threadStatus,
    detail.latestTurnStatus
  )
  return {
    busy,
    turnId: busy ? detail.latestTurnId ?? fallbackTurnId : null
  }
}

function clearSideReconnectTimer(sideId: string): void {
  const timer = sideReconnectTimers.get(sideId)
  if (timer !== undefined) {
    globalThis.clearTimeout(timer)
    sideReconnectTimers.delete(sideId)
  }
}

function resetSideReconnectBackoff(sideId: string): void {
  sideReconnectAttempts.delete(sideId)
}

function scheduleSideReconnect(sideId: string, ac: AbortController, ctx: SideContext): void {
  if (!isOwnedSideController(sideId, ac)) return
  if (sideReconnectTimers.has(sideId)) return
  const attempt = sideReconnectAttempts.get(sideId) ?? 0
  sideReconnectAttempts.set(sideId, attempt + 1)
  const delayMs = sideReconnectBackoffMs(attempt)
  const timer = globalThis.setTimeout(() => {
    if (sideReconnectTimers.get(sideId) !== timer) return
    sideReconnectTimers.delete(sideId)
    if (!isOwnedSideController(sideId, ac)) return
    const latestSide = ctx.get().sideConversations[sideId]
    if (!latestSide) return
    startSideSubscriptionInternal(sideId, latestSide.lastSeq, ctx, { preserveBackoff: true })
  }, delayMs)
  sideReconnectTimers.set(sideId, timer)
}

export async function checkSideTurn(sideId: string, ctx: SideContext): Promise<void> {
  const ac = sideAbortControllers.get(sideId)
  if (ac && ctx.get().sideConversations[sideId]?.turnId) await recoverSideFromDetail(sideId, ac, ctx, 'eof')
}

async function recoverSideFromDetail(
  sideId: string,
  ac: AbortController,
  ctx: SideContext,
  mode: 'replay_reset' | 'eof'
): Promise<void> {
  try {
    const before = ctx.get().sideConversations[sideId]
    if (!before) return
    const detail = await ctx.getProvider().getThreadDetail(sideId)
    if (!isOwnedSideController(sideId, ac)) return
    const current = ctx.get().sideConversations[sideId]
    if (!current || current.turnId !== before.turnId || current.turnStop !== before.turnStop) return
    if (current.turnStop && detail.activeTurn === undefined && !(detail.latestTurnId === current.turnId &&
      ['running', 'completed', 'aborted', 'failed'].includes(detail.latestTurnStatus ?? ''))) {
      throw new Error('Runtime did not confirm the turn status')
    }
    const { busy, turnId } = sideBusyStateFromDetail(detail, current.turnId)
    if (!busy) {
      if (current.turnId) {
        recordCompletedSideTurn(sideId, current.turnId)
      }
      if (detail.latestTurnId && detail.latestTurnStatus !== 'running') {
        recordCompletedSideTurn(sideId, detail.latestTurnId)
      }
    }
    const nextLastSeq = mode === 'replay_reset'
      ? detail.latestSeq
      : Math.max(current.lastSeq, detail.latestSeq)
    ctx.set((state) => {
      const sidePatch = patchSide(state, sideId, (side) => ({
        ...side,
        blocks: detail.blocks,
        lastSeq: mode === 'replay_reset' ? detail.latestSeq : Math.max(side.lastSeq, detail.latestSeq),
        liveReasoning: '',
        liveAssistant: '',
        liveReasoningItemId: undefined,
        liveReasoningTurnId: undefined,
        liveReasoningCreatedAt: undefined,
        liveAssistantItemId: undefined,
        liveAssistantTurnId: undefined,
        liveAssistantCreatedAt: undefined,
        busy,
        turnId,
        disconnected: false,
        turnStop: busy && turnId === side.turnId && side.turnStop?.phase === 'stopping' ? side.turnStop : null,
        error: null
      }))
      if (mode === 'eof' && current.busy && !busy) {
        return {
          ...sidePatch,
          unreadThreadIds: completionIsCurrentlyVisible(state, sideId)
            ? clearUnreadCompletion(state.unreadThreadIds, sideId)
            : markUnreadCompletion(state.unreadThreadIds, sideId)
        }
      }
      return sidePatch
    })
    if (!isOwnedSideController(sideId, ac)) return
    if (current.busy && !busy && detail.latestTurnStatus === 'completed' &&
        detail.latestTurnId && detail.latestTurnId === current.turnId) {
      recordComposerPredictionTurn(sideId, detail.latestTurnId)
    }
    if (mode === 'replay_reset') {
      const attempt = sideReconnectAttempts.get(sideId) ?? 0
      if (attempt === 0) {
        sideReconnectAttempts.set(sideId, 1)
        startSideSubscriptionInternal(sideId, nextLastSeq, ctx, { preserveBackoff: true })
      } else {
        scheduleSideReconnect(sideId, ac, ctx)
      }
    } else if (busy) {
      scheduleSideReconnect(sideId, ac, ctx)
    }
  } catch (error) {
    if (!isOwnedSideController(sideId, ac)) return
    ctx.set((state) => patchSide(state, sideId, (side) => ({
      ...side,
      disconnected: true,
      busy: side.busy || Boolean(side.turnId),
      error: ctx.formatRuntimeError(error)
    })))
  }
}

function compactTitlePrefix(value: string): string {
  return Array.from(value.trim()).slice(0, 5).join('')
}

export function defaultSideTitle(parentTitle: string, parentThreadId: string): string {
  const trimmed = parentTitle.trim()
  if (trimmed) return `${compactTitlePrefix(trimmed)} · side`
  return `${parentThreadId.slice(0, 8)} · side`
}

export function defaultSideModel(state: ChatState, parentThreadId: string): string {
  const parent = state.threads.find((thread) => thread.id === parentThreadId)
  // The route the parent turn actually ran is more precise than the thread row.
  const routeModel = parent?.executionConfig?.route.model?.trim()
  if (routeModel) return routeModel
  if (parent?.model) return parent.model
  if (state.composerModel) return state.composerModel
  return DEFAULT_KUN_MODEL
}

export function defaultSideProviderId(
  state: ChatState,
  parentThreadId: string,
  model: string
): string {
  const normalizedModel = model.trim().toLowerCase()
  const parent = state.threads.find((thread) => thread.id === parentThreadId)
  const route = parent?.executionConfig?.route
  if (
    route?.providerId?.trim() &&
    route.model.trim().toLowerCase() === normalizedModel
  ) {
    return route.providerId.trim()
  }
  if (
    parent?.providerId?.trim() &&
    parent.model.trim().toLowerCase() === normalizedModel
  ) {
    return parent.providerId.trim()
  }
  if (
    state.composerProviderId.trim() &&
    state.composerModel.trim().toLowerCase() === normalizedModel
  ) {
    return state.composerProviderId.trim()
  }
  return providerIdForComposerModel(state.composerModelGroups, model)
}

export function sideReasoningEffortRequestValue(value: string): string | undefined {
  const normalized = value.trim().toLowerCase()
  return TurnReasoningEffortSchema.safeParse(normalized).data
}

export function patchSide(
  state: ChatState,
  sideId: string,
  patch: (side: SideConversation) => SideConversation
): Partial<ChatState> {
  const current = state.sideConversations[sideId]
  if (!current) return {}
  return { sideConversations: { ...state.sideConversations, [sideId]: patch(current) } }
}

export function setSidePanel(panel: SidePanelState, patch: Partial<SidePanelState>): SidePanelState {
  return { ...panel, ...patch }
}

export function flushSideLiveBlocks(side: SideConversation): { side: SideConversation; blocks: ChatBlock[] } {
  let nextBlocks = side.blocks
  let nextLiveReasoning = side.liveReasoning
  let nextLiveAssistant = side.liveAssistant
  if (nextLiveReasoning) {
    const block: ChatBlock = {
      kind: 'reasoning',
      id: side.liveReasoningItemId ?? `live_reasoning_${side.lastSeq || Date.now()}`,
      turnId: side.liveReasoningTurnId ?? side.turnId ?? undefined,
      createdAt: side.liveReasoningCreatedAt ?? new Date().toISOString(),
      text: nextLiveReasoning
    }
    nextBlocks = upsertSideTimelineBlock(nextBlocks, block)
    nextLiveReasoning = ''
  }
  if (nextLiveAssistant) {
    const block: ChatBlock = {
      kind: 'assistant',
      id: side.liveAssistantItemId ?? `live_assistant_${side.lastSeq || Date.now()}`,
      turnId: side.liveAssistantTurnId ?? side.turnId ?? undefined,
      createdAt: side.liveAssistantCreatedAt ?? new Date().toISOString(),
      text: nextLiveAssistant
    }
    nextBlocks = upsertSideTimelineBlock(nextBlocks, block)
    nextLiveAssistant = ''
  }
  if (nextBlocks === side.blocks) return { side, blocks: nextBlocks }
  return {
    side: {
      ...side,
      blocks: nextBlocks,
      liveReasoning: nextLiveReasoning,
      liveAssistant: nextLiveAssistant,
      liveReasoningItemId: undefined,
      liveReasoningTurnId: undefined,
      liveReasoningCreatedAt: undefined,
      liveAssistantItemId: undefined,
      liveAssistantTurnId: undefined,
      liveAssistantCreatedAt: undefined
    },
    blocks: nextBlocks
  }
}

function upsertSideTimelineBlock(blocks: ChatBlock[], incoming: ChatBlock): ChatBlock[] {
  const index = blocks.findIndex(
    (block) => block.kind === incoming.kind && block.id === incoming.id
  )
  if (index < 0) return [...blocks, incoming]
  const current = blocks[index]
  if (
    (
      (current.kind === 'assistant' && incoming.kind === 'assistant') ||
      (current.kind === 'reasoning' && incoming.kind === 'reasoning')
    ) &&
    current.turnId === incoming.turnId &&
    current.createdAt === incoming.createdAt &&
    current.text === incoming.text
  ) return blocks
  const next = [...blocks]
  next[index] = incoming
  return next
}

function buildSideSink(
  sideId: string,
  ctx: SideContext,
  ac: AbortController,
  sinceSeq = 0,
  onTerminalHandled?: () => void
): ThreadEventSink {
  // Replayed or re-delivered deltas duplicate text already on screen;
  // drop anything at or below the subscription's replay floor.
  let appliedDeltaSeqFloor = sinceSeq
  const isCurrentStream = (): boolean =>
    isOwnedSideController(sideId, ac) && Boolean(ctx.get().sideConversations[sideId])
  const batch = createBatchedStoreAccess(ctx.set, ctx.get, isCurrentStream)
  const set = batch.set
  const get = batch.get
  return {
    runEventBatch: (work) => batch.run(work),
    onSeq: (seq) => {
      if (!isCurrentStream()) return
      if (seq > sinceSeq) resetSideReconnectBackoff(sideId)
      set((s) => patchSide(s, sideId, (side) => ({ ...side, disconnected: false, lastSeq: Math.max(side.lastSeq, seq) })))
    },
    onHeartbeat: (seq) => {
      if (!isCurrentStream()) return
      resetSideReconnectBackoff(sideId)
      set((s) => patchSide(s, sideId, (side) => ({ ...side, lastSeq: Math.max(side.lastSeq, seq) })))
    },
    onUserMessage: (ev) => {
      if (!isCurrentStream()) return
      resetSideReconnectBackoff(sideId)
      set((s) =>
        patchSide(s, sideId, (side) => {
          if (isTurnMetadataUpdate(ev)) return { ...side, blocks: patchTurnMetadata(side.blocks, ev) }
          const flushed = flushSideLiveBlocks(side)
          const blocks = upsertUserBlock(flushed.blocks, ev)
          return {
            ...flushed.side,
            blocks,
            busy: true,
            turnId: ev.turnId ?? side.turnId,
            userItemId: ev.itemId
          }
        })
      )
    },
    onDeltas: (rawDeltas) => {
      if (!isCurrentStream()) return
      const deltas: typeof rawDeltas = []
      for (const delta of rawDeltas) {
        if (delta.threadId && delta.threadId !== sideId) continue
        if (typeof delta.seq === 'number') {
          if (delta.seq <= appliedDeltaSeqFloor) continue
          appliedDeltaSeqFloor = delta.seq
        }
        deltas.push(delta)
      }
      if (deltas.length === 0) return
      resetSideReconnectBackoff(sideId)
      set((s) =>
        patchSide(s, sideId, (side) => {
          const seqs = deltas
            .map((delta) => delta.seq)
            .filter((value): value is number => typeof value === 'number')
          const lastSeq = seqs.length > 0 ? Math.max(side.lastSeq, ...seqs) : side.lastSeq
          const live = {
            reasoning: {
              text: side.liveReasoning,
              itemId: side.liveReasoningItemId,
              turnId: side.liveReasoningTurnId,
              createdAt: side.liveReasoningCreatedAt
            },
            assistant: {
              text: side.liveAssistant,
              itemId: side.liveAssistantItemId,
              turnId: side.liveAssistantTurnId,
              createdAt: side.liveAssistantCreatedAt
            }
          }
          let blocks = side.blocks
          for (const delta of deltas) {
            const isReasoning = delta.kind === 'agent_reasoning'
            const slot = isReasoning ? live.reasoning : live.assistant
            const blockKind = isReasoning ? 'reasoning' as const : 'assistant' as const
            const targetTurnId = delta.turnId ?? side.turnId ?? undefined
            if (!liveBufferMatchesTurn({ text: slot.text, itemId: slot.itemId, turnId: slot.turnId, targetTurnId })) {
              if (slot.text.trim() && slot.itemId) {
                blocks = upsertSideTimelineBlock(blocks, {
                  kind: blockKind, id: slot.itemId, turnId: slot.turnId, createdAt: slot.createdAt, text: slot.text
                })
              }
              slot.text = ''
              slot.itemId = undefined
              slot.turnId = undefined
              slot.createdAt = undefined
            }
            const text = unseenDeltaText(delta, blocks, slot.text, slot.itemId)
            if (!text) continue
            if (delta.itemId && slot.itemId && delta.itemId !== slot.itemId) {
              if (slot.text.trim()) {
                blocks = upsertSideTimelineBlock(blocks, {
                  kind: blockKind, id: slot.itemId, turnId: slot.turnId, createdAt: slot.createdAt, text: slot.text
                })
              }
              slot.text = ''
              slot.turnId = undefined
              slot.createdAt = undefined
            }
            if (slot.text || text.trim()) {
              slot.itemId = delta.itemId ?? slot.itemId
              slot.turnId = delta.turnId ?? slot.turnId ?? side.turnId ?? undefined
              slot.createdAt = delta.createdAt ?? slot.createdAt
              slot.text += text
            }
          }
          return {
            ...side,
            blocks,
            lastSeq,
            liveReasoning: live.reasoning.text,
            liveReasoningItemId: live.reasoning.itemId,
            liveReasoningTurnId: live.reasoning.turnId,
            liveReasoningCreatedAt: live.reasoning.createdAt,
            liveAssistant: live.assistant.text,
            liveAssistantItemId: live.assistant.itemId,
            liveAssistantTurnId: live.assistant.turnId,
            liveAssistantCreatedAt: live.assistant.createdAt,
            busy: true
          }
        })
      )
    },
    onAssistantItem: (item) => {
      if (!isCurrentStream()) return
      if (item.threadId !== sideId) return
      resetSideReconnectBackoff(sideId)
      set((s) =>
        patchSide(s, sideId, (side) => {
          const block: ChatBlock = item.kind === 'agent_message'
            ? {
                kind: 'assistant',
                id: item.itemId,
                turnId: item.turnId,
                createdAt: item.createdAt,
                text: item.text
              }
            : {
                kind: 'reasoning',
                id: item.itemId,
                turnId: item.turnId,
                createdAt: item.createdAt,
                text: item.text
              }
          const next = { ...side, blocks: upsertSideTimelineBlock(side.blocks, block) }
          if (item.kind === 'agent_message' && side.liveAssistantItemId === item.itemId) {
            next.liveAssistant = ''
            next.liveAssistantItemId = undefined
            next.liveAssistantTurnId = undefined
            next.liveAssistantCreatedAt = undefined
          }
          if (item.kind === 'agent_reasoning' && side.liveReasoningItemId === item.itemId) {
            next.liveReasoning = ''
            next.liveReasoningItemId = undefined
            next.liveReasoningTurnId = undefined
            next.liveReasoningCreatedAt = undefined
          }
          return next
        })
      )
    },
    onTool: (ev: ToolEventPayload) => {
      if (!isCurrentStream()) return
      resetSideReconnectBackoff(sideId)
      set((s) =>
        patchSide(s, sideId, (side) => {
          const idx = side.blocks.findIndex((b) => b.kind === 'tool' && b.id === ev.itemId)
          let blocks: ChatBlock[]
          if (idx >= 0) {
            const cur = side.blocks[idx]
            if (cur.kind !== 'tool') return side
            const next: ToolBlock = {
              ...cur,
              turnId: ev.turnId ?? cur.turnId,
              summary: ev.summary || cur.summary,
              status: monotonicToolStatus(cur.status, ev.status),
              toolKind: ev.toolKind ?? cur.toolKind,
              detail: ev.detail ?? cur.detail,
              filePath: ev.filePath ?? cur.filePath,
              meta: ev.meta ?? cur.meta
            }
            blocks = [...side.blocks]
            blocks[idx] = next
          } else {
            const block: ToolBlock = {
              kind: 'tool',
              id: ev.itemId,
              turnId: ev.turnId,
              createdAt: ev.createdAt ?? new Date().toISOString(),
              summary: ev.summary,
              status: ev.status,
              toolKind: ev.toolKind,
              detail: ev.detail,
              filePath: ev.filePath,
              meta: ev.meta
            }
            blocks = [...side.blocks, block]
          }
          return { ...side, blocks, busy: true }
        })
      )
    },
    onCompaction: (ev) => {
      if (!isCurrentStream()) return
      set((s) =>
        patchSide(s, sideId, (side) => {
          const index = side.blocks.findIndex(
            (block) => block.kind === 'compaction' && block.id === ev.itemId
          )
          const current = index >= 0 ? side.blocks[index] : undefined
          const block: CompactionBlock = {
            kind: 'compaction',
            id: ev.itemId,
            turnId: ev.turnId,
            createdAt: current?.kind === 'compaction'
              ? current.createdAt
              : ev.createdAt ?? new Date().toISOString(),
            summary: ev.summary || (current?.kind === 'compaction' ? current.summary : ''),
            status: ev.status,
            detail: ev.detail ?? (current?.kind === 'compaction' ? current.detail : undefined),
            auto: ev.auto ?? (current?.kind === 'compaction' ? current.auto : undefined),
            messagesBefore: ev.messagesBefore ?? (current?.kind === 'compaction' ? current.messagesBefore : undefined),
            messagesAfter: ev.messagesAfter ?? (current?.kind === 'compaction' ? current.messagesAfter : undefined),
            variant: ev.variant ?? (current?.kind === 'compaction' ? current.variant : undefined)
          }
          const blocks = [...side.blocks]
          if (index >= 0) blocks[index] = block
          else blocks.push(block)
          return { ...side, blocks }
        })
      )
    },
    onApproval: (req) => {
      if (!isCurrentStream()) return
      set((s) =>
        patchSide(s, sideId, (side) => {
          const existingIndex = side.blocks.findIndex(
            (block) => block.kind === 'approval' && block.approvalId === req.approvalId
          )
          if (existingIndex >= 0) {
            const current = side.blocks[existingIndex]
            if (current.kind !== 'approval') return side
            const blocks = [...side.blocks]
            blocks[existingIndex] = {
              ...current,
              turnId: req.turnId ?? current.turnId,
              summary: req.summary || current.summary,
              toolName: req.toolName ?? current.toolName,
              ...(req.action ? { action: req.action } : {}),
              ...(req.meta ? { meta: req.meta } : {})
            }
            return { ...side, blocks }
          }
          return {
            ...side,
            blocks: [
              ...side.blocks,
              {
                kind: 'approval',
                id: `approval-${req.approvalId}`,
                turnId: req.turnId,
                createdAt: req.createdAt ?? new Date().toISOString(),
                approvalId: req.approvalId,
                summary: req.summary,
                toolName: req.toolName,
                ...(req.action ? { action: req.action } : {}),
                status: 'pending',
                ...(req.meta ? { meta: req.meta } : {})
              }
            ]
          }
        })
      )
    },
    onApprovalStatus: (ev) => {
      if (!isCurrentStream()) return
      set((s) =>
        patchSide(s, sideId, (side) => ({
          ...side,
          blocks: side.blocks.map((block) =>
            block.kind === 'approval' && block.approvalId === ev.approvalId
              ? {
                  ...block,
                  status: ev.status,
                  errorMessage: ev.errorMessage ?? block.errorMessage
                }
              : block
          )
        }))
      )
    },
    onApprovalReview: (ev) => {
      if (!isCurrentStream()) return
      set((s) =>
        patchSide(s, sideId, (side) => {
          const id = `approval-review-${ev.reviewId}`
          const current = side.blocks.find(
            (block): block is Extract<ChatBlock, { kind: 'approval_review' }> =>
              block.kind === 'approval_review' && block.reviewId === ev.reviewId
          )
          return {
            ...side,
            blocks: upsertSideTimelineBlock(side.blocks, {
              kind: 'approval_review',
              id,
              reviewId: ev.reviewId,
              approvalId: ev.approvalId,
              turnId: ev.turnId ?? current?.turnId,
              createdAt: current?.createdAt ?? ev.createdAt ?? new Date().toISOString(),
              summary: ev.summary || current?.summary || 'Tool action',
              toolName: ev.toolName ?? current?.toolName,
              status: ev.status,
              decision: ev.decision ?? current?.decision,
              riskLevel: ev.riskLevel ?? current?.riskLevel,
              rationale: ev.rationale ?? current?.rationale,
              reviewModelSource: ev.reviewModelSource ?? current?.reviewModelSource,
              reviewModelRoute: ev.reviewModelRoute ?? current?.reviewModelRoute
            })
          }
        })
      )
    },
    onUserInput: (req) => {
      if (!isCurrentStream()) return
      set((s) =>
        patchSide(s, sideId, (side) => {
          const existingIndex = side.blocks.findIndex(
            (block) =>
              block.kind === 'user_input' &&
              (block.requestId === req.requestId || block.id === req.itemId)
          )
          if (existingIndex >= 0) {
            const current = side.blocks[existingIndex]
            if (current.kind !== 'user_input' || current.status !== 'pending') return side
            const blocks = [...side.blocks]
            blocks[existingIndex] = {
              ...current,
              live: true,
              turnId: req.turnId ?? current.turnId,
              questions: req.questions,
              ...(req.timeoutSeconds !== undefined ? { timeoutSeconds: req.timeoutSeconds } : {})
            }
            return { ...side, blocks }
          }
          return {
            ...side,
            blocks: [
              ...side.blocks,
              {
                kind: 'user_input',
                id: req.itemId,
                turnId: req.turnId,
                createdAt: req.createdAt ?? new Date().toISOString(),
                requestId: req.requestId,
                questions: req.questions,
                ...(req.timeoutSeconds !== undefined ? { timeoutSeconds: req.timeoutSeconds } : {}),
                status: 'pending',
                live: true
              }
            ]
          }
        })
      )
    },
    onUserInputStatus: (ev) => {
      if (!isCurrentStream()) return
      set((s) =>
        patchSide(s, sideId, (side) => ({
          ...side,
          blocks: resolveUserInputBlocks(side.blocks, ev)
        }))
      )
    },
    onGoal: () => {
      // Side conversations do not render goal chips yet.
    },
    onTodos: () => {
      // Side conversations do not render runtime todo chips yet.
    },
    onTurnComplete: (event?: TurnTerminalEvent) => {
      if (!isCurrentStream()) return
      if (event?.child) return
      if (event?.threadId && event.threadId !== sideId) return
      resetSideReconnectBackoff(sideId)
      const side = get().sideConversations[sideId]
      const activeSideTurnId = side?.turnId
      if (event?.turnId && activeSideTurnId && event.turnId !== activeSideTurnId) return
      if (side?.turnStop && !event?.turnId) {
        void checkSideTurn(sideId, ctx)
        return
      }
      const completedTurnId = event?.turnId ?? activeSideTurnId
      const predictionTurnId = event?.status === 'completed' && event.turnId &&
        (activeSideTurnId === event.turnId || side?.busy || side?.submitting) &&
        !hasCompletedSideTurn(sideId, event.turnId) ? event.turnId : null
      if (completedTurnId) recordCompletedSideTurn(sideId, completedTurnId)
      set((s) => {
        const sidePatch = patchSide(s, sideId, (side) => {
          const flushed = flushSideLiveBlocks(side)
          return { ...flushed.side, busy: false, turnId: null, turnStop: null, disconnected: false, error: null }
        })
        return {
          ...sidePatch,
          unreadThreadIds: completionIsCurrentlyVisible(s, sideId)
            ? clearUnreadCompletion(s.unreadThreadIds, sideId)
            : markUnreadCompletion(s.unreadThreadIds, sideId)
        }
      })
      batch.afterCommit(() => {
        if (predictionTurnId) recordComposerPredictionTurn(sideId, predictionTurnId)
        void reconcileCompletedSideTurn(sideId, completedTurnId, ac, ctx)
      })
    },
    onError: (err, options) => {
      if (!isCurrentStream()) return
      if (options?.threadId && options.threadId !== sideId) return
      const active = get().sideConversations[sideId]
      if (options?.turnId && active?.turnId && options.turnId !== active.turnId) return
      if (active?.turnStop && options?.terminal && !options.turnId) {
        void checkSideTurn(sideId, ctx)
        return
      }
      if (!options?.terminal && active?.busy) {
        set((s) => patchSide(s, sideId, (side) => ({ ...side, disconnected: true })))
      }
      onTerminalHandled?.()
      const reset = err as Error & { code?: unknown; threadId?: unknown; floorSeq?: unknown }
      const isReplayReset =
        reset.code === 'replay_reset_required' &&
        reset.threadId === sideId &&
        typeof reset.floorSeq === 'number'
      const isReplayStreamError =
        reset.code === 'replay_stream_error' &&
        (!reset.threadId || reset.threadId === sideId)
      if (isReplayReset || isReplayStreamError) {
        void recoverSideFromDetail(sideId, ac, ctx, 'replay_reset')
        return
      }
      // Remote transport terminals (sender reset / expiry / hub overflow / ACK
      // timeout) do not end the side turn; resubscribe from the cursor with
      // bounded exponential backoff.
      if (
        reset.code === 'remote_client_expired' ||
        reset.code === 'remote_buffer_overflow' ||
        reset.code === 'renderer_ack_timeout'
      ) {
        scheduleSideReconnect(sideId, ac, ctx)
        return
      }
      const completedTurnId = options?.turnId ?? active?.turnId
      if (options?.terminal && completedTurnId) {
        recordCompletedSideTurn(sideId, completedTurnId)
      }
      set((s) =>
        patchSide(s, sideId, (side) => ({
          ...side,
          ...(options?.terminal ? { busy: false, turnId: null, turnStop: null } : {}),
          error: ctx.formatRuntimeError(err)
        }))
      )
      if (options?.terminal) void reconcileCompletedSideTurn(sideId, completedTurnId, ac, ctx)
    },
    onUsage: (usage) => {
      // Side usage is reported only to keep lastSeq cursors consistent;
      // a per-thread usage counter can be wired here in the future.
      void usage
    }
  }
}

async function reconcileCompletedSideTurn(
  sideId: string,
  completedTurnId: string | null | undefined,
  ac: AbortController,
  ctx: SideContext
): Promise<void> {
  try {
    const detail = await ctx.getProvider().getThreadDetail(sideId)
    if (!isOwnedSideController(sideId, ac)) return
    ctx.set((state) =>
      patchSide(state, sideId, (side) => {
        if (side.busy || side.turnId) return side
        const hasCompletedTurn = !completedTurnId || detail.blocks.some(
          (block) => block.turnId === completedTurnId
        )
        if (!hasCompletedTurn) return side
        return {
          ...side,
          blocks: detail.blocks,
          lastSeq: Math.max(side.lastSeq, detail.latestSeq),
          liveReasoning: '',
          liveAssistant: '',
          liveReasoningItemId: undefined,
          liveReasoningTurnId: undefined,
          liveReasoningCreatedAt: undefined,
          liveAssistantItemId: undefined,
          liveAssistantTurnId: undefined,
          liveAssistantCreatedAt: undefined
        }
      })
    )
  } catch {
    // The live projection remains visible; the next side-thread reload retries
    // from the persisted runtime snapshot.
  }
}

function clearSideSubscription(sideId: string, options: { resetBackoff: boolean; clearCompleted: boolean }): void {
  clearSideReconnectTimer(sideId)
  if (options.resetBackoff) resetSideReconnectBackoff(sideId)
  if (options.clearCompleted) completedSideTurns.delete(sideId)
  const ac = sideAbortControllers.get(sideId)
  if (ac) {
    ac.abort()
    sideAbortControllers.delete(sideId)
  }
}

export function teardownSideSubscription(sideId: string): void {
  clearSideSubscription(sideId, { resetBackoff: true, clearCompleted: true })
}

function startSideSubscriptionInternal(
  sideId: string,
  sinceSeq: number,
  ctx: SideContext,
  options: { preserveBackoff: boolean }
): void {
  clearSideSubscription(sideId, {
    resetBackoff: !options.preserveBackoff,
    clearCompleted: false
  })
  const ac = new AbortController()
  sideAbortControllers.set(sideId, ac)
  let handledTerminal = false
  const sink = buildSideSink(sideId, ctx, ac, sinceSeq, () => {
    handledTerminal = true
  })
  const provider = ctx.getProvider()
  void provider.subscribeThreadEvents(sideId, sinceSeq, sink, ac.signal)
    .catch((error) => {
      if (!isOwnedSideController(sideId, ac)) return
      handledTerminal = true
      sink.onError(error instanceof Error ? error : new Error(String(error)))
    })
    .then(() => {
      if (handledTerminal || !isOwnedSideController(sideId, ac)) return
      const latestSide = ctx.get().sideConversations[sideId]
      if (!latestSide || (!latestSide.busy && !latestSide.submitting)) return
      void recoverSideFromDetail(sideId, ac, ctx, 'eof')
    })
}

export function startSideSubscription(sideId: string, sinceSeq: number, ctx: SideContext): void {
  startSideSubscriptionInternal(sideId, sinceSeq, ctx, { preserveBackoff: false })
}

/**
 * Internal helper: tear down all side subscriptions. Used by the
 * `boot`/`unmount` path to avoid dangling SSE streams on app shutdown.
 */
export function teardownAllSideSubscriptions(): void {
  for (const timer of sideReconnectTimers.values()) globalThis.clearTimeout(timer)
  sideReconnectTimers.clear()
  sideReconnectAttempts.clear()
  completedSideTurns.clear()
  for (const ac of sideAbortControllers.values()) ac.abort()
  sideAbortControllers.clear()
}
