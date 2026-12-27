import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { CalendarDays, ChevronDown, Folder, History, RotateCw, ShieldCheck, Sparkles, TriangleAlert } from 'lucide-react'
import { useAgentResource } from './agent-client'
import { codeMemoryClient, type ImportReceipt, type MemoryImports, type MemoryMaintenance } from './agent-memory-client'
import { roomRequestId } from './rooms-client'
import './agent-code-learning.css'

function LearningArt({ folder = false }: { folder?: boolean }) {
  return <svg className="learning-art" aria-hidden="true" viewBox="0 0 116 82" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" strokeLinecap="round">
    <ellipse cx="58" cy="72" rx="41" ry="5" fill="currentColor" stroke="none" opacity=".12" />
    {folder ? <path d="M22 29q-1-5 5-5h19l7 7h33q6 0 5 6l-4 28H26z" fill="currentColor" opacity=".4" /> :
      <g transform="rotate(-13 42 38)"><rect x="13" y="18" width="55" height="44" rx="8" fill="var(--ds-accent-soft)"/><path d="M21 28h20m-20 8h12"/></g>}
    <g transform={folder ? 'rotate(9 63 33)' : 'translate(4 10) rotate(7 63 33)'}>
      <path d="M43 10h39q7 0 7 7v31q0 7-7 7H59L47 64v-9h-4q-7 0-7-7V17q0-7 7-7z" fill="var(--ds-surface-card)" />
      <path d="M54 24l-6 6 6 6m17-12 6 6-6 6m-6-15-5 18" strokeWidth="2.6" />
    </g>
    {folder && <><path d="M28 40h61q5 0 4 5l-4 20q-1 4-6 4H33q-5 0-6-5l-4-19q-1-5 5-5z" fill="var(--ds-accent-soft)"/><path d="M51 48h14" strokeWidth="3" /></>}
    <path d="M23 6q1 8 9 9-8 1-9 9-1-8-9-9 8-1 9-9" fill="currentColor" stroke="none" />
    <path d="M103 22v7m-3.5-3.5h7M13 48v5m-2.5-2.5h5" />
  </svg>
}

