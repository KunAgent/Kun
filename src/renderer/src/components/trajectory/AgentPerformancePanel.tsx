import { useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { fetchAgentPerformance, type AgentPerformanceRun } from '../../agent/trajectory'

import { agentRenderTiming, percentiles, type RenderTiming } from '../../agent/agent-render-timing'

type Run = AgentPerformanceRun & RenderTiming & { threadId: string }
const timings = [
  ['visible', 'visibleMs'], ['receive', 'receiveMs'], ['paint', 'paintMs'], ['acquire', 'acquireMs'],
  ['startup', 'startupMs'], ['text', 'firstTextMs'], ['tool', 'toolWaitMs'], ['total', 'totalMs']
] as const
type Snapshot = { groups: Map<string, Run[]>; partial: boolean; unavailable: boolean }

async function snapshot(ids: string[], harnessId?: string): Promise<Snapshot> {
  const groups = new Map<string, Run[]>()
  let partial = false
  let failed = 0
  // Sequential reads bound the number of concurrent event-log pages in memory.
  for (const threadId of ids) {
    try {
      const page = await fetchAgentPerformance(threadId, harnessId)
      partial ||= page.partial
      for (const run of page.runs) {
        if (run.harnessId === 'kun' || (harnessId && harnessId !== run.harnessId)) continue
        const rows = groups.get(run.harnessId) ?? []
        rows.push({ ...run, threadId, ...agentRenderTiming(threadId, run.turnId) })
        groups.set(run.harnessId, rows)
      }
    } catch {
      failed++
    }
  }
  for (const runs of groups.values()) runs.sort((a, b) => (b.startedAt ?? -Infinity) - (a.startedAt ?? -Infinity))
  return { groups, partial: partial || failed > 0, unavailable: failed > 0 && failed === ids.length }
}

/** Shared by the Agent's connection diagnostics and the current conversation's trajectory. */
export function AgentPerformancePanel({ threadIds, harnessId }: {
  threadIds: () => string[]
  harnessId?: string
}): ReactElement {
  const { t } = useTranslation('common')
  const [data, setData] = useState<Snapshot>()
  const [loading, setLoading] = useState(false)
  const refresh = async (): Promise<void> => {
    if (loading) return
    setLoading(true)
    try {
      setData(await snapshot(threadIds(), harnessId))
    } finally {
      setLoading(false)
    }
  }
  return <details className="min-w-0 shrink-0 border-b border-ds-muted px-3 text-[12px] text-ds-muted"
    data-agent-performance={harnessId ?? 'thread'} onToggle={event => { if (event.currentTarget.open) void refresh() }}>
    <summary className="cursor-pointer py-2 font-medium text-ds-ink">{t('agentCenter.performance.title')}</summary>
    <div className="max-h-[min(36vh,360px)] space-y-2 overflow-auto pb-3" aria-busy={loading}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span>{harnessId ? t('agentCenter.performance.recent') : t('agentCenter.performance.thread')}</span>
        <button type="button" className="text-accent hover:underline" disabled={loading} onClick={() => void refresh()}>
          {loading ? t('agentCenter.performance.loading') : t('agentCenter.performance.refresh')}
        </button>
      </div>
      {data?.unavailable ? <p role="alert">{t('agentCenter.performance.unavailable')}</p> : data ? <>
        {data.partial ? <p role="status" className="text-ds-status-warning">{t('agentCenter.performance.partial')}</p> : null}
        {!data.groups.size ? <p>{t('agentCenter.performance.empty')}</p> : <><p>{t('agentCenter.performance.method')}</p><p>{t('agentCenter.performance.localMethod')}</p></>}
        {Array.from(data.groups, ([id, runs]) => <section key={id} data-performance-agent={id}>
          <h4 className="sticky top-0 flex flex-wrap justify-between gap-1 bg-ds-subtle px-2 py-1 font-medium text-ds-ink">
            <span className="break-all">{id}</span>
            <span>{t('agentCenter.performance.summary', { runs: runs.length, failures: runs.filter(run => run.status === 'failed').length })}</span>
          </h4>
          <table className="w-full text-right tabular-nums" data-agent-percentiles>
            <thead><tr><th className="text-left">ms</th><th>n</th><th>P50</th><th>P95</th></tr></thead>
            <tbody>{timings.map(([label, key]) => {
              const stats = percentiles(runs.map(run => run[key]))
              return stats ? <tr key={key}>
                <th scope="row" className="text-left font-normal">{t(`agentCenter.performance.${label}`)}</th>
                <td>{stats.count}</td><td>{stats.p50.toLocaleString()}</td><td>{stats.p95.toLocaleString()}</td>
              </tr> : null
            })}</tbody>
          </table>
          {runs.map(run => <RunRow key={`${run.threadId}:${run.turnId}`} run={run} />)}
        </section>)}
      </> : null}
    </div>
  </details>
}

function RunRow({ run }: { run: Run }): ReactElement {
  const { t } = useTranslation('common')
  const unknown = t('agentCenter.performance.unknown')
  const metrics = timings.map(([label, key]) => [t(`agentCenter.performance.${label}`), run[key] ?? null] as const)
  return <div className="space-y-1 border-b border-ds-muted px-2 py-2" data-performance-turn={run.turnId}>
    <div className="flex flex-wrap gap-x-2">
      <span title={`${run.threadId} / ${run.turnId}`}>{run.startedAt === null ? unknown : new Date(run.startedAt).toLocaleString()}</span>
      <strong className={run.status === 'failed' ? 'break-all text-ds-status-danger' : 'text-ds-ink'}>
        {t(`agentCenter.performance.${run.status}`)}{run.status === 'failed' ? ` · ${run.failureCode ?? unknown}` : ''}
      </strong>
      <span>{t('agentCenter.performance.pool')} · {run.poolState ? t(`agentCenter.performance.${run.poolState}`) : unknown}</span>
      {run.session ? <span>{t(`agentCenter.performance.${run.session}`)}</span> : null}
    </div>
    <dl className="grid grid-cols-[repeat(auto-fit,minmax(90px,1fr))] gap-x-2 gap-y-1">
      {metrics.map(([label, ms]) => <div key={label}><dt>{label}</dt>
        <dd className="font-medium tabular-nums text-ds-ink">{ms === null ? unknown : `${ms.toLocaleString()} ms`}</dd></div>)}
    </dl>
    <p>{t('agentCenter.performance.recovery')} · {run.recovery ? t(`agentCenter.performance.${run.recovery}`) : unknown}
      {run.recoveryStage ? ` · ${run.recoveryStage}` : ''}</p>
  </div>
}
