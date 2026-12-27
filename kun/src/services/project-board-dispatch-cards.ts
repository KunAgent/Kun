import { realpath } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import type { AgentDispatchIntent } from '../contracts/agent-dispatch-intents.js'
import type { DispatchRecord, QuestionRecord } from '../contracts/ade.js'
import type {
  ProjectBoardCard,
  ProjectBoardCategory,
  ProjectBoardGateReason,
  ProjectBoardKanbanPhase
} from '../contracts/project-board.js'
import type { TaskWorkspaceRecord } from '../contracts/task-workspace.js'
import type { ThreadSummary } from '../contracts/threads.js'
import {
  ProjectBoardRevisionConflictError,
  type ProjectBoardStore
} from '../ports/project-board-store.js'
import { runWithConcurrency } from './project-board-bulk-status-support.js'

export type ProjectBoardDispatchSources = {
  dispatchIntents: { list(threadId?: string): Promise<AgentDispatchIntent[]> }
  dispatches?: { list(teamId: string): Promise<DispatchRecord[]> }
  questions?: { listOpen(teamId: string): Promise<QuestionRecord[]> }
  taskWorkspaces?: { list(filter?: { ownerThreadId?: string }): TaskWorkspaceRecord[] }
}

const UNMERGED_WORKSPACE_STATES = new Set<TaskWorkspaceRecord['state']>([
  'ready',
  'captured',
  'conflict'
])

/**
 * Atomically allocates or returns the existing workspace-scoped `#seq` task
 * number for a dispatch intent. Retries on concurrent board revision conflicts.
 */
export async function ensureWorkspaceDispatchSeq(
  store: ProjectBoardStore,
  workspace: string,
  intentId: string
): Promise<number | undefined> {
  const trimmed = workspace.trim()
  if (!trimmed || !isAbsolute(trimmed)) return undefined
  const workspaceRoot = await realpath(resolve(trimmed)).catch(() => resolve(trimmed))
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const read = await store.read(workspaceRoot)
    const existing = read.document.dispatchSeqs?.[intentId]
    if (existing !== undefined) return existing
    const maxManualOrExisting = Math.max(
      0,
      ...Object.values(read.document.dispatchSeqs ?? {})
    )
    const assigned = Math.max(read.document.nextTaskSeq ?? 1, maxManualOrExisting + 1)
    try {
      const written = await store.mutate(workspaceRoot, read.document.revision, (doc) => {
        const current = doc.dispatchSeqs?.[intentId]
        if (current !== undefined) return doc
        const seqs = { ...(doc.dispatchSeqs ?? {}), [intentId]: assigned }
        return {
          ...doc,
          dispatchSeqs: seqs,
          nextTaskSeq: Math.max(doc.nextTaskSeq ?? 1, assigned + 1)
        }
      })
      return written.document.dispatchSeqs?.[intentId] ?? assigned
    } catch (error) {
      if (error instanceof ProjectBoardRevisionConflictError) continue
      throw error
    }
  }
  return undefined
}