export function AgentCodeLearning({ agentId, conversationId, active, onUpdated, onReview }: {
  agentId: string; conversationId: string; active: boolean; onUpdated: () => void; onReview: () => void
}) {
  const { t, i18n } = useTranslation('common')
  const [days, setDays] = useState(7)
  const [project, setProject] = useState('')
  const [selection, setSelection] = useState<string[]>([])
  const [receipt, setReceipt] = useState<ImportReceipt>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [version, setVersion] = useState(0)
  const inFlight = useRef(false)
  const pending = useRef<{ key: string; id: string } | null>(null)
  const client = codeMemoryClient(agentId, conversationId)
  const catalog = useAgentResource<MemoryImports>(client.importsPath(days), active, String(version))
  const maintenance = useAgentResource<MemoryMaintenance>(client.maintenancePath, active, String(version))
  const data = catalog.error ? null : catalog.data
  const policies = maintenance.error ? null : maintenance.data?.policies
  const projects = new Map(data?.projects.map(({ id, name }) => [id, name || id]))
  // Keep authorized projects reachable even when the time window has no sessions.
  for (const { projectId } of policies ?? []) if (!projects.has(projectId)) projects.set(projectId, projectId)
  const projectId = projects.has(project) ? project : ''
  const policy = policies?.find((item) => item.projectId === projectId)
  const threads = data?.threads.filter((thread) => thread.projectId === projectId) ?? []
  const threadIds = threads.filter(({ id }) => selection.includes(id)).map(({ id }) => id).sort()
  const status = (value: string) => t('memoryCodeStatus_' + value, { defaultValue: value })
  const timestamp = new Intl.DateTimeFormat(i18n.language, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
  const issue = error || catalog.error || maintenance.error
  const canChoose = Boolean(data || projects.size)

  async function submit(identity: unknown[], send: (id: string) => Promise<unknown>) {
    if (!active || inFlight.current) return
    const key = JSON.stringify(identity)
    if (pending.current?.key !== key) pending.current = { key, id: roomRequestId() }
    inFlight.current = true
    setBusy(true); setError(''); setReceipt(undefined)
    try {
      await send(pending.current.id)
      pending.current = null
      setVersion((n) => n + 1)
      onUpdated()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
      catalog.refresh(); maintenance.refresh()
    } finally {
      inFlight.current = false; setBusy(false)
    }
  }

  function clearSelection() {
    setSelection([]); setReceipt(undefined); setError('')
  }

  return <section className="memory-learning" aria-label={t('memoryTab_code')}>
    <div className="learning-head">
      <div><h2 className="memory-panel-title">{t('memoryCodeHeading')}</h2><small>{t('memoryCodeIntro')}</small></div>
      {projectId && data && <LearningArt />}
    </div>
    {issue ? <div role="alert" className="learning-issue">
      <TriangleAlert size={18} aria-hidden="true" />
      <div>
        <strong>{t(error ? 'memoryCodeSubmitError' : catalog.error ? 'memoryCodeCatalogError' : 'memoryCodePolicyError')}</strong>
        {error ? <p>{t('memoryCodeSubmitHint')}</p> : issue.includes('runtime request path is not allowed') ? <p>{t('memoryCodeDenied')}</p> : null}
        <button type="button" disabled={busy} onClick={() => { setError(''); setVersion((n) => n + 1) }}>
          <RotateCw size={14} aria-hidden="true" />{t('memoryCodeRetry')}
        </button>
        <details><summary>{t('memoryPanelDetails')}</summary><code>{issue}</code></details>
      </div>
    </div> : null}
    {!maintenance.error && maintenance.data?.stopOnly?.map(({ projectId: id }) => <button key={id} type="button" disabled={busy}
      onClick={() => void submit(['stop', id], (request) => client.setMaintenance(request, id, false))}>
      {t('memoryStopRemovedProject')} · {id.slice(-8)}
    </button>)}
    {canChoose ? <div className="learning-filters">
      <label><Folder size={16} aria-hidden="true" />
        <select aria-label={t('memoryProject')} disabled={busy || !projects.size} value={projectId} onChange={(event) => {
          setProject(event.target.value); clearSelection()
        }}>
          <option value="">{t('memoryCodeChooseProject')}</option>
          {[...projects].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select><ChevronDown size={14} aria-hidden="true" />
      </label>
      <label><CalendarDays size={16} aria-hidden="true" />
        <select aria-label={t('memoryCodeRange')} disabled={busy} value={days} onChange={(event) => {
          setDays(Number(event.target.value)); clearSelection()
        }}>
          {[1, 7, 30].map((n) => <option key={n} value={n}>{t('memoryCodeDays', { count: n })}</option>)}
        </select><ChevronDown size={14} aria-hidden="true" />
      </label>
    </div> : null}
    {(!data && !catalog.error) || busy ? <small role="status">{t('roomsLoading')}</small> : null}
    {data && !projectId ? <div className="learning-empty">
      <LearningArt folder />
      <strong>{t(projects.size ? 'memoryCodeStart' : 'memoryCodeEmpty')}</strong>
      {projects.size ? <small>{t('memoryCodeStartHint')}</small> : null}
    </div> : null}
    {data && projectId ? <fieldset disabled={busy}>
      <legend><span>{t('memoryCodeThreads')} <small>{threads.length}</small></span><small>{t('memoryCodeSelected', { count: threadIds.length })}</small></legend>
      <div className="learning-threads">
        {threads.map((thread) => <label key={thread.id}>
          <input type="checkbox" checked={selection.includes(thread.id)} disabled={threadIds.length >= 100 && !selection.includes(thread.id)} onChange={(event) => {
            const checked = event.target.checked
            setSelection((ids) => checked ? [...ids, thread.id] : ids.filter((id) => id !== thread.id))
          }} />
          <span>{thread.title || thread.id}</span>
          <time dateTime={thread.updatedAt}>{timestamp.format(new Date(thread.updatedAt))}</time>
        </label>)}
        {!threads.length ? <small>{t('memoryCodeEmpty')}</small> : null}
      </div>
    </fieldset> : null}
    {projectId && policies ? <div className="learning-policy">
      <label>{t('memoryCodeBackground')}
        <input type="checkbox" className="memory-switch" role="switch" checked={Boolean(policy?.enabled)} disabled={busy || (!data && !policy?.enabled)}
          onChange={(event) => {
            const enabled = event.target.checked
            void submit(['maintenance', projectId, enabled], (id) => client.setMaintenance(id, projectId, enabled))
          }} />
      </label>
      {policy?.enabled && data ? <label>{t('memoryAutoSupport')}
        <input type="checkbox" checked={policy.mode === 'reinforce'} disabled={busy} onChange={event => {
          const mode = event.target.checked ? 'reinforce' : 'review'
          void submit(['mode', projectId, mode], id => client.setMaintenance(id, projectId, true, mode))
        }} />
      </label> : null}
      <small>{t('memoryCodeScan')}</small>
      <details><summary>{t('memoryCodeMore')}</summary>{t('memoryCodeBackgroundHint')}</details>
      {policy ? <small role="status">{status(policy.status || (policy.enabled ? 'enabled' : 'disabled'))}
        {policy.lastRunAt ? ' · ' + t('memoryCodeLastRun', { time: timestamp.format(new Date(policy.lastRunAt)) }) : null}
      </small> : null}
    </div> : null}
    {data?.imports.length ? <details className="learning-history">
      <summary><History size={15} aria-hidden="true" />{t('memoryCodeImports')}<small>{data.imports.length}</small><ChevronDown size={14} aria-hidden="true" /></summary>
      <small>{t('memoryCodeRevokeHint')}</small>
      {data.imports.map((item) => <article key={item.id + ':' + item.revision}>
        <strong>{projects.get(item.projectId) || item.projectId}</strong>
        <small>{item.id}</small>
        <p>{status(item.status)} · {t('memoryCodeCount', { count: item.count })}</p>
        {item.status !== 'revoked' ? <details>
          <summary>{t('memoryCodeRevoke')}</summary>
          <button type="button" disabled={busy}
            onClick={() => void submit(['revoke', item.id, item.revision], (id) => client.revoke(id, item.id, item.revision))}>
            {t('memoryCodeRevokeConfirm')}
          </button>
        </details> : null}
      </article>)}
    </details> : null}
    {receipt || issue ? <div className="learning-result">
      {receipt ? <span role="status">{status(receipt.status)} · {t('memoryCodeCount', { count: receipt.count })}</span> : null}
      <button type="button" disabled={busy} onClick={onReview}>{t('memoryTab_pending')} →</button>
    </div> : null}
    {data ? <div className={projectId && threads.length ? 'learning-submit' : 'learning-hint'}>
      <small><ShieldCheck size={16} aria-hidden="true" />{t('memoryCodePrivacy')}</small>
      {projectId && threads.length ? <button type="button" disabled={busy || !threadIds.length} onClick={() => {
        if (!threadIds.length) return
        void submit(['import', projectId, threadIds], async (id) => {
          setReceipt(await client.importThreads(id, projectId, threadIds))
          setSelection([])
        })
      }}><Sparkles size={15} aria-hidden="true" />{t('memoryCodeImport', { count: threadIds.length })}</button> : null}
    </div> : null}
  </section>
}
