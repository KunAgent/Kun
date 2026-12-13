import type { ThreadRecord } from '../contracts/threads.js'
import type { Turn } from '../contracts/turns.js'
import type { WorkbenchLink } from '../contracts/workbench-links.js'
import { isStreamDisconnectCode } from '../loop/stream-disconnection-failure.js'
import type { WorkbenchBridge } from './bridge.js'
import { executionMode } from './execution.js'
import { updateWorkbenchLink } from './link-store.js'

const BACKOFF_MS = [15_000, 60_000, 180_000] as const

/** Plans, goals, graph runs and schedules have their own admission and continuation rules. */
export function isDirectCodeTask(link: WorkbenchLink): boolean {
  return link.kind === 'code_task' && link.origin.kind === 'tool' && !link.request.schedule &&
    executionMode(link.request) === 'direct' && link.request.execution?.orchestration !== 'graph'
}

export const isTransportDisconnect = (turn: Turn) => isStreamDisconnectCode(turn.terminalCode) ||
  turn.terminalCode === 'codex_websocket_interrupted'

export const isRuntimeInterruption = (turn: Turn) => turn.terminalCode === 'owner_lease_expired' ||
  turn.terminalCode === 'orphaned_after_restart'

export const hasUserSteering = (turn: Turn) => Boolean(turn.steeringDeliveries?.some(
  (entry) => !entry.operationId.startsWith('workbench-steer-')))

export function ownsTarget(link: WorkbenchLink, thread: ThreadRecord): boolean {
  const origin = thread.workbenchOrigin
  return thread.id === link.threadId && origin?.linkId === link.id && origin.roomId === link.roomId &&
    origin.agentId === link.participantAgentId && thread.taskWorkspaceId === link.taskWorkspaceId
}

/** A reconnect must never recreate a missing checkout or fall back to the source repository. */
export async function hasOriginalWorkspace(bridge: WorkbenchBridge, link: WorkbenchLink, thread: ThreadRecord,
  directory: string): Promise<boolean> {
  if (link.request.isolation !== 'worktree') return thread.workspace === directory
  const workspace = link.taskWorkspaceId && bridge.taskWorkspaces?.get(link.taskWorkspaceId)
  return !!workspace && workspace.workspaceId === link.taskWorkspaceId && workspace.state === 'ready' &&
    workspace.ownerThreadId === thread.id && workspace.isolation === 'worktree' && workspace.sourceRoot === directory &&
    workspace.path !== directory && workspace.path === thread.workspace && await bridge.resolveDirectory(workspace.path) === workspace.path
}

/** Persist the wait directly from the live state. Even a transient failed projection closes the dispatch. */
export async function enterDisconnectWait(bridge: WorkbenchBridge, link: WorkbenchLink, turn: Turn): Promise<boolean> {
  const delay = BACKOFF_MS[link.disconnectTurnIds?.length ?? 0]
  if (delay === undefined) return false
  const wake = Date.now() + delay
  const waiting = await updateWorkbenchLink(bridge.store, link.roomId, link.id, (current) => {
    if (current.cancelRequested || current.userTookOver || current.threadId !== link.threadId ||
      current.turnId !== link.turnId || current.status !== link.status || current.clientRequestId !== link.clientRequestId) return null
    return { status: 'waiting', turnId: turn.id, clientRequestId: turn.clientRequestId,
      waitReason: 'disconnect', waitUntil: new Date(wake).toISOString(), waitDetail: undefined,
      attention: undefined, activity: undefined, snoozedUntil: undefined, restartWaitUntil: undefined,
      reported: undefined, result: undefined, finishedAt: undefined, error: undefined }
  })
  if (waiting.status === 'waiting') {
    bridge.reportPending.delete(link.id)
    bridge.nextWakeAt = Math.min(bridge.nextWakeAt ?? Infinity, wake)
  }
  return true
}

const resumeKey = (linkId: string, attempt: number) => `workbench-reconnect-${linkId}-${attempt}`

export function disconnectResumePatch(link: WorkbenchLink): Partial<WorkbenchLink> {
  const ids = link.disconnectTurnIds ?? []
  if (!link.turnId || !link.threadId || !isDirectCodeTask(link) || ids.length >= BACKOFF_MS.length || ids.includes(link.turnId)) {
    throw new Error('The interrupted Code task cannot be resumed safely.')
  }
  return { clientRequestId: resumeKey(link.id, ids.length + 1), disconnectTurnIds: [...ids, link.turnId] }
}

/** A later quota wait must not reuse the transport continuation's prompt or source guard. */
export function disconnectSourceId(link: WorkbenchLink): string | undefined {
  const ids = link.disconnectTurnIds
  return ids?.length && link.clientRequestId === resumeKey(link.id, ids.length) ? ids.at(-1) : undefined
}
