import { createContext, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import type { CoreUltraRunJson } from '../../agent/kun-contract-runtime'
import type { ChatBlock } from '../../agent/types'
import { ultraTurnProgress } from './ultra-progress'

/** A historical turn owns its layout, independent of the current composer. */
export const UltraTurn = createContext(false)

const phaseKeys = {
  direct: 'ultraPhaseDirect', investigate: 'ultraPhaseInvestigate', verify: 'ultraPhaseVerify',
  review: 'ultraPhaseReview', synthesize: 'ultraPhaseSynthesize', worker: 'ultraPhaseWorker', graph: 'ultraPhaseGraph'
} as const satisfies Record<CoreUltraRunJson['phase'], string>

// The remaining reasons repeat the phase. Never show arbitrary runtime strings as copy.
const limits = new Map([
  ['restricted', 'ultraRestricted'], ['opt_out', 'ultraOptOut'], ['sensitive', 'ultraSensitive'],
  ['unavailable', 'ultraUnavailable'], ['manager', 'ultraManager'], ['budget', 'ultraBudget']
])

const eventKeys = {
  turn_started: 'ultraEventStarted', context_ready: 'ultraEventContext', plan_submitted: 'ultraEventPlan',
  user_steered: 'ultraEventSteered', scope_expanded: 'ultraEventExpanded', investigation_completed: 'ultraEventReport',
  verification_failed: 'ultraEventCheckFailed', worker_completed: 'ultraEventWorker', before_completion: 'ultraEventFinish'
} as const satisfies Record<NonNullable<CoreUltraRunJson['events']>[number], string>

export function UltraRunStatus({ ultra, blocks, workers, showDetails = false }: {
  ultra: CoreUltraRunJson; blocks: readonly ChatBlock[]; showDetails?: boolean; workers?: ReadonlyMap<string, string>
}) {
  const { t } = useTranslation('common')
  const { running, queued, done, failed, stopped, peak } = useMemo(() => ultraTurnProgress(blocks), [blocks])
  // The graph tray and task tree already own live progress. Keep the strategy
  // ledger available in expanded details, including on restored turns.
  if (ultra.phase === 'graph' && !showDetails) return null
  const ids = new Set<string>()
  let parent = 0
  for (const block of blocks) {
    if (block.kind !== 'tool' || block.meta?.bridgedHarnessId) continue
    if (typeof block.meta?.dispatchIntentId === 'string') ids.add(block.meta.dispatchIntentId)
    if (typeof block.meta?.ultraParentOwned === 'number') parent = Math.max(parent, block.meta.ultraParentOwned)
  }
  const live = [...ids].map(id => workers?.get(id)).filter(Boolean).join(' · ')
  const limit = live && ultra.reason === 'manager' ? undefined : limits.get(ultra.reason)
  const counts = [
    ultra.planned > 0 && t('ultraPlanned', { count: ultra.planned }),
    showDetails && ultra.batches !== undefined && ultra.batches > 1 && t('ultraBatches', { count: ultra.batches }),
    running > 0 && t(running > 1 ? 'ultraConcurrent' : 'subagentSwarmRunning', { count: running }),
    queued > 0 && t('subagentSwarmQueued', { count: queued }),
    done > 0 && t('subagentSwarmDone', { count: done }),
    failed > 0 && t('ultraChildFailed', { count: failed }),
    stopped > 0 && t('ultraAborted', { count: stopped }),
    peak > Math.max(1, running) && t('ultraPeak', { count: peak })
  ].filter(Boolean)
  return (
    <div role="status" aria-atomic="true" data-ultra-phase={ultra.phase}
      className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1 text-xs leading-5 text-ds-muted [overflow-wrap:anywhere]">
      <span className="rounded-md bg-accent/10 px-1.5 font-semibold text-ds-ink">Kun Ultra</span>
      <span className="font-medium text-ds-ink">{live || t(ultra.phase === 'direct' && !limit && ultra.assessment?.strategy === 'explore'
        ? 'ultraPhaseExplore' : phaseKeys[ultra.phase])}</span>
      {parent > 0 && <span className="text-ds-status-warning">{t('ultraParentOwned', { count: parent })}</span>}
      {!live && ultra.reason === 'focused' && <span>{t('ultraFocused')}</span>}
      {limit && <span className="text-ds-status-warning">{t('ultraLimited')} · {t(limit)}</span>}
      {ultra.reason === 'failed' && <span className="text-ds-danger">{t('ultraFailed')}</span>}
      {counts.length > 0 && <span className="min-w-0 tabular-nums">{counts.join(' · ')}</span>}
      {showDetails && ultra.events && ultra.events.length > 1 && (
        <span className="basis-full" data-ultra-events>{ultra.events.map(event => t(eventKeys[event])).join(' → ')}</span>
      )}
    </div>
  )
}
