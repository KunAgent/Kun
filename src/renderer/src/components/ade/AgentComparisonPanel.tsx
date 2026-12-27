import { useEffect, useState, type ReactNode } from 'react'
import type { AdeHarnessRow } from '@shared/ade-harnesses'
import type { KunHarnessSettingsV1 } from '@shared/app-settings'
import { useChatStore } from '../../store/chat-store'
import { useAgentUpdateRunner } from '../../store/harness-update-runner'
import { extraRootsForWorkspace } from '../../lib/code-workspace-folder-lookup'
import { additionalWorkspacesForThread } from '../../lib/code-workspace-folder-sets'
import { useAgentActivityStore } from './agent-center-activity-store'
import { useComparisonCopy } from './agent-comparison-copy'
import { agentTasks, compareAgent, comparisonKeys, matchAgents, type AgentComparison, type AgentTask, type Requirement } from './agent-comparison'

function useRootCount() {
  return useChatStore(state => {
    const thread = state.activeThreadId ? state.threads?.find(t => t.id === state.activeThreadId) : undefined
    const root = state.activeThreadId ? thread?.workspace?.trim() : state.workspaceRoot?.trim()
    if (!root) return 0
    const extras = thread ? thread.additionalWorkspaces ?? [] : extraRootsForWorkspace(root, state.codeWorkspaceFolderSets)
    return 1 + additionalWorkspacesForThread(root, extras).length
  })
}