export async function projectDispatchBoardCards(input: {
  workspaceRoot: string
  threadId?: string
  threads: readonly ThreadSummary[]
  dispatchSeqs: Readonly<Record<string, number>>
  dispatchOverlays?: Readonly<Record<string, { archived: boolean }>>
  sources?: ProjectBoardDispatchSources
}): Promise<ProjectBoardCard[]> {
  const { workspaceRoot, threads, dispatchSeqs, dispatchOverlays = {}, sources } = input
  if (!sources) return []
  const threadById = new Map(threads.map((thread) => [thread.id, thread]))
  if (threadById.size === 0) return []

  const allIntents = input.threadId
    ? await sources.dispatchIntents.list(input.threadId)
    : await sources.dispatchIntents.list().catch(() => [] as AgentDispatchIntent[])
  const matching = allIntents.filter((intent) =>
    intent.kind === 'worker' &&
    intent.state !== 'cancelled' &&
    threadById.has(intent.source.threadId)
  )
  if (matching.length === 0) return []

  // Unassigned intents still produce cards, but cannot match any team records.
  // Dispatch-only targets can match dispatches without a worker ID.
  const dispatchOwners = new Set<string>()
  const workerOwners = new Set<string>()
  for (const { source, target } of matching) {
    if (target?.workerIds?.length) workerOwners.add(source.threadId)
    if (target?.workerIds?.length || target?.dispatchIds?.length) dispatchOwners.add(source.threadId)
  }
  const dispatchesByTeam = new Map<string, DispatchRecord[]>()
  const openQuestionsByTeam = new Map<string, QuestionRecord[]>()
  const workspacesByTeam = new Map<string, TaskWorkspaceRecord[]>()

  await runWithConcurrency([...dispatchOwners], 8, async (threadId) => {
    const hasWorkers = workerOwners.has(threadId)
    const [dispatches, questions] = await Promise.all([
      sources.dispatches?.list(threadId).catch(() => [] as DispatchRecord[]) ?? [],
      hasWorkers ? sources.questions?.listOpen(threadId).catch(() => [] as QuestionRecord[]) ?? [] : []
    ])
    dispatchesByTeam.set(threadId, dispatches)
    if (!hasWorkers) return
    openQuestionsByTeam.set(threadId, questions)
    workspacesByTeam.set(
      threadId,
      sources.taskWorkspaces?.list({ ownerThreadId: threadId }) ?? []
    )
  })

  // Deterministic fallback seqs in creation order for intents created before seq allocation.
  const usedSeqs = new Set(Object.values(dispatchSeqs))
  let fallbackCounter = Math.max(0, ...usedSeqs) + 1
  const sortedChronological = [...matching].sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  const resolvedSeqs = new Map<string, number>()
  for (const intent of sortedChronological) {
    const saved = dispatchSeqs[intent.intentId]
    if (saved !== undefined) {
      resolvedSeqs.set(intent.intentId, saved)
    } else if (!input.threadId) {
      // Only a project-wide projection can assign the legacy chronological fallback.
      while (usedSeqs.has(fallbackCounter)) fallbackCounter += 1
      usedSeqs.add(fallbackCounter)
      resolvedSeqs.set(intent.intentId, fallbackCounter++)
    }
  }

  return matching.map((intent) => {
    const thread = threadById.get(intent.source.threadId)
    const workerIds = intent.target?.workerIds ?? []
    const workerSet = new Set(workerIds)
    const dispatchIds = new Set(intent.target?.dispatchIds ?? [])
    const teamDispatches = (dispatchesByTeam.get(intent.source.threadId) ?? []).filter(
      (record) => dispatchIds.has(record.dispatchId) || workerSet.has(record.workerId)
    )
    const openQuestions = (openQuestionsByTeam.get(intent.source.threadId) ?? []).filter(
      (question) => workerSet.has(question.workerId) && (!dispatchIds.size || dispatchIds.has(question.dispatchId))
    )
    const unmergedWorkspaces = (workspacesByTeam.get(intent.source.threadId) ?? []).filter(
      (ws) => Boolean(ws.unitId && workerSet.has(ws.unitId)) && UNMERGED_WORKSPACE_STATES.has(ws.state) && ws.changedFiles.length > 0
    )
    const integratedWorkspaces = (workspacesByTeam.get(intent.source.threadId) ?? []).filter(
      (ws) => Boolean(ws.unitId && workerSet.has(ws.unitId)) && ws.state === 'integrated'
    )
    const taskKind = intent.recommendation.taskKind ?? teamDispatches.find((record) => record.taskKind)?.taskKind
    const isResearch = taskKind === 'research'
    const artifactPath = intent.recommendation.artifactPath ?? teamDispatches.find((record) => record.artifactPath)?.artifactPath
    const parentSeq = intent.recommendation.parentTaskSeq ?? teamDispatches.find((record) => record.parentTaskSeq !== undefined)?.parentTaskSeq
    const classification = classifyDispatchIntent({
      intent,
      dispatches: teamDispatches,
      isResearch,
      hasOpenQuestion: openQuestions.length > 0,
      hasUnmergedWorkspace: unmergedWorkspaces.length > 0
    })
    const seq = resolvedSeqs.get(intent.intentId)
    const agentLabel = intent.recommendation.assignments
      ?.map((item) => item.agentName || item.agentId)
      .filter(Boolean)
      .join(', ') || intent.recommendation.agentName || intent.recommendation.agentId

    return {
      id: `dispatch:${intent.intentId}`,
      kind: 'agent_dispatch',
      workspaceRoot,
      title: intent.recommendation.title,
      description: (intent.resultSummary?.trim() || intent.error?.trim() || intent.recommendation.task).slice(0, 2_000),
      status: classification.status,
      phase: classification.phase,
      category: isResearch ? 'research' : inferCategory(intent.recommendation.title),
      priority: null,
      archived: dispatchOverlays[intent.intentId]?.archived ?? false,
      updatedAt: intent.updatedAt,
      source: {
        label: 'Dispatch',
        ...(seq !== undefined ? { seq } : {}),
        threadId: intent.source.threadId,
        ...(input.threadId ? { sourceTurnId: intent.source.turnId } : {}),
        ...(input.threadId && openQuestions[0] ? {
          question: openQuestions[0].question,
          questionWorkerId: openQuestions[0].workerId
        } : {}),
        ...(thread?.title ? { threadTitle: thread.title } : {}),
        dispatchIntentId: intent.intentId,
        ...(workerIds.length ? { workerIds } : {}),
        ...(agentLabel ? { agentName: agentLabel } : {}),
        ...(taskKind ? { taskKind } : {}),
        ...(artifactPath ? { artifactPath } : {}),
        ...(parentSeq !== undefined ? { parentSeq } : {}),
        waitingOnYou: classification.waitingOnYou,
        ...(classification.gateReason ? { gateReason: classification.gateReason } : {}),
        ...(integratedWorkspaces.length > 0 && unmergedWorkspaces.length === 0 ? { integrated: true } : {})
      }
    }
  })
}

