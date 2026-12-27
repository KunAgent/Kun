import { ArrowRight, LockKeyhole, X } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { SourceHistoryPreview } from './SourceHistoryPreview'
import type { HistoryCutoff, HistoryPreview } from './history-reference-api'
import { HistoryCutoffSelect } from './HistoryCutoffSelect'
import { TerminalResumeActions } from './AgentHistoryDialog'
import { resumeCommand } from './resume-command'
import type { RecentProjectSession } from './use-recent-project-history'

type Props = {
  row: RecentProjectSession
  preview: HistoryPreview | null
  creating: boolean
  canCreate: boolean
  loading: boolean
  error: string
  cutoff?: HistoryCutoff
  onCutoff: (entry?: HistoryCutoff) => void
  onRange: (start: number) => void
  onMore: () => void
  onLater?: () => void
  onClose: () => void
  onRetry: () => void
  onContinue: () => void
}

/** A normal workbench pane, not a modal. The sidebar stays operable while reading. */
export function ProjectHistoryPreview({ row, preview, creating, canCreate, loading, error, cutoff,
  onCutoff, onRange, onMore, onLater, onClose, onRetry, onContinue }: Props) {
  const { t } = useTranslation('common')
  const host = useRef<HTMLElement>(null)
  const session = preview?.session ?? row.session
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    const pane = host.current
    pane?.focus({ preventScroll: true })
    return () => {
      if (previous?.isConnected && document.activeElement === document.body) previous.focus({ preventScroll: true })
    }
  }, [])
  return <section ref={host} data-project-history-preview tabIndex={-1} aria-label={t('codexHistoryPreview')}
    className="ds-no-drag flex min-h-0 min-w-0 flex-1 flex-col text-ds-ink outline-none"
    onKeyDown={event => {
      if (event.key === 'Escape' && !event.defaultPrevented && !creating) { event.stopPropagation(); onClose() }
    }}>
    <header className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-ds-border-muted px-4 py-2 text-xs text-ds-muted">
      <span className="inline-flex items-center gap-1.5"><LockKeyhole size={13} aria-hidden />{row.label} · {t('codexHistoryReadOnly')}</span>
      <span className="min-w-0 flex-1 truncate" title={session.workspace}>{session.workspace}</span>
      <button type="button" onClick={onClose} disabled={creating} aria-label={t('close')} title={t('close')}
        className="rounded-lg p-2 hover:bg-ds-card hover:text-ds-ink"><X size={16} /></button>
    </header>
    {preview ? <SourceHistoryPreview page={preview.page} workspace={session.workspace} loading={loading || creating}
      onMore={onMore} onLater={onLater} inline /> : <div className="flex min-h-0 flex-1 items-center justify-center px-4 text-sm text-ds-muted" role="status">
      {loading ? t('agentHistoryLoading') : null}
    </div>}
    <footer className="mx-auto max-h-[45%] w-full max-w-3xl shrink-0 overflow-auto px-4 pb-4 pt-2">
      {error ? <div role="alert" className="mb-2 flex items-center gap-2 break-words text-sm text-red-500">
        <span className="min-w-0 flex-1">{error}</span>
        <button type="button" className="shrink-0 underline" onClick={onRetry} disabled={loading || creating}>{t('agentHistoryRefresh')}</button>
      </div> : null}
      {preview?.warnings.length ? <details className="mb-2 text-xs text-ds-muted">
        <summary className="cursor-pointer">{t('codexHistoryStatus_partial')}</summary>
        {preview.warnings.map(warning => <p key={warning} className="mt-1 break-words">{warning}</p>)}
      </details> : null}
      <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-ds-border-muted bg-ds-elevated p-3">
        {preview && !preview.cutoffs.length ? <p className="min-w-0 flex-1 basis-48 text-sm text-ds-muted">{t('projectHistoryUnfinished')}</p> :
          <HistoryCutoffSelect label={t('projectHistoryFrom')} preview={preview} selected={cutoff}
            disabled={creating || loading} onSelect={onCutoff} onRange={onRange} />}
        <button type="button" onClick={onContinue} disabled={!canCreate || Boolean(error)}
          className="ml-auto inline-flex items-center justify-center gap-2 self-end rounded-lg bg-control px-4 py-2 text-sm font-medium text-control-foreground disabled:opacity-50">
          {creating ? t('loading') : t('projectHistoryContinue')}<ArrowRight size={15} aria-hidden />
        </button>
        <p className="basis-full text-xs leading-5 text-ds-muted">{t('projectHistoryHint')}</p>
        {preview && !cutoff && !creating && resumeCommand(row.provider, session.sessionId, false) ?
          <details className="min-w-0 basis-full text-xs text-ds-muted">
            <summary className="cursor-pointer">{t('projectHistoryTerminal')}</summary>
            <div className="mt-2"><TerminalResumeActions harnessId={row.provider} sessionId={session.sessionId}
              workspace={session.workspace} onClose={onClose} /></div>
          </details> : null}
      </div>
    </footer>
  </section>
}
