import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { FileText, Terminal } from 'lucide-react'
import { getProvider } from '../../agent/registry'
import type { ThreadDetail } from '../../agent/provider-types'
import { graphRuntimeClient } from '../../graph/graph-runtime-client'
import type { GraphEventEnvelope, GraphRun } from '../../graph/graph-types'
import type { TrayTranslate } from '../chat/composer-tray/tray-elapsed'
import type { SwarmNode, SwarmTone } from './swarm-tree'

type Entry = {
  id: string
  at?: string
  label: string
  note?: string
  tool?: boolean
  outputId?: string
  tone?: SwarmTone
}

/** Never render raw events, tool arguments, private reasoning or full tool responses. */
export function toolEntries(detail: ThreadDetail, parentId: string): Entry[] {
  if (detail.parentThreadId && detail.parentThreadId !== parentId) return []
  return detail.blocks.filter(block => block.kind === 'tool').slice(-40).map(block => {
    const name = typeof block.meta?.toolName === 'string' ? block.meta.toolName : ''
    return {
      id: `tool:${block.id}`, at: block.createdAt, tool: true,
      label: name || block.summary || 'Tool', note: name && block.summary !== name ? block.summary : undefined,
      tone: block.status === 'error' ? 'failure' : block.status === 'success' ? 'success' : 'active'
    }
  })
}

export function progressEntries(events: GraphEventEnvelope[], thread: string, run: string, node: string, attempt?: string): Entry[] {
  return events.flatMap(({ threadId, runId, timestamp, event, eventId }) => {
    if (threadId !== thread || runId !== run || event.type !== 'progress_reported') return []
    const value = event.payload.progress
    if (!value || typeof value !== 'object' || !('nodeId' in value) || value.nodeId !== node ||
      !('attemptId' in value) || value.attemptId !== attempt || !('summary' in value) || typeof value.summary !== 'string') return []
    return [{ id: eventId, at: timestamp, label: value.summary }]
  })
}

// Mounted only for the selected node in the visible activity tab. Remount on
// attempt changes so a late response can never cross a retry or thread switch.
function useHistory(run: GraphRun, item: SwarmNode) {
  const [tools, setTools] = useState<Entry[]>([])
  const [updates, setUpdates] = useState<Entry[]>([])
  const [failed, setFailed] = useState(false)
  const { threadId, id: runId } = run
  const { id: nodeId, settled, attempt } = item
  const attemptId = attempt?.id
  const childId = attempt?.childThreadId
  const [initialSeq] = useState(() => Math.max(0, run.lastEventSeq - 200))
  useEffect(() => {
    if (!attemptId) return
    let disposed = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let since = initialSeq
    async function refresh() {
      const [log, child] = await Promise.allSettled([
        graphRuntimeClient.listEvents(runId, since),
        childId ? Promise.resolve().then(() => getProvider().getThreadDetail(childId)) : null
      ])
      if (disposed) return
      if (log.status === 'fulfilled') {
        const entries = progressEntries(log.value, threadId, runId, nodeId, attemptId)
        if (entries.length) setUpdates(prev => [...new Map([...prev, ...entries].map(row => [row.id, row])).values()].slice(-40))
        for (const event of log.value) {
          if (event.threadId === threadId && event.runId === runId) since = Math.max(since, event.graphSeq)
        }
      }
      if (child.status === 'fulfilled' && child.value) setTools(toolEntries(child.value, threadId))
      setFailed(child.status === 'rejected' || log.status === 'rejected')
      if (!settled) timer = setTimeout(refresh, 4_000)
    }
    void refresh()
    return () => { disposed = true; clearTimeout(timer) }
  }, [threadId, runId, nodeId, attemptId, childId, settled, initialSeq])
  return { tools, updates, failed }
}

function timeline(run: GraphRun, item: SwarmNode, t: TrayTranslate, history: ReturnType<typeof useHistory>) {
  const { attempt, progress } = item
  const rows: Entry[] = [...history.tools, ...history.updates]
  if (attempt) {
    rows.push({ id: 'start', label: t('swarmTree.started'), at: attempt.startedAt ?? attempt.queuedAt,
      note: t('graphBreadcrumbAttempt', { number: attempt.attemptNumber }) })
    if (attempt.result) rows.push({ id: 'submit', label: t('swarmTree.submitted'), note: attempt.result.summary,
      at: attempt.finishedAt, outputId: item.outputs.find(output => output.id === 'result')?.id })
    for (const review of run.reviews) {
      if (review.nodeId !== item.id || review.attemptId !== attempt.id) continue
      rows.push({ id: review.reviewId, at: review.createdAt, label: t('graphReviews'), note: review.summary,
        tone: review.outcome === 'pass' ? 'success' : review.outcome === 'fail' ? 'failure' : 'warning' })
    }
  }
  for (const output of item.outputs) {
    if (output.ref) rows.push({ id: output.id, at: output.ref.createdAt, label: output.label, outputId: output.id })
  }
  if (progress && !history.updates.some(row => row.label === progress.summary)) {
    rows.push({ id: 'progress', at: progress.createdAt, label: progress.summary })
  }
  return rows.sort((a, b) => (Date.parse(b.at ?? '') || 0) - (Date.parse(a.at ?? '') || 0))
}

export function SwarmActivity({ run, item, openOutput, selectNode }: {
  run: GraphRun; item: SwarmNode; openOutput: (id: string) => void; selectNode: (id: string) => void
}) {
  const { t } = useTranslation('common')
  const history = useHistory(run, item)
  const rows = timeline(run, item, t, history)
  const calls = Math.max(item.live.child?.toolInvocations ?? 0, history.tools.length)
  return <>
    <div className="swarm-current" data-tone={item.tone}>
      <div className="swarm-line"><strong>{item.progress?.phase || item.label}</strong>
        {item.percent !== undefined && <b>{item.percent}%</b>}</div>
      {item.percent !== undefined && <progress value={item.percent} max={100} aria-label={item.title} />}
      <p>{item.detail}</p>
    </div>
    {item.dependencies.length > 0 && <section>
      <h4>{t('swarmTree.dependencies')}</h4>
      {item.dependencies.map(dep => <button type="button" className="swarm-list-item" key={dep.node.id}
        onClick={() => selectNode(dep.node.id)}><span className="truncate">{dep.node.title}</span>
        <small>{t(`graphStatus_${dep.status}`)}</small></button>)}
    </section>}
    <section>
      <div className="swarm-line"><h4>{t(item.settled ? 'swarmTree.activity' : 'swarmTree.recent')}</h4>
        {calls > 0 && <small>{t('swarmTree.toolCalls', { n: calls })}</small>}</div>
      {history.failed && <small role="status">{t('swarmTree.unavailable')}</small>}
      {!rows.length && !history.failed && <small>{t('swarmTree.noActivity')}</small>}
      <ol className="swarm-timeline">
        {rows.map(row => <li key={row.id} data-tone={row.tone}>
          <div className="swarm-line">
            {row.tool && <Terminal size={14} aria-hidden />}
            {row.outputId ? <button className="swarm-inline-link" type="button" onClick={() => openOutput(row.outputId!)}>
              <FileText size={14} aria-hidden /> {row.label}</button> : <strong>{row.label}</strong>}
            {row.at && Number.isFinite(Date.parse(row.at)) && <time dateTime={row.at} title={new Date(row.at).toLocaleString()}>
              {new Date(row.at).toLocaleTimeString([], { hour12: false })}</time>}
          </div>
          {row.note && <p>{row.note}</p>}
        </li>)}
      </ol>
    </section>
  </>
}