function classifyDispatchIntent(input: {
  intent: AgentDispatchIntent
  dispatches: readonly DispatchRecord[]
  isResearch: boolean
  hasOpenQuestion: boolean
  hasUnmergedWorkspace: boolean
}): {
  status: ProjectBoardCard['status']
  phase: ProjectBoardKanbanPhase
  waitingOnYou: boolean
  gateReason?: ProjectBoardGateReason
} {
  const { intent, dispatches, isResearch, hasOpenQuestion, hasUnmergedWorkspace } = input
  if (hasOpenQuestion) {
    return { status: 'in_progress', phase: 'needs_confirmation', waitingOnYou: true, gateReason: 'question' }
  }
  switch (intent.state) {
    case 'pending_confirmation':
    case 'paused':
      return { status: 'pending', phase: 'needs_confirmation', waitingOnYou: true, gateReason: 'approval' }
    case 'countdown':
    case 'queued':
      return { status: 'pending', phase: 'pending', waitingOnYou: false }
    case 'reviewing':
    case 'starting':
    case 'running':
    case 'uncertain':
    case 'stopping':
      return { status: 'in_progress', phase: 'in_progress', waitingOnYou: false }
    case 'awaiting_parent':
      return { status: 'in_progress', phase: 'needs_confirmation', waitingOnYou: false, gateReason: 'review' }
    case 'failed':
      return { status: 'in_progress', phase: 'needs_confirmation', waitingOnYou: true, gateReason: 'failed' }
    case 'completed': {
      const hasFailedHostCheck = dispatches.some((d) =>
        (d.verdict?.checks ?? []).some((check) => check.source === 'host' && check.status === 'failed')
      )
      if (isResearch) {
        if (hasFailedHostCheck) {
          return { status: 'in_progress', phase: 'needs_confirmation', waitingOnYou: true, gateReason: 'review' }
        }
        return { status: 'completed', phase: 'completed', waitingOnYou: false }
      }
      const waived = dispatches.length > 0 && dispatches.every((d) => d.verdict?.status === 'waived')
      if (hasUnmergedWorkspace && !waived) {
        return { status: 'in_progress', phase: 'needs_confirmation', waitingOnYou: true, gateReason: 'unmerged' }
      }
      return { status: 'completed', phase: 'completed', waitingOnYou: false }
    }
    default:
      return { status: 'pending', phase: 'pending', waitingOnYou: false }
  }
}

function inferCategory(title: string): ProjectBoardCategory {
  const lower = title.toLowerCase()
  if (/(调研|研究|research|方案分析|可行性)/.test(lower)) return 'research'
  if (/(fix|bug|error|crash|修复|报错|异常|问题)/.test(lower)) return 'bug'
  if (/(refactor|cleanup|重构|整理)/.test(lower)) return 'refactor'
  if (/(test|spec|测试|单测)/.test(lower)) return 'test'
  if (/(doc|readme|文档)/.test(lower)) return 'docs'
  if (/(ui|style|css|样式|界面|看板|按钮)/.test(lower)) return 'ui'
  return 'feature'
}
