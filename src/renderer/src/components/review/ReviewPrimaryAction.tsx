import { useEffect, useRef, useState, type ReactElement } from 'react'
import { createPortal } from 'react-dom'
import { GitMerge, GitPullRequestArrow, ListChecks, Loader2, Trash2, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type {
  TaskWorkspaceDiscardPreview,
  TaskWorkspaceIntegrateMode,
  TaskWorkspaceIntegratePreview,
  TaskWorkspaceIntegrateResponse,
  TaskWorkspaceRecord
} from '@shared/task-workspace'
import { taskWorkspacePathUnavailable } from '@shared/task-workspace'
import { reviewRevisionValidity } from '@shared/review-revision'
import type { AdeRunWorkerChecksResult } from '@shared/ade-teams'
import { getProvider } from '../../agent/registry'
import {
  discardWorkspace,
  integrateWorkspace,
  latestTaskWorkspaceRecord,
  loadIntegratePreview,
  loadWorkspaceDiff,
  useReviewStore
} from '../../store/review-store'

/** The single highlighted action: merge first, patch second. */
export function reviewPrimaryMode(
  preview: TaskWorkspaceIntegratePreview | undefined
): TaskWorkspaceIntegrateMode | null {
  if (preview?.canMergeBranch) return 'merge-branch'
  if (preview?.canApplyPatch) return 'apply-patch'
  return null
}

/**
 * The review panel's lifecycle action row: exactly one
 * highlighted primary action — merge-branch preferred, apply-patch next —
 * with discard always available as an outline button that only turns
 * destructive inside its confirmation dialog.
 */
function isActionable(record: TaskWorkspaceRecord): boolean {
  return !taskWorkspacePathUnavailable(record) && ['ready', 'captured', 'conflict'].includes(record.state)
}

export function ReviewPrimaryAction({
  binding: initialBinding,
  discardOnly = false,
  onIntegrateResult
}: {
  binding: TaskWorkspaceRecord
  discardOnly?: boolean
  onIntegrateResult?: (mode: TaskWorkspaceIntegrateMode, response: TaskWorkspaceIntegrateResponse) => void
}): ReactElement | null {
  const { t } = useTranslation('common')
  const workspaceId = initialBinding.workspaceId
  const latest = useReviewStore((s) => s.lifecycleRecords[workspaceId])
  const binding = latestTaskWorkspaceRecord(initialBinding, latest)
  const actionable = isActionable(binding)
  const canIntegrate = actionable && !discardOnly
  const canDiscard = actionable && binding.isolation === 'worktree'
  const currentBinding = (): TaskWorkspaceRecord => latestTaskWorkspaceRecord(
    initialBinding, useReviewStore.getState().lifecycleRecords[workspaceId]
  )
  const isCurrentActionable = (): boolean => isActionable(currentBinding())
  const review = useReviewStore((s) => s.workspaces[workspaceId])
  const preview = review?.integratePreview
  const previewLoaded = review?.integratePreviewLoaded === true
  const pending = review?.actionPending
  const previewArtifact = [preview?.sourceRevision, preview?.targetRevision].find((revision) =>
    revision?.target.kind === 'task-workspace' && revision.target.workspaceId === workspaceId)
  const previewStale = reviewRevisionValidity(previewArtifact, review?.revision) === 'stale'
  const previewUnverified = Boolean((preview?.sourceRevision || preview?.targetRevision) && !preview?.previewToken)
  const [discardPreview, setDiscardPreview] = useState<TaskWorkspaceDiscardPreview | null>(null)
  const [discardOpen, setDiscardOpen] = useState(false)
  const [discardError, setDiscardError] = useState(false)
  const [discardChanged, setDiscardChanged] = useState(false)
  const [checkingDiscard, setCheckingDiscard] = useState(false)
  const discardAttempt = useRef(0)
  useEffect(() => {
    setDiscardOpen(false)
    setDiscardPreview(null)
    setCheckingDiscard(false)
    return () => { discardAttempt.current++ }
  }, [workspaceId, canDiscard])
  const [checks, setChecks] = useState<AdeRunWorkerChecksResult | null>(null)
  const [checksPending, setChecksPending] = useState(false)
  const canRunChecks = canIntegrate && Boolean(binding.unitId)
    && typeof getProvider().runTeamWorkerChecks === 'function'

  useEffect(() => {
    if (canIntegrate && !previewLoaded) void loadIntegratePreview(workspaceId)
  }, [workspaceId, previewLoaded, canIntegrate])

  if (!canIntegrate && !canDiscard) return null

  // an open change request makes "view PR" the single primary.
  const openRequest = canIntegrate && binding.changeRequest?.state === 'open' ? binding.changeRequest : null
  const primaryMode = openRequest ? null : reviewPrimaryMode(preview)

  const runIntegrate = (mode: TaskWorkspaceIntegrateMode): void => {
    if (!canIntegrate || !isCurrentActionable()) return
    void integrateWorkspace(workspaceId, mode).then((response) => {
      if (response && !taskWorkspacePathUnavailable(currentBinding())) onIntegrateResult?.(mode, response)
    })
  }

  const closeDiscard = (): void => {
    discardAttempt.current++
    setCheckingDiscard(false)
    setDiscardOpen(false)
  }

  const checkDiscard = async (confirmedVersion?: string): Promise<void> => {
    if (!canDiscard || !isCurrentActionable()) return
    const attempt = ++discardAttempt.current
    setDiscardOpen(true)
    setDiscardPreview(null)
    setDiscardError(false)
    setDiscardChanged(false)
    setCheckingDiscard(true)
    try {
      const provider = getProvider()
      const fresh = await provider.previewTaskWorkspaceDiscard?.(workspaceId)
      if (attempt !== discardAttempt.current || !isCurrentActionable()) return
      if (typeof fresh?.version !== 'string' || !fresh.version.trim() ||
        !Number.isSafeInteger(fresh.uncommittedFiles) || fresh.uncommittedFiles < 0 ||
        !Number.isSafeInteger(fresh.unpushedCommits) || fresh.unpushedCommits < 0) throw new Error('Invalid discard preview')
      if (!confirmedVersion || fresh.version !== confirmedVersion) {
        setDiscardChanged(Boolean(confirmedVersion))
        setDiscardPreview(fresh)
        return
      }
      const record = await discardWorkspace(workspaceId, confirmedVersion)
      if (!record) throw new Error('Discard failed')
      if (attempt === discardAttempt.current) {
        closeDiscard()
      }
    } catch {
      if (attempt === discardAttempt.current) setDiscardError(true)
    } finally {
      if (attempt === discardAttempt.current) setCheckingDiscard(false)
    }
  }

  const actionButton = (
    mode: TaskWorkspaceIntegrateMode,
    label: string,
    icon: ReactElement,
    enabled: boolean,
    blockReason?: string
  ): ReactElement => {
    const primary = mode === primaryMode
    return (
      <button
        key={mode}
        type="button"
        disabled={!enabled || previewStale || previewUnverified || review?.loading || pending === 'integrate'}
        title={previewUnverified ? t('reviewVersionCheckRequired') : blockReason}
        onClick={() => runIntegrate(mode)}
        className={`inline-flex h-7 items-center gap-1.5 rounded-[7px] px-2.5 text-[11.5px] font-medium ${
          primary
            ? 'bg-sky-600 text-white hover:bg-sky-500'
            : 'border border-ds-border-muted text-ds-muted hover:text-ds-ink'
        } disabled:cursor-not-allowed disabled:opacity-50`}
        data-primary={primary || undefined}
      >
        {pending === 'integrate' && primary
          ? <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.8} />
          : icon}
        {label}
      </button>
    )
  }

  const runChecks = (): void => {
    if (!isCurrentActionable()) return
    if (!binding.unitId) return
    setChecksPending(true)
    void getProvider().runTeamWorkerChecks?.(binding.unitId)
      .then((value) => {
        setChecks(value)
        void loadWorkspaceDiff(workspaceId)
      })
      .catch((error: unknown) => setChecks({
        ok: false,
        userReport: error instanceof Error ? error.message : String(error)
      }))
      .finally(() => setChecksPending(false))
  }

  return (
    <div
      className="shrink-0 border-b border-ds-border-muted"
      data-testid="review-primary-action"
    >
      <div className="flex flex-wrap items-center gap-2 px-3 py-1.5">
      {openRequest ? (
        <button
          type="button"
          onClick={() => void window.kunGui?.openExternal?.(openRequest.url)}
          className="inline-flex h-7 items-center gap-1.5 rounded-[7px] bg-sky-600 px-2.5 text-[11.5px] font-medium text-white hover:bg-sky-500"
          data-primary
        >
          <GitPullRequestArrow className="h-3.5 w-3.5" strokeWidth={1.8} />
          {t('reviewCrView')}
        </button>
      ) : null}
      {canIntegrate && actionButton(
        'merge-branch',
        t('reviewMergeBranch'),
        <GitMerge className="h-3.5 w-3.5" strokeWidth={1.8} />,
        preview?.canMergeBranch === true,
        preview?.mergeBlockReason
      )}
      {canIntegrate && actionButton(
        'apply-patch',
        t('reviewApplyPatch'),
        <GitPullRequestArrow className="h-3.5 w-3.5" strokeWidth={1.8} />,
        preview?.canApplyPatch === true,
        preview?.applyBlockReason
      )}
      {canRunChecks ? (
        <button
          type="button"
          onClick={runChecks}
          disabled={checksPending}
          className="inline-flex h-7 items-center gap-1.5 rounded-[7px] border border-ds-border-muted px-2.5 text-[11.5px] font-medium text-ds-muted hover:text-ds-ink disabled:opacity-50"
        >
          {checksPending
            ? <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.8} />
            : <ListChecks className="h-3.5 w-3.5" strokeWidth={1.8} />}
          {t('reviewRunChecks')}
        </button>
      ) : null}
      <div className="min-w-0 flex-1" />
      {canDiscard ? <button
        type="button"
        data-testid="review-discard-open"
        onClick={() => void checkDiscard()}
        disabled={checkingDiscard || pending === 'discard'}
        className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-[7px] border border-ds-border-muted px-2.5 text-[11.5px] font-medium text-ds-muted hover:text-ds-ink disabled:opacity-50"
      >
        {pending === 'discard'
          ? <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.8} />
          : <Trash2 className="h-3.5 w-3.5" strokeWidth={1.8} />}
        {t('reviewDiscard')}
      </button> : null}
      </div>

      {canIntegrate && previewUnverified ? <p role="status" className="px-3 pb-2 text-[11px] text-ds-muted">{t('reviewVersionCheckRequired')}</p> : null}

      {checks ? (
        <div
          className="flex flex-wrap items-center gap-1.5 px-3 pb-1.5 text-[11px] text-ds-muted"
          data-testid="review-checks-result"
        >
          <span className="min-w-0 flex-1">{checks.userReport}</span>
          {checks.checks?.map((check) => {
            const validity = reviewRevisionValidity(check.revision, review?.revision)
            return (
            <span
              key={check.name}
              title={check.detail}
              className={`rounded-full px-1.5 py-0.5 ${
                check.status === 'passed' && validity === 'current'
                  ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                  : check.status === 'failed'
                    ? 'bg-red-500/15 text-red-600 dark:text-red-400'
                    : 'bg-ds-hover text-ds-faint'
              }`}
            >
              {check.name} · {t(`reviewRevision_${validity}`)}
            </span>
            )
          })}
          <button
            type="button"
            onClick={() => setChecks(null)}
            aria-label={t('reviewChecksDismiss')}
            className="inline-flex h-5 w-5 items-center justify-center rounded text-ds-faint hover:text-ds-ink"
          >
            <X className="h-3 w-3" strokeWidth={1.8} />
          </button>
        </div>
      ) : null}

      {canDiscard && discardOpen ? (
        <DiscardConfirmDialog
          preview={discardPreview}
          pending={checkingDiscard || pending === 'discard'}
          error={discardError}
          changed={discardChanged}
          onRetry={() => void checkDiscard()}
          onConfirm={() => { if (!checkingDiscard && discardPreview?.version) void checkDiscard(discardPreview.version) }}
          onClose={closeDiscard}
        />
      ) : null}
    </div>
  )
}