/** Kept mounted only while expanded. Never starts a test, changes the selected route or sends a task. */
export function AgentComparisonPanel({ rows, settings, inspect, refreshing }: {
  rows: AdeHarnessRow[]; settings: KunHarnessSettingsV1; refreshing: boolean
  inspect: (id: string, tab: 'connection' | 'version') => void
}) {
  const label = useComparisonCopy()
  const activity = useAgentActivityStore()
  const updates = useAgentUpdateRunner(state => state.items)
  const roots = useRootCount()
  const [task, setTask] = useState<AgentTask>()
  const [extra, setExtra] = useState<Requirement[]>([])
  const [verifiedOnly, setVerifiedOnly] = useState(false)
  const [, invalidate] = useState(0)
  // Expire a recommendation even if the settings tab stays open and the catalog is quiet.
  useEffect(() => {
    const now = Date.now()
    const expiry = Math.min(...rows.flatMap(row => row.readyProfiles?.flatMap(p =>
      [Date.parse(p.expiresAt ?? ''), Date.parse(p.verifiedUntil ?? '')]).filter(at => at > now) ?? []))
    if (!Number.isFinite(expiry)) return
    const timer = window.setTimeout(() => invalidate(value => value + 1), Math.min(2_147_483_647, expiry - now + 1))
    return () => window.clearTimeout(timer)
  })
  const comparisons = rows.map(row => {
    const id = row.definition.id
    const phase = updates[id]?.phase
    const busy = refreshing || !!activity.checking[id] || (!!phase && phase !== 'completed' && phase !== 'failed') ||
      ['running', 'verifying'].includes(activity.install[id]?.status ?? '')
    return compareAgent(row, settings, { busy, last: activity.lastCheck[id], changed: !!activity.changed[id] })
  })
  const { requested, eligible, matches, required } = matchAgents(comparisons, { task, extra, roots, verifiedOnly })
  const columns = [...eligible, ...matches.filter(m => !m.eligible)]
  function fact(name: string, value: (agent: AgentComparison) => ReactNode) {
    return <tr key={name} className="border-t border-ds-border-muted">
      <th scope="row" className="sticky left-0 bg-ds-card px-3 py-2 text-left font-medium">{name}</th>
      {columns.map(({ agent }) => <td key={agent.row.definition.id} className="px-3 py-2">{value(agent)}</td>)}
    </tr>
  }
  return <section aria-label={label('compare')} className="min-w-0 border-b border-ds-border px-5 py-4 text-[12px] text-ds-ink">
    <p className="mb-3 text-ds-muted">{label('summary')}</p>
    <div className="flex flex-wrap items-center gap-3">
      <select aria-label={label('task')} className="max-w-full rounded-md border border-ds-border bg-ds-card px-2 py-1.5"
        value={task ?? ''} onChange={e => setTask((e.target.value || undefined) as AgentTask | undefined)}>
        <option value="">{label('task')}</option>
        {(Object.keys(agentTasks) as AgentTask[]).map(id => <option key={id} value={id}>{label(id)}</option>)}
      </select>
      <label className="flex items-center gap-1.5"><input type="checkbox" checked={verifiedOnly} onChange={e => setVerifiedOnly(e.target.checked)} />{label('strict')}</label>
      <span className="text-ds-muted">{roots ? `${label('scope')}: ${roots}` : label('noWorkspace')}</span>
    </div>
    <details className="my-3"><summary className="cursor-pointer text-accent">{label('more')}</summary>
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-2">{comparisonKeys.map(key => <label key={key} className="flex items-center gap-1">
        <input type="checkbox" checked={extra.includes(key)} onChange={e => setExtra(e.target.checked ? [...extra, key] : extra.filter(k => k !== key))} />{label(key)}
      </label>)}</div>
    </details>
    {requested && <div role="status" className="mb-3 rounded-lg bg-ds-subtle p-3">
      <strong>{!roots ? label('noWorkspace') : eligible.length ? `${label('recommendation')}: ${eligible.map(m => m.agent.row.definition.displayName).join(' · ')}` : label('none')}</strong>
      <div>{required.map(label).join(' · ')}</div><p className="mt-1 text-ds-muted">{label('basis')}</p>
    </div>}
    <div className="max-h-[45vh] overflow-auto rounded-lg border border-ds-border-muted" tabIndex={0}>
      <table className="w-full border-collapse text-left"><thead className="sticky top-0 z-10 bg-ds-subtle"><tr>
        <th scope="col" className="sticky left-0 min-w-36 bg-ds-subtle px-3 py-2">{label('compare')}</th>
        {columns.map(({ agent, eligible: ok }) => <th scope="col" className="min-w-44 max-w-64 break-words px-3 py-2 align-top" key={agent.row.definition.id}>
          {agent.row.definition.displayName}{ok && <span className="ml-2 text-accent">{label('recommendation')}</span>}
          <button type="button" className="block text-left font-normal text-accent hover:underline" onClick={() => inspect(agent.row.definition.id, 'connection')}>{label('inspect')}</button>
        </th>)}
      </tr></thead><tbody>
        {fact(label('state'), a => <strong className={a.state === 'ready' ? 'text-accent' : ''}>{label(a.state)}</strong>)}
        {requested && fact(label('mismatch'), a => columns.find(m => m.agent === a)?.unmet.map(label).join(' · ') || '—')}
        {fact(label('auth'), a => `${a.mode} · ${label(a.auth)}`)}
        {fact(label('protocol'), a => `${a.row.definition.transport}${a.protocolVersion != null ? ` v${a.protocolVersion}` : ''} · ${label(a.protocol)}`)}
        {fact(label('version'), a => <button type="button" className="break-all text-accent hover:underline" onClick={() => inspect(a.row.definition.id, 'version')}>
          {a.version === 'changed' && `${a.testedVersion} → `}{a.detected || label('unknown')}
        </button>)}
        {fact(label('compatibility'), a => label(a.version))}
        {fact(label('checked'), a => a.checkedAt && Number.isFinite(Date.parse(a.checkedAt)) ? new Date(a.checkedAt).toLocaleString() : '—')}
        {[...required, ...comparisonKeys.filter(key => !required.includes(key))].map(key => fact(label(key), a => {
          const support = a.support(key)
          return <span className={support === 'verified' ? 'font-medium text-accent' : support === 'declared' ? '' : 'text-ds-muted'}>{label(support)}</span>
        }))}
      </tbody></table>
    </div>
  </section>
}
