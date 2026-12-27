import type { TurnItem } from '../contracts/items.js'
import { scopePath, UltraPlan, type UltraAssessment, type UltraEvent, type UltraResearchTask } from '../contracts/ultra-plan.js'
import { ultraRestriction } from './kun-ultra-intent.js'
import { ultraCallPrefix } from './ultra-result-aggregator.js'

function overlaps(paths: readonly string[], occupied: Set<string>): boolean {
  for (const path of paths) {
    const key = path.toLowerCase()
    for (const other of occupied) {
      if (other === key || other.startsWith(key + '/') || key.startsWith(other + '/')) return true
    }
  }
  return false
}

/** Validate at submission AND replay. Never recover a task from model prose or a tool's free-text output. */
export function parseUltraPlan(raw: unknown): UltraPlan | undefined {
  const parsed = UltraPlan.safeParse(raw)
  if (!parsed.success) return
  const plan = parsed.data
  const writes = plan.strategy === 'parallel_implementation'
  if (writes && (plan.intent !== 'implementation' || !plan.tasks.length || plan.uncertainty !== 'low' ||
      plan.risk !== 'low' || (plan.confidence ?? 0) < 0.8)) return
  if (!writes && plan.strategy !== 'parallel_research') return plan.tasks.length ? undefined : plan
  if (!plan.tasks.length || (!writes && plan.tasks.length > 3) || ['conversation', 'explanation', 'unknown'].includes(plan.intent) ||
      ['small', 'trivial'].includes(plan.complexity) || plan.risk === 'high' || (plan.confidence ?? 1) < 0.6) return
  const paths = new Set<string>()
  const titles = new Set<string>()
  for (const task of plan.tasks) {
    const title = task.title.normalize('NFKC').toLowerCase()
    const scope = task.scope.map(scopePath)
    if (titles.has(title) || /[\p{Cc}\p{Cf}]/u.test(title) || !scope.every((p): p is string => !!p) ||
        [title, task.acceptance, ...scope].some(text => ultraRestriction(text) === 'sensitive') || overlaps(scope, paths)) return
    if (writes && (scope.some(path => /(?:^|\/)\.(?:git|kun)(?:\/|$)|\.(?:\/|$)/i.test(path)) ||
        /[\p{Cc}\p{Cf}]/u.test(task.acceptance))) return
    titles.add(title)
    task.scope = [...new Set(scope)]
    for (const path of scope) paths.add(path.toLowerCase())
  }
  return plan
}

/** Replay the ordered records for one turn, including calls without a paired result.
 * A batch reservation is the persisted call, not the projected UI count. */
export function ultraLedger(history: readonly TurnItem[]) {
  const events: UltraEvent[] = []
  function record(event: UltraEvent) {
    if (events.at(-1) !== event) events.push(event)
    if (events.length > 12) events.shift()
  }
  const messages: string[] = []
  const scopes = new Set<string>()
  const batches = new Set<number>()
  // Only the newest proposal can win; a late result must not revive superseded work.
  let pendingPlan: { callId: string; plan: UltraPlan } | undefined
  const completedDispatches = new Set<string>()
  let assessment: UltraAssessment | undefined
  let proposal: UltraResearchTask[] = []
  let hasPlan = false
  let contextReady = false
  let untracked = false
  let latestRetrieval: string | undefined
  let changedRequest = false
  for (const item of history) {
    if (item.kind === 'user_message') {
      if (item.messageSource || item.watchAction) continue
      record(messages.length ? 'user_steered' : 'turn_started')
      changedRequest = messages.length > 0
      messages.push(item.text)
      // An old proposal must not outlive a change in user intent.
      pendingPlan = undefined
      latestRetrieval = undefined
      assessment = undefined
      proposal = []
      contextReady = hasPlan = false
    } else if (item.kind === 'tool_call') {
      if (item.toolName === 'fast_context') latestRetrieval = item.callId
      if (item.toolName === 'ultra_plan') {
        proposal = []
        const plan = parseUltraPlan(item.arguments)
        pendingPlan = plan ? { callId: item.callId, plan } : undefined
      }
      if (item.toolName !== 'delegate_task' || !item.callId.startsWith(ultraCallPrefix)) continue
      pendingPlan = undefined
      proposal = []
      changedRequest = false
      if (item.callId.startsWith(ultraCallPrefix + 'review_')) continue
      const batch = item.ultraResearch?.batch
      batches.add(typeof batch === 'number' && Number.isSafeInteger(batch) && batch > 0 ? batch : 1)
      if (item.callId.startsWith(ultraCallPrefix + 'scope_')) {
        const paths = item.ultraResearch?.scope
        if (!Array.isArray(paths) || !paths.length || !paths.every(p => typeof p === 'string' && scopePath(p))) {
          untracked = true
        } else for (const path of paths) scopes.add(scopePath(path)!.toLowerCase())
      }
    } else if (item.kind === 'tool_result' && item.status !== 'pending' && item.status !== 'running') {
      const output = item.output && typeof item.output === 'object' ? item.output as Record<string, unknown> : {}
      const ok = item.status === 'completed' && !item.isError
      if (item.toolName === 'ultra_plan') {
        if (pendingPlan?.callId !== item.callId) continue
        const { plan } = pendingPlan
        pendingPlan = undefined
        if (!ok || output.status !== 'proposed' || output.strategy !== plan.strategy || output.tasks !== plan.tasks.length) continue
        const { tasks, ...next } = plan
        assessment = next
        hasPlan = true
        record('plan_submitted')
        // An investigation reserves reads, not writes. Both implementation scopes must survive together.
        if (plan.strategy === 'parallel_implementation') {
          proposal = tasks
          continue
        }
        proposal = tasks.filter(task => !overlaps(task.scope, scopes))
        if (proposal.length && batches.size) record('scope_expanded')
      } else if (item.toolName === 'fast_context' && item.callId === latestRetrieval && ok && output.status === 'completed') {
        contextReady = true
        record('context_ready')
      } else if (item.toolName === 'verify_changes' && output.status === 'failed') record('verification_failed')
      else if (item.toolName === 'delegate_task' && item.callId.startsWith(ultraCallPrefix)) record('investigation_completed')
      else if (item.toolName === 'worker_status' && ok && Array.isArray(output.workers)) {
        // worker_status returns a roster, including old dispatches from other turns.
        for (const row of output.workers) {
          if (!Array.isArray(row?.dispatches)) continue
          for (const dispatch of row.dispatches) {
            if (dispatch?.parentTurnId !== item.turnId || dispatch.state !== 'completed' || dispatch.prelaunchDisposition ||
                typeof dispatch.dispatchId !== 'string' || !dispatch.dispatchId || completedDispatches.has(dispatch.dispatchId)) continue
            completedDispatches.add(dispatch.dispatchId)
            record('worker_completed')
          }
        }
      }
    }
  }
  return { events, messages, assessment, hasPlan, contextReady, changedRequest, batches: batches.size, proposal, untracked }
}