function DiscardConfirmDialog({
  preview,
  pending,
  error,
  changed,
  onRetry,
  onConfirm,
  onClose
}: {
  preview: TaskWorkspaceDiscardPreview | null
  pending: boolean
  error: boolean
  changed: boolean
  onRetry: () => void
  onConfirm: () => void
  onClose: () => void
}): ReactElement | null {
  const { t } = useTranslation('common')
  if (typeof document === 'undefined') return null
  return createPortal(
    <div className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/35" role="dialog" aria-label={t('reviewDiscardTitle')}>
      <div className="w-[340px] rounded-[12px] border border-ds-border bg-white p-4 shadow-xl dark:bg-ds-card">
        <div className="text-[13px] font-semibold text-ds-ink">{t('reviewDiscardTitle')}</div>
        <p className="mt-1.5 text-[12px] text-ds-muted">{t('reviewDiscardHint')}</p>
        {preview ? (
          <ul className="mt-2 space-y-0.5 text-[11.5px] text-ds-muted">
            {preview.uncommittedFiles > 0 ? (
              <li>{t('reviewDiscardUncommitted', { count: preview.uncommittedFiles })}</li>
            ) : null}
            {preview.unpushedCommits > 0 ? (
              <li>{t('reviewDiscardUnpushed', { count: preview.unpushedCommits })}</li>
            ) : null}
          </ul>
        ) : null}
        {error ? <p role="alert" className="mt-2 text-[12px] text-red-600">{t('reviewDiscardPreviewFailed', { defaultValue: 'Could not verify what would be discarded.' })} <button type="button" onClick={onRetry} className="underline">{t('reviewDiscardRetry', { defaultValue: 'Check again' })}</button></p> : null}
        {changed ? <p role="status" className="mt-2 text-[12px] text-ds-muted">{t('reviewDiscardPreviewChanged')}</p> : null}
        <div className="mt-3 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={pending}
            className="h-7 rounded-[7px] border border-ds-border-muted px-3 text-[11.5px] text-ds-muted hover:text-ds-ink"
          >
            {t('reviewDiscardCancel')}
          </button>
          <button
            type="button"
            data-testid="review-discard-confirm"
            onClick={onConfirm}
            disabled={pending || !preview}
            className="inline-flex h-7 items-center gap-1.5 rounded-[7px] bg-red-600 px-3 text-[11.5px] font-medium text-white hover:bg-red-500 disabled:opacity-50"
          >
            {pending ? <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.8} /> : null}
            {t('reviewDiscardConfirm')}
          </button>
        </div>
      </div>
    </div>,
    document.body
  )
}
