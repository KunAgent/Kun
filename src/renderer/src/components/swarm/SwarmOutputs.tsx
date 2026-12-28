import { useEffect, useState } from 'react'
import { FileText, RefreshCw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { graphRuntimeClient } from '../../graph/graph-runtime-client'
import type { GraphArtifactPage, GraphArtifactReference, GraphRun } from '../../graph/graph-types'
import { PassiveAssistantMarkdown } from '../chat/PassiveAssistantMarkdown'
import type { SwarmNode } from './swarm-tree'

// Keep the read cursor local: the live Graph dashboard reconciles its snapshot
// every five seconds and clears its own inspector's current artifact page.
function ArtifactPreview({ runId, artifact }: { runId: string; artifact: GraphArtifactReference }) {
  const { t } = useTranslation('common')
  const [page, setPage] = useState<GraphArtifactPage>()
  const [failed, setFailed] = useState(false)
  const [cursor, setCursor] = useState<{ offset?: number; startLine?: number }>({})
  useEffect(() => {
    let active = true
    setFailed(false)
    setPage(undefined)
    void graphRuntimeClient.readArtifact(runId, artifact.artifactId, cursor).then(next => {
      if (!active) return
      if (next.reference.artifactId !== artifact.artifactId) setFailed(true)
      else setPage(next)
    }, () => { if (active) setFailed(true) })
    return () => { active = false }
  }, [artifact.artifactId, cursor, runId])
  if (failed) return <div role="status">{t('swarmTree.unavailable')} <button className="swarm-inline-link"
    type="button" onClick={() => setCursor({ ...cursor })}><RefreshCw size={14} />{t('swarmTree.reload')}</button></div>
  if (!page) return <p role="status">{t('graphArtifactLoading')}</p>
  const next = page.nextStartLine !== undefined ? { startLine: page.nextStartLine }
    : page.nextOffset !== undefined ? { offset: page.nextOffset } : undefined
  return <>
    {artifact.mimeType.startsWith('text/markdown') ? <PassiveAssistantMarkdown text={page.content} />
      : <pre className="swarm-code">{page.content}</pre>}
    {page.truncated && next && <button type="button" className="swarm-inline-link" onClick={() => setCursor(next)}>
      {t('graphArtifactNextPage')}</button>}
  </>
}

function ReportList({ title, rows }: { title: string; rows?: string[] }) {
  return rows?.length ? <section><h4>{title}</h4><ul className="swarm-report-list">
    {rows.map((text, i) => <li key={i}>{text}</li>)}
  </ul></section> : null
}

export function SwarmOutputs({ run, item, selected, onSelect }: {
  run: GraphRun; item: SwarmNode; selected?: string; onSelect: (id: string) => void
}) {
  const { t } = useTranslation('common')
  const result = item.attempt?.result
  const output = item.outputs.find(entry => entry.id === selected) ?? item.outputs[0]
  const checks = result?.verifiedChecks ?? result?.checks ?? result?.reportedChecks
  return <>
    {item.outputs.map(entry => <button type="button" key={entry.id} className="swarm-list-item" title={entry.label}
      aria-pressed={entry.id === output?.id} onClick={() => onSelect(entry.id)}>
      <FileText size={16} aria-hidden /><span className="truncate">{entry.label}</span>
      {entry.ref && <small>{entry.ref.byteLength < 1024 ? `${entry.ref.byteLength} B` : `${(entry.ref.byteLength / 1024).toFixed(1)} KB`}</small>}
    </button>)}
    {output ? <section>
      <h4>{t('swarmTree.preview')}</h4>
      {output.ref ? <ArtifactPreview key={`${output.id}:${output.ref.contentHash ?? ''}`} artifact={output.ref} runId={run.id} />
        : <PassiveAssistantMarkdown text={output.text ?? ''} />}
    </section> : <p>{t('swarmTree.noOutputs')}</p>}
    <ReportList title={t('graphChangedFiles')} rows={result?.changedFiles} />
    <ReportList title={t('graphChecks')} rows={checks?.map(check => `${check.name} · ${check.status} · ${check.summary}`)} />
    <ReportList title={t('graphEvidenceLabel')} rows={result?.evidence} />
    <ReportList title={t('graphRisksLabel')} rows={result?.risks} />
  </>
}

export function SwarmFinalReport({ summary }: { summary: NonNullable<GraphRun['summary']> }) {
  const { t } = useTranslation('common')
  return <>
    <PassiveAssistantMarkdown text={summary.finalAnswer} />
    <ReportList title={t('graphChangedFiles')} rows={summary.changedFiles} />
    <ReportList title={t('graphRisksLabel')} rows={summary.unresolvedRisks} />
  </>
}
