import type { TurnItem } from '../contracts/items.js'
import type { ThreadRecord } from '../contracts/threads.js'
import type { WorkbenchLink } from '../contracts/workbench-links.js'
import { interactionFingerprint } from '../rooms/room-interaction-store.js'
import { WorkbenchBridge } from './bridge.js'
import { hasOriginalWorkspace, hasUserSteering, ownsTarget } from './disconnect-recovery.js'
import { countRunLinks, readWorkbenchLink, updateWorkbenchLink } from './link-store.js'
import { taskSource } from './task-source.js'
import { assess, checklist, collectEvidence } from './watch-acceptance.js'
import { watchRoute, watchScope } from './watch-policy.js'

type Review = NonNullable<WorkbenchLink['review']>

/** A failed local check remains visible even if the reviewer isn't available.
 * Only the final verification after the last potential mutation counts. */
function lastCheckFailed(items: TurnItem[], threadId: string, turnId: string) {
  for (const item of items.slice().reverse()) {
    if (item.kind !== 'tool_result' || item.role !== 'tool' || item.threadId !== threadId || item.turnId !== turnId) continue
    if (item.toolName === 'verify_changes') return (item.output as { status?: unknown } | null)?.status === 'failed'
    if (item.toolKind === 'file_change' || ['bash', 'write', 'edit'].includes(item.toolName)) break
  }
  return false
}

/** Use only the existing private Kun reviewer, never a fallback connection. A
 * permission change, user takeover or new turn invalidates an in-flight review. */
async function binding(bridge: WorkbenchBridge, initial: WorkbenchLink) {
  const link = await readWorkbenchLink(bridge.store, initial.roomId, initial.id)
  if (link.status !== 'running' || link.review?.status !== 'checking' || link.turnId !== initial.turnId ||
    link.threadId !== initial.threadId || !link.threadId || link.cancelRequested || link.userTookOver) return
  const thread = await bridge.deps.threads.getMetadata(link.threadId)
  const turn = thread?.turns.at(-1)
  if (!thread || !turn || turn.id !== link.turnId || turn.status !== 'completed' || hasUserSteering(turn) ||
    !ownsTarget(link, thread) || thread.queueControl || ['archived', 'deleted'].includes(thread.status) ||
    (turn.harnessId ?? thread.harnessId ?? 'kun') !== 'kun') return
  const source = await taskSource(bridge, link)
  if (!source || await countRunLinks(bridge.store, link.roomId, source.run.id) !== 1) return
  const access = await watchScope(bridge, link.roomId)
  const cap = link.dispatchCapabilities
  if (access.restricted || access.agent.id !== link.participantAgentId || access.member.id !== link.memberId ||
    (link.surface === 'work' && access.scope.policy.work === 'off') || cap?.allowedReadPaths || cap?.allowedToolNames ||
    cap?.blockedToolNames.some(name => ['read', 'read_code_thread', 'verify_changes'].includes(name))) return
  const root = await bridge.resolveDirectory(link.request.workspaceRoot ?? '')
  if (!root || !WorkbenchBridge.withinAgentLimits(access.scope, root) || !WorkbenchBridge.withinAgentLimits(access.scope, thread.workspace) ||
    !await hasOriginalWorkspace(bridge, link, thread, root)) return
  const route = await watchRoute(bridge.deps, access)
  const { providerId, accountId } = route.main
  if (!route.available || !providerId || source.run.providerId !== providerId || source.run.accountId !== accountId ||
    source.run.model !== route.main.model || cap?.blockedProviderIds.includes(providerId) ||
    (cap?.allowedProviderIds && !cap.allowedProviderIds.includes(providerId))) return
  const requirement = [...source.messages.map(m => m.text), link.request.goal || link.request.title, link.request.acceptance].filter(Boolean).join('\n')
  if (requirement.length > 2400) return
  const key = interactionFingerprint([link.request, source.messages, route.fingerprint, thread.workspace, link.turnId])
  return { thread, route, requirement, key }
}

