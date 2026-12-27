import { useEffect, useState, type ReactElement } from 'react'
import { BrushCleaning, Check, LoaderCircle, RotateCw, Zap } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { withResourceTimeout } from '@shared/system-resources'
import { formatBytes } from '../../lib/format-bytes'
import { trimRendererMemoryCaches } from '../../lib/renderer-memory-caches'

type Resource = 'memory' | 'disk'
type Result = 'idle' | 'busy' | 'failed' | 'done' | 'empty' | number

/** Keep the two jobs on the rail, not in the transient popover or a particular drive row. */
export function useResourceAction(resource: Resource, refresh: () => void, hintId: string): ReactElement {
  const { t } = useTranslation('common')
  const [result, setResult] = useState<Result>('idle')
  const memory = resource === 'memory'
  const busy = result === 'busy'
  const failed = result === 'failed'
  const finished = result === 'done' || result === 'empty' || typeof result === 'number'

  useEffect(() => {
    if (!finished && !failed) return
    const timer = window.setTimeout(() => setResult('idle'), failed ? 6_000 : 3_000)
    return () => window.clearTimeout(timer)
  }, [finished, failed])

  const run = async (): Promise<void> => {
    if (busy || finished) return
    setResult('busy')
    let outcome: Result
    try {
      if (memory) {
        outcome = trimRendererMemoryCaches() ? 'done' : 'empty'
      } else {
        const bytes = await withResourceTimeout(window.kunGui.storageCleanup.clearBrowserCachesOnly(), 30_000)
        outcome = bytes === 0 ? 'empty' : bytes ?? 'done'
      }
    } catch {
      outcome = 'failed'
    }
    // Capacity is a separate, best-effort reading. Never block the result on its IPC.
    setResult(outcome)
    refresh()
  }

  const action = memory ? t('systemResourcesReleaseMemory') : t('systemResourcesCleanDisk')
  const Icon = finished ? Check : busy ? LoaderCircle : failed ? RotateCw : memory ? Zap : BrushCleaning
  const labels = {
    idle: action,
    busy: memory ? t('systemResourcesReleasing') : t('systemResourcesCleaning'),
    failed: t('systemResourcesRetry'),
    done: memory ? t('systemResourcesReleased') : t('systemResourcesCleaned'),
    empty: t('systemResourcesNoAction')
  }
  const label = typeof result === 'number' ? t('systemResourcesCleanedSize', { size: formatBytes(result) }) : labels[result]
  const tone = finished
    ? `cursor-default border-transparent ${result === 'empty' ? 'text-ds-muted' : 'text-ds-success'}`
    : failed ? 'border-ds-border bg-ds-danger-soft text-ds-danger'
      : `border-accent-tint/20 bg-accent-soft text-accent ${busy ? 'cursor-progress opacity-75' : 'hover:border-accent-tint/50 hover:brightness-95'}`
  // Keep focus through busy, success and reset. run() guards aria-disabled activations.
  return (
    <span className="ml-auto inline-flex min-h-7 max-w-full items-center text-[11px] font-medium" role="status" aria-atomic="true">
      <button type="button" aria-describedby={hintId} aria-disabled={busy || finished} aria-busy={busy}
        aria-label={result === 'idle' ? undefined : `${action} · ${label}`}
        onClick={() => void run()}
        className={`inline-flex min-h-7 min-w-20 items-center justify-center gap-1 rounded-[var(--ds-radius-control)] border px-2 py-1 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent-tint/40 ${tone}`}>
        <Icon aria-hidden="true" size={13} className={`shrink-0 ${busy ? 'motion-safe:animate-spin' : ''}`} />
        {label}
      </button>
    </span>
  )
}
