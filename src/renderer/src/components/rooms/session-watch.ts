import { create } from 'zustand'
import { KUN_DEFAULT_AGENT_ID } from '@shared/rooms-api'
import type { WatchCommand, WatchDashboard, WatchEntry } from '@shared/rooms-api'
import i18n from '../../i18n'
import { roomPath, roomRequestId, roomsClient, roomsRequest } from './rooms-client'

export type WatchIntent = {
  threadId?: string; roomId?: string; entryId?: string
  draft?: Pick<Extract<WatchCommand, { action: 'start' }>, 'selections' | 'until'> & { ambiguous?: boolean; pick?: 'one' | 'many' }
}
export function defaultManagedUntil(): string {
  return new Date(Date.now() + 86400000).toISOString()
}
export function defaultWatchUntil(): string {
  const date = new Date()
  if (date.getHours() >= 8) date.setDate(date.getDate() + 1)
  date.setHours(8, 0, 0, 0)
  return new Date(Math.min(date.getTime(), Date.now() + 86400000)).toISOString()
}
export const useWatchStore = create<{
  intent: WatchIntent | null
  counts: { roomId: string; needs: number; active: number; entries?: WatchEntry[] } | null
}>(() => ({ intent: null, counts: null }))

export const watchAvailable = () => typeof window !== 'undefined' && !window.kunGui?.isRemoteWeb
export function openSessionWatch(intent: WatchIntent): void {
  if (watchAvailable()) useWatchStore.setState({ intent })
}

// Unlike general handoffs, a watch must never use a selected or fallback DM.
export async function resolveWatchRoom(expectedRoomId?: string): Promise<string> {
  const entry = await roomsRequest<{ roomId?: string; agentId?: string }>('/v1/agents/chat-entry', 'POST',
    { action: 'initialize', clientRequestId: roomRequestId() })
  if (entry.roomId && (!expectedRoomId || expectedRoomId === entry.roomId) && entry.agentId === KUN_DEFAULT_AGENT_ID) {
    const { room } = await roomsClient.get(entry.roomId)
    const member = room.members?.find(item => item.id === room.defaultMemberId)
    if (room.id === entry.roomId && room.conversationKind === 'user_agent' && !room.deletedAt && !room.archivedAt &&
      member?.enabled && !member.removedAt && member.participantAgentId === KUN_DEFAULT_AGENT_ID) return room.id
  }
  throw new Error(i18n.t('agentIntegrations.askKunUnavailable', { ns: 'common' }))
}

export function readWatch(roomId: string, signal: AbortSignal, candidates = false, threadId?: string) {
  const query = candidates ? `?candidates=1${threadId ? `&threadId=${encodeURIComponent(threadId)}` : ''}` : ''
  return roomsRequest<WatchDashboard>(`${roomPath(roomId)}/session-watch${query}`, 'GET', undefined, signal)
}
export async function postWatch(roomId: string, command: WatchCommand) {
  const result = await roomsRequest<{ ok: true }>(`${roomPath(roomId)}/session-watch`, 'POST', command)
  if (result.ok !== true) throw new Error(i18n.t('watch.failed', { ns: 'common' }))
}

// The runtime currently sends display text for candidate states. Keep free-form summaries intact.
const stateKeys: Record<string, string> = {
  '等待权限审批': 'approval', '等待回答': 'user_input', '排队中': 'queued', '进行中': 'running',
  '本轮已完成': 'completed', '已中止': 'aborted', '运行失败': 'failed'
}
export function watchStateLabel(state: string) {
  return i18n.t(`watch.states.${stateKeys[state] ?? state}`, { ns: 'common', defaultValue: state })
}

export function watchStatus(entry: WatchEntry, now = Date.now()): WatchEntry['status'] {
  if (entry.status === 'completed' || entry.status === 'stopped') return entry.status
  return Date.parse(entry.until) > now ? entry.status : 'expired'
}
export const isActiveWatch = (entry: WatchEntry) => ['running', 'waiting', 'review', 'paused'].includes(watchStatus(entry))
export const needsDecision = (entry: WatchEntry) => ['waiting', 'review'].includes(watchStatus(entry))
export function publishWatchCounts(roomId: string, entries: WatchEntry[]) {
  useWatchStore.setState({ counts: { roomId, entries, needs: entries.filter(needsDecision).length, active: entries.filter(isActiveWatch).length } })
}

export function watchLabel(entry: WatchEntry): string {
  const status = watchStatus(entry)
  if (status === 'waiting' && entry.permissionPending) return i18n.t('watch.states.approval', { ns: 'common' })
  const stage = status === 'completed' && entry.target !== 'notify' && entry.stage === 'accepted' ? 'accepted'
    : status === 'completed' && entry.target === 'notify' ? 'notified'
      : status === 'running' && entry.stage && ['checking', 'repairing', 'rechecking', 'deciding', 'advancing', 'recovering'].includes(entry.stage) ? entry.stage
        : status === 'waiting' && entry.stage === 'unverified' && !entry.input ? 'unverified' : null
  return i18n.t(stage ? `watchUI.${stage}` : `watch.status.${status}`, { ns: 'common' })
}

export function watchBudget(entry: WatchEntry) {
  return entry.budget ?? (entry.target === 'auto' ? { rounds: 12, revisions: 5 } : { rounds: 3, revisions: 2 })
}

export function canSupplement(entry: WatchEntry) {
  return entry.target === 'auto' && !entry.observeOnly && isActiveWatch(entry)
}

type Decision = Extract<WatchCommand, { action: 'decide' }>
export function watchDecision(entry: WatchEntry, decision: Decision['decision'], value?: string | number): Decision | null {
  if (!isActiveWatch(entry)) return null
  const command: Decision = { action: 'decide', id: entry.id, revision: entry.revision, decision }
  if (decision === 'stop') return command
  if (entry.status === 'paused') return decision === 'resume' ? command : null
  if (decision === 'pause') return command
  if (entry.observeOnly || entry.target === 'notify' || entry.permissionPending) return null
  if (decision === 'retry') return !entry.input && entry.status === 'waiting' && entry.stage === 'unverified' &&
    (entry.target === 'auto' || entry.target === 'inspect') ? command : null
  if (decision === 'answer') {
    const input = entry.input
    if (entry.status !== 'waiting' || !input || typeof value !== 'number' || !Number.isInteger(value) ||
      value < 0 || value >= input.options.length) return null
    return { ...command, inputId: input.id, option: value }
  }
  if (entry.status !== 'review' || !entry.design?.digest.trim() || !['review', 'design', 'auto'].includes(entry.target)) return null
  const digest = entry.design.digest
  const budget = watchBudget(entry)
  if (decision === 'revise') {
    const feedback = typeof value === 'string' ? value.trim() : ''
    return entry.rounds < budget.rounds && entry.revisions < budget.revisions && feedback && feedback.length <= 1600 ? { ...command, digest, feedback } : null
  }
  if (decision === 'deliver' || (decision === 'approve' && (entry.target === 'review' || entry.target === 'auto') && !entry.design.approvalBlocked && entry.rounds < budget.rounds)) return { ...command, digest }
  return null
}