async function inspect(bridge: WorkbenchBridge, link: WorkbenchLink): Promise<Review> {
  const turnId = link.turnId!, unknown = { turnId, status: 'unverified' } as const
  const initial = await binding(bridge, link)
  if (!initial || !bridge.deps.watchReasoner) return unknown
  const { thread, route, requirement, key } = initial
  const evidence = async (target: ThreadRecord) => {
    const items = (await bridge.deps.sessions.loadItems(target.id)).filter(i => i.turnId === turnId && i.threadId === target.id)
    return collectEvidence(target, items, { id: link.id }, target.workspace)
  }
  const data = await evidence(thread)
  if (data.stale) return { turnId, status: 'stale' }
  if (data.check === 'failed') return { turnId, status: 'checks_failed' }
  // Design approval, graph outputs and self-reported answers are not proof of implementation.
  if (data.design || !data.sources.length || (data.paths.length && data.check !== 'passed') ||
    (link.surface === 'code' && !data.writePaths.length)) return unknown
  const criteria = checklist(requirement)
  const material = JSON.stringify({ stage: 'delivery', criteria: criteria.map(c => c.text), files: data.paths,
    check: data.check, sources: data.sources })
  if (!criteria.length || material.length > 38000) return unknown
  const guard = async () => {
    if ((await binding(bridge, link))?.key !== key) throw new Error('Review scope changed')
  }
  await guard()
  const result = await bridge.deps.watchReasoner({ kind: 'accept', ...route.main, requirement, material, guard })
  const fresh = await binding(bridge, link)
  if (fresh?.key !== key || (await evidence(fresh.thread)).fingerprint !== data.fingerprint) return { turnId, status: 'stale' }
  const { passed, missing, reviewed } = assess({ criteria }, data, result)
  return { turnId, status: passed ? 'passed' : missing.length ? 'missing' : 'unverified',
    matched: reviewed.filter(c => c.status === 'passed').length, total: reviewed.length }
}

/** null keeps the execution open for a later tick. Claim durably before spending
 * a single review call. A lost receipt is inconclusive, never a reason to rerun. */
export async function reviewDelivery(bridge: WorkbenchBridge, link: WorkbenchLink, thread: ThreadRecord,
  turnId: string, items: TurnItem[]): Promise<Review | null | undefined> {
  if (link.origin.kind !== 'tool' || !['code_task', 'work_task'].includes(link.kind) || link.request.schedule) return
  const unknown = { turnId, status: 'unverified' } as const
  if (link.review?.turnId === turnId) {
    if (link.review.status !== 'checking') return link.review
    return bridge.reviews.has(link.id) ? null : unknown
  }
  if (lastCheckFailed(items, thread.id, turnId)) return { turnId, status: 'checks_failed' }
  if (link.request.report !== 'final' || !bridge.deps.watchReasoner || turnId !== link.turnId || !ownsTarget(link, thread) ||
    link.request.execution?.orchestration === 'graph' || !items.some(i => i.threadId === thread.id && i.turnId === turnId &&
      i.kind === 'tool_result' && i.role === 'tool' && i.status === 'completed' && !i.isError && i.meta?.fileState &&
      ['write', 'edit'].includes(i.toolName))) return unknown
  if (bridge.reviews.size >= 2) return null
  let claimed = false
  const claim = await updateWorkbenchLink(bridge.store, link.roomId, link.id, current => {
    claimed = !current.cancelRequested && !current.userTookOver && current.status === link.status &&
      current.turnId === turnId && current.threadId === thread.id && !current.review
    return claimed ? { status: 'running', review: { turnId, status: 'checking' }, activity: undefined, attention: undefined } : null
  })
  if (!claimed) return null
  const work = inspect(bridge, claim).catch(() => unknown).then(async review => {
    await updateWorkbenchLink(bridge.store, link.roomId, link.id, current =>
      current.revision === claim.revision && !current.cancelRequested && !current.userTookOver ? { review } : null)
  }).catch(() => { /* An interrupted claim is projected as unverified on the next tick. */ }).finally(() => {
    bridge.reviews.delete(link.id)
    bridge.wake()
  })
  bridge.reviews.set(link.id, work)
  return null
}
