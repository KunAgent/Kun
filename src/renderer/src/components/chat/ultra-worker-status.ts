import { createContext } from 'react'
import type { AgentDispatchIntentView } from '@shared/agent-dispatch'
import type { AdeTeamOverview } from '@shared/ade-teams'
import { dispatchAssignments, originalDispatch, workerProgress } from './agent-dispatch-card-model'

// The mounted card owns the network subscription. The turn only receives a bounded summary.
export const PublishUltraWorkers = createContext<((id: string, summary?: string) => void) | null>(null)

export function ultraWorkerSummary(intent: AgentDispatchIntentView, overview: AdeTeamOverview | null,
  rows: Parameters<typeof workerProgress>[2], translate: (key: string, count: number) => string) {
  const assignments = dispatchAssignments(intent, overview?.dispatches)
  const prefix = translate('dispatchIntent.group.title', assignments.length)
  const totals = new Map<string, number>()
  assignments.forEach((_, index) => {
    const record = originalDispatch(intent, index, overview?.dispatches ?? [])
    const { state } = workerProgress(intent, index, rows, overview?.dispatches, overview?.questions)
    let key = `dispatchIntent.group.${state}`
    if (!record && state !== 'unknown') key = `dispatchIntent.status.${intent.state}`
    if (state === 'unknown') key = intent.state === 'running' ? 'ultraAwaitEvidence' : `dispatchIntent.status.${intent.state}`
    if (state === 'done' && record) {
      if (overview?.integratedDispatchIds?.includes(record.dispatchId)) key = 'ultraIntegrated'
      else if (record.verdict?.status === 'passed') key = 'ultraAccepted'
      else if (record.verdict?.status === 'needs_changes') key = 'dispatchIntent.group.incomplete'
      else if (!record.verdict || record.verdict.status === 'pending') key = 'ultraAwaitReview'
    }
    totals.set(key, (totals.get(key) ?? 0) + 1)
  })
  return [prefix, ...Array.from(totals, ([key, count]) => translate(key, count))].join(' · ')
}
