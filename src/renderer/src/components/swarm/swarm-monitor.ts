import { createStore } from 'zustand/vanilla'
import { isAgentTreeGoal } from '../../../../../kun/src/shared/ultra-routing'
import { mergeGraphChildDiagnostics } from '../../graph/graph-child-runtime'
import { graphRuntimeClient } from '../../graph/graph-runtime-client'
import { subscribeBackgroundGraphChanges, useGraphStore } from '../../graph/graph-store'
import type { GraphViewState } from '../../graph/graph-store-types'
import type { GraphPlanningDraftView } from '../../graph/graph-types'
import { useActivityStore } from '../../store/activity-store'
import { isComposerGraphRunTerminal, isSwarmRun } from '../chat/composer-graph-preview'
import { currentSwarm, swarmId, swarmLive, type SwarmSource } from './swarm-tree'

const REFRESH_MS = 5_000
const RECONCILE_MS = 30_000
const RETRY_DELAYS = [1_000, 2_000, 4_000]
const created = (item: SwarmSource) => 'run' in item ? item.run.createdAt : item.draft.draft.createdAt
type RunPointer = { id: string; createdAt: string; live: boolean; lastEventSeq?: number }

// One lightweight index per workbench. Never bind the foreground Graph store to
// a background thread, even briefly: doing that resets its SSE replay cursor.
export function createSwarmMonitor() {
  const store = createStore<ReadonlyMap<string, SwarmSource>>(() => new Map())
  let listed = new Set<string>()
  // The sidebar can load its pages after discovery. Retain just the latest
  // matching run pointer per thread and uncommitted drafts, not every goal.
  const runs = new Map<string, RunPointer>()
  const plans = new Map<string, GraphPlanningDraftView>()
  const retries = new Map<string, ReturnType<typeof setTimeout>>()
  const loading = new Set<string>()
  let generation = 0
  let started = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let polling = false
  const put = (id: string, next?: SwarmSource) => {
    if (!started || !listed.has(id)) return
    const prev = store.getState().get(id)
    if (prev === next) return
    if (next && prev) {
      if (swarmId(next) !== swarmId(prev)) {
        if (created(next) < created(prev)) return
      } else if ('run' in prev) {
        if (!('run' in next) || next.run.lastEventSeq < prev.run.lastEventSeq ||
          (next.run === prev.run && next.childRuns === prev.childRuns)) return
      } else if ('draft' in next && (prev.draft === next.draft || prev.draft.draft.revision > next.draft.draft.revision)) return
    }
    const map = new Map(store.getState())
    if (next) map.set(id, next)
    else map.delete(id)
    store.setState(map, true)
    schedule()
  }
  const sync = (state: GraphViewState, prev?: GraphViewState) => {
    const id = state.threadId
    if (!id || !listed.has(id)) return
    if (prev && prev.threadId === id && state.runs === prev.runs && state.drafts === prev.drafts && state.childRuns === prev.childRuns) return
    const next = currentSwarm(id, state.runs, state.drafts, state.childRuns)
    const cached = store.getState().get(id)
    if (cached && 'draft' in cached && state.drafts.some(({ draft }) =>
      draft.id === cached.draft.draft.id && draft.status === 'cancelled')) {
      plans.delete(id)
      put(id, undefined)
    }
    // Empty state during a rebind is not a cancellation.
    if (next) put(id, next)
  }
  async function hydrate(threadId: string, runId: string, epoch: number, live: boolean) {
    if (loading.has(runId)) return
    loading.add(runId)
    try {
      const [run, diagnostics] = await Promise.all([
        graphRuntimeClient.getRun(runId),
        live ? graphRuntimeClient.delegationDiagnostics(threadId).catch(() => null) : null
      ])
      if (epoch !== generation || run.id !== runId || run.threadId !== threadId || !isSwarmRun(run)) return
      const current = store.getState().get(threadId)
      const children = current && 'run' in current && current.run.id === runId ? current.childRuns : {}
      put(threadId, { run, childRuns: mergeGraphChildDiagnostics(children, diagnostics, threadId) })
    } finally {
      if (epoch === generation) loading.delete(runId)
    }
  }
  async function refresh(id: string, source: SwarmSource, epoch: number) {
    if (epoch !== generation || store.getState().get(id) !== source) return
    const graph = useGraphStore.getState()
    if (graph.threadId === id && (graph.runs.some(run => run.id === swarmId(source)) ||
      graph.drafts.some(view => view.draft.reservedRunId === swarmId(source)))) {
      // The open dashboard already has SSE and its own snapshot backstop.
      // bindGraphThread starts at 'connecting' even with the dashboard closed.
      if (!graph.loading && graph.syncStatus !== 'live') await graph.refreshThread(id, { silent: true })
      return
    }
    if ('run' in source) return hydrate(id, source.run.id, epoch, true)
    const view = await graphRuntimeClient.getDraft(source.draft.draft.id)
    if (epoch !== generation || view.draft.threadId !== id || view.draft.id !== source.draft.draft.id ||
      store.getState().get(id) !== source || view.draft.revision < source.draft.draft.revision) return
    if (view.draft.status === 'cancelled' || view.draft.status === 'committed') plans.delete(id)
    if (view.draft.status === 'committed') return hydrate(id, view.draft.committedRunId ?? view.draft.reservedRunId, epoch, true)
    put(id, view.draft.status === 'cancelled' ? undefined : { draft: view })
  }
  function schedule() {
    if (!started || timer || polling || !Array.from(store.getState().values()).some(swarmLive)) return
    const epoch = generation
    timer = setTimeout(async () => {
      timer = undefined
      polling = true
      for (const [id, source] of store.getState()) {
        if (epoch !== generation) return
        if (swarmLive(source)) await refresh(id, source, epoch).catch(() => { /* keep the last good snapshot */ })
      }
      if (epoch !== generation) return
      polling = false
      schedule()
    }, REFRESH_MS)
  }
  async function restore(ids: Iterable<string>, epoch: number, attempt = 0) {
    for (const id of ids) {
      if (epoch !== generation) return
      if (!listed.has(id)) continue
      const draft = plans.get(id)
      if (draft) put(id, { draft })
      const row = runs.get(id)
      if (!row || retries.has(row.id)) continue
      const current = store.getState().get(id)
      if (current && created(current) > row.createdAt && swarmId(current) !== row.id) continue
      if (current && 'run' in current && current.run.id === row.id &&
        (row.lastEventSeq ?? 0) <= current.run.lastEventSeq && (row.live || !swarmLive(current))) continue
      try {
        await hydrate(id, row.id, epoch, row.live)
      } catch {
        // An undisplayed run has no live polling timer yet. Bound retries per
        // discovery and recheck the pointer, visibility and epoch on each try.
        const delay = RETRY_DELAYS[attempt]
        if (epoch !== generation || delay === undefined || !listed.has(id)) continue
        retries.set(row.id, setTimeout(() => {
          retries.delete(row.id)
          if (runs.get(id)?.id === row.id) void restore([id], epoch, attempt + 1)
        }, delay))
      }
    }
  }
  async function discover(epoch: number, scope?: string) {
    const [summaries, drafts] = await Promise.all([
      graphRuntimeClient.listRunSummaries(scope).catch(() => []),
      graphRuntimeClient.listDrafts(scope).catch(() => [])
    ])
    if (epoch !== generation) return
    const changed = new Set<string>()
    for (const view of drafts) {
      const { threadId, status, goal, id, createdAt, revision } = view.draft
      if ((scope && threadId !== scope) || !isAgentTreeGoal(goal)) continue
      const previous = plans.get(threadId)?.draft
      if (previous && (previous.createdAt > createdAt || (previous.id === id && previous.revision > revision))) continue
      if (status === 'cancelled' || status === 'committed') {
        if (previous?.id === id) plans.delete(threadId)
        const current = store.getState().get(threadId)
        if (status === 'cancelled' && current && 'draft' in current && current.draft.draft.id === id &&
          current.draft.draft.revision <= revision) put(threadId, undefined)
      } else {
        if (previous?.id !== id || previous.revision < revision) plans.set(threadId, view)
        changed.add(threadId)
      }
    }
    const candidates = summaries.filter(item => (!scope || item.threadId === scope) && isAgentTreeGoal(item.goal))
    candidates.sort((a, b) => Number(isComposerGraphRunTerminal(a)) - Number(isComposerGraphRunTerminal(b)) ||
      b.createdAt.localeCompare(a.createdAt))
    const seen = new Set<string>()
    for (const row of candidates) {
      const { threadId, id, createdAt, lastEventSeq } = row
      if (seen.has(threadId)) continue
      seen.add(threadId)
      const previous = runs.get(threadId)
      if (previous && (previous.createdAt > createdAt ||
        (previous.id === id && (previous.lastEventSeq ?? 0) > (lastEventSeq ?? 0)))) continue
      runs.set(threadId, { id, createdAt, lastEventSeq, live: !isComposerGraphRunTerminal(row) })
      changed.add(threadId)
    }
    await restore(changed, epoch)
  }
  return {
    store,
    list(ids: string[]) {
      const added = started ? ids.filter(id => !listed.has(id)) : []
      listed = new Set(ids)
      const map = store.getState()
      if (Array.from(map.keys()).some(id => !listed.has(id))) {
        store.setState(new Map([...map].filter(([id]) => listed.has(id))), true)
      }
      if (started) sync(useGraphStore.getState())
      if (added.length) void restore(added, generation)
    },
    start() {
      started = true
      const epoch = ++generation
      const unsubscribe = useGraphStore.subscribe(sync)
      sync(useGraphStore.getState())
      // Coalesce lifecycle bursts. The activity feed covers background threads
      // without a dashboard SSE subscription. No per-row event streams.
      let hints = new Set<string>()
      let pending: ReturnType<typeof setTimeout> | undefined
      let discovering = false
      const scan = async () => {
        if (discovering || epoch !== generation) return
        discovering = true
        const scope = hints.size === 1 ? [...hints][0] : undefined
        hints = new Set()
        try { await discover(epoch, scope) } finally {
          discovering = false
          if (epoch === generation && hints.size) queueScan()
        }
      }
      function queueScan() {
        if (!discovering && !pending) pending = setTimeout(() => { pending = undefined; void scan() }, 150)
      }
      const hint = (threadId: string) => {
        if (!listed.has(threadId)) return
        hints.add(threadId)
        queueScan()
      }
      const unsubscribeEvents = subscribeBackgroundGraphChanges(hint)
      const unsubscribeActivity = useActivityStore.subscribe(({ rows }, prev) => {
        if (rows === prev.rows) return
        for (const row of Object.values(rows)) {
          if ((row.kind === 'graph-attempt' || row.childLauncher === 'graph') && row.parentThreadId &&
            prev.rows[row.unitId]?.mainState !== row.mainState) hint(row.parentThreadId)
        }
      })
      void scan()
      // Recover missed starts (including queued turns with no worker yet) and
      // older runtimes without the activity feed, even when nothing is live.
      const reconcile = setInterval(() => { if (listed.size && !pending) void scan() }, RECONCILE_MS)
      return () => {
        unsubscribe()
        unsubscribeEvents()
        unsubscribeActivity()
        generation++
        started = polling = false
        clearInterval(reconcile)
        clearTimeout(pending)
        clearTimeout(timer)
        timer = undefined
        for (const retry of retries.values()) clearTimeout(retry)
        retries.clear()
        loading.clear()
        plans.clear()
        runs.clear()
        store.setState(new Map(), true)
      }
    }
  }
}
