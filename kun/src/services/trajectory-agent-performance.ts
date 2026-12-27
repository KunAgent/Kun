import type { RuntimeEvent } from '../contracts/events.js'
import { turnPoolSample } from '../runtime/harness-turn-timing.js'
import type { AgentPerformance, AgentPerformanceRun } from '../contracts/trajectory-agent-performance.js'
import type { Turn } from '../contracts/turns.js'
import type { SessionStore } from '../ports/session-store.js'
import { isAgentTurn } from './trajectory-agent-requests.js'

const MAX_TURNS = 24
const MAX_EVENTS = 2048
const MAX_BYTES = 4 * 1024 * 1024

type RunTurn = Pick<Turn, 'id' | 'harnessId' | 'status' | 'startedAt' | 'finishedAt' | 'terminalCode' | 'interruptedResume' | 'admissionPending'>

function time(value?: string): number | null {
  const ms = value ? Date.parse(value) : NaN
  return Number.isFinite(ms) ? ms : null
}

function elapsed(start: number | null, end: number | null): number | null {
  return start !== null && end !== null && end >= start ? end - start : null
}

// Ready → result includes approval/queue wait. Some SDKs never emit started;
// prefer ready consistently, falling back to started only when ready is absent.
function toolWait(events: readonly RuntimeEvent[], start: number | null, end: number | null): number | null {
  const pending = new Map<string, number>()
  const intervals: [number, number][] = []
  for (const event of events) {
    const at = time(event.timestamp)
    if (event.kind === 'tool_call_ready' || event.kind === 'tool_call_started') {
      const id = event.kind === 'tool_call_ready' ? event.callId : event.item.kind === 'tool_call' ? event.item.callId : null
      if (!id || at === null || (start !== null && at < start)) return null
      if (!pending.has(id)) pending.set(id, at)
    } else if (event.kind === 'tool_call_finished' && event.item.kind === 'tool_result') {
      const from = pending.get(event.item.callId)
      if (from === undefined || at === null || at < from || (end !== null && at > end)) return null
      intervals.push([from, at])
      pending.delete(event.item.callId)
    }
  }
  if (pending.size || !intervals.length) return null
  // Parallel calls share wall time, including nested intervals.
  let through = -Infinity
  let total = 0
  for (const [from, to] of intervals.sort(([a], [b]) => a - b)) {
    total += Math.max(0, to - Math.max(from, through))
    through = Math.max(through, to)
  }
  return total
}

function projectRun(turn: RunTurn & { status: AgentPerformanceRun['status']; harnessId: string }, events: RuntimeEvent[]): AgentPerformanceRun {
  const begin = events.find(event => event.kind === 'turn_started')
  const terminal = events.find(event => event.kind === `turn_${turn.status}`)
  const start = time(turn.startedAt ?? begin?.timestamp)
  const end = turn.status === 'running' ? null : time(turn.finishedAt ?? terminal?.timestamp)
  const code = turn.terminalCode ?? (terminal?.kind === 'turn_failed' ? terminal.code : undefined)
  // The first event in a retained tail need not be the first of the turn.
  // Do not report a later delta or a partial set of tool intervals as a total.
  const span = begin ? events.filter(event => event.seq >= begin.seq && (!terminal || event.seq <= terminal.seq)) : []
  const sessions = span.filter(event => event.kind === 'delegated_runtime').filter(event => !event.harnessId || event.harnessId === turn.harnessId)
  // Explicit outcomes remain trustworthy even when the log has lost the turn start.
  const continuation = events.filter(event => event.kind === 'harness_continuation_failed' ||
    event.kind === 'harness_session_recreated' || event.kind === 'harness_session_recreation_failed')
    .filter(event => event.harnessId === turn.harnessId).at(-1)
  const firstText = span.find(event => event.kind === 'assistant_text_delta' && event.item.kind === 'assistant_text' && event.item.text.trim())
  const latency = (event?: RuntimeEvent): number | null => {
    const at = time(event?.timestamp)
    return at !== null && end !== null && at > end ? null : elapsed(start, at)
  }
  return {
    turnId: turn.id, harnessId: turn.harnessId, startedAt: start, status: turn.status,
    failureCode: turn.status === 'failed' && code && /^[\w.:-]{1,128}$/.test(code) ? code : null,
    startupMs: latency(sessions[0]), firstTextMs: latency(firstText),
    toolWaitMs: terminal ? toolWait(span, start, end) : null,
    totalMs: elapsed(start, end),
    session: sessions.at(-1)?.phase ?? null,
    recoveryStage: continuation?.recreationError?.stage ?? continuation?.failure.stage ?? null,
    recovery: continuation?.kind === 'harness_session_recreated' ? 'recreated'
      : continuation?.kind === 'harness_session_recreation_failed' ? 'recreationFailed'
        : continuation ? 'continuationFailed'
          : turn.interruptedResume ? 'restart'
            : sessions.some(event => event.phase === 'rebased' && event.reason === 'native_state_unavailable') ? 'fallback'
              : span.some(event => event.kind === 'model_request_retry') ? 'retry' : null
  }
}

/** Opt-in only. Never replay the whole thread or load item bodies on the trajectory polling path. */
export async function loadAgentPerformance(
  store: Pick<SessionStore, 'highestSeq' | 'loadEventPage'>, threadId: string, turns: readonly RunTurn[], harnessId?: string
): Promise<AgentPerformance> {
  const selected = turns.filter((turn): turn is RunTurn & { status: AgentPerformanceRun['status']; harnessId: string } =>
    isAgentTurn(turn) && !turn.admissionPending && turn.status !== 'queued' && (!harnessId || turn.harnessId === harnessId))
    .slice(-MAX_TURNS).reverse()
  if (!selected.length) return { partial: false, runs: [] }
  const byTurn = new Map(selected.map(turn => [turn.id, [] as RuntimeEvent[]]))
  let partial = false
  try {
    if (store.loadEventPage) {
      const high = await store.highestSeq(threadId)
      const page = await store.loadEventPage(threadId, {
        sinceSeq: Math.max(0, high - MAX_EVENTS), maxEvents: MAX_EVENTS, maxBytes: MAX_BYTES, maxRecordBytes: MAX_BYTES
      })
      partial = page.hasMore
      let previous = 0
      for (const event of page.events) {
        if (event.seq <= previous) continue
        if (previous && event.seq !== previous + 1) {
          // Discard incomplete prefixes for turns that straddle a replay gap.
          for (const rows of byTurn.values()) {
            if (!rows.some(row => ['turn_completed', 'turn_aborted', 'turn_failed'].includes(row.kind))) rows.length = 0
          }
          partial = true
        }
        previous = event.seq
        if (event.threadId === threadId && event.turnId && !event.child) byTurn.get(event.turnId)?.push(event)
      }
    }
  } catch {
    // Unavailable/oversized log: metadata still gives reliable terminal outcomes.
    partial = true
  }
  const runs = selected.map(turn => {
    const events = byTurn.get(turn.id)!
    if (!events.some(event => event.kind === 'turn_started') ||
      (turn.status !== 'running' && !events.some(event => event.kind === `turn_${turn.status}`))) partial = true
    return { ...projectRun(turn, events), ...turnPoolSample(threadId, turn.id) }
  })
  return { partial, runs }
}
