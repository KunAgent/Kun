import { useEffect, useRef, useState, type ReactElement } from 'react'
import { createPortal } from 'react-dom'
import { ArrowRight, ChevronDown, Ellipsis, GitMerge, GitPullRequestArrow, ListChecks, Loader2, RefreshCw, Trash2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type {
  ChangeRequestSnapshot,
  TaskWorkspaceDiscardPreview,
  TaskWorkspaceIntegrateMode,
  TaskWorkspaceIntegratePreview,
  TaskWorkspaceIntegrateResponse,
  TaskWorkspaceRecord
} from '@shared/task-workspace'
import { taskWorkspacePathUnavailable } from '@shared/task-workspace'
import type { ReviewRevision } from '@shared/review-revision'
import { ReviewChecks, useReviewChecks } from './ReviewChecks'
import { ReviewConfirm } from './ReviewConfirm'
import { ReviewCopy, ReviewPopover } from './ReviewPopover'
import { reviewVerification } from './ReviewRevisionSummary'
import { getProvider } from '../../agent/registry'
import {
  discardWorkspace,
  integrateWorkspace,
  latestTaskWorkspaceRecord,
  loadIntegratePreview,
  loadReviewComments,
  loadWorkspaceDiff,
  saveReviewEditors,
  unsentComments,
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
 * with discard behind a separate confirmation and version recheck.
 */
function isActionable(record: TaskWorkspaceRecord): boolean {
  return !taskWorkspacePathUnavailable(record) && ['ready', 'captured', 'conflict'].includes(record.state)
}

export function ReviewPrimaryAction({
  binding: initialBinding,
  discardOnly = false,
  compact = false,
  request,
  onIntegrateResult
}: {
  binding: TaskWorkspaceRecord
  discardOnly?: boolean
  compact?: boolean
  request?: ChangeRequestSnapshot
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
  const verification = reviewVerification(workspaceId, review)
  const blocked = verification === 'stale' || verification === 'unverified'
  const loading = Boolean(review?.loading || pending)
  const [discardPreview, setDiscardPreview] = useState<TaskWorkspaceDiscardPreview | null>(null)
  const [discardOpen, setDiscardOpen] = useState(false)
  const [discardError, setDiscardError] = useState(false)
  const [discardChanged, setDiscardChanged] = useState(false)
  const [checkingDiscard, setCheckingDiscard] = useState(false)
  const discardAttempt = useRef(0)
  const invalidateDiscard = (): void => { discardAttempt.current++ }
  useEffect(() => {
    setDiscardOpen(false)
    setDiscardPreview(null)
    setCheckingDiscard(false)
    return invalidateDiscard
  }, [workspaceId, canDiscard])
  const checks = useReviewChecks(workspaceId, canIntegrate ? binding.unitId : undefined)
  const [confirm, setConfirm] = useState<{
    mode: TaskWorkspaceIntegrateMode
    preview: TaskWorkspaceIntegratePreview
    target: string
    revision?: ReviewRevision
  }>()
  const destination = (record: TaskWorkspaceRecord, mode: TaskWorkspaceIntegrateMode): string =>
    mode === 'merge-branch' ? record.targetBranch || record.sourceRoot : record.sourceRoot
  const recheck = Boolean(review?.progress?.changed.size)
  const locked = Boolean(loading || checks.pending || review?.sending || review?.movingComment || review?.error || recheck)
  const changed = confirm && (confirm.preview !== preview || confirm.revision !== review?.revision || confirm.target !== destination(binding, confirm.mode))
  const canRunChecks = canIntegrate && Boolean(binding.unitId)
    && typeof getProvider().runTeamWorkerChecks === 'function'

  useEffect(() => {
    if (canIntegrate && !review?.loading && !review?.error && !previewLoaded) void loadIntegratePreview(workspaceId)
  }, [workspaceId, previewLoaded, canIntegrate, review?.loading, review?.error])

  if (!canIntegrate && !canDiscard) return null

  // an open change request makes "view PR" the single primary.
  const currentRequest = request ?? binding.changeRequest
  const openRequest = canIntegrate && currentRequest?.state === 'open' ? currentRequest : null
  const primaryMode = openRequest ? null : reviewPrimaryMode(preview)

  const runIntegrate = (): void => {
    const live = useReviewStore.getState().workspaces[workspaceId]
    const record = currentBinding()
    if (!confirm || changed || locked || !canIntegrate || !isCurrentActionable() || blocked || !live
      || live.integratePreview !== confirm.preview || live.revision !== confirm.revision
      || destination(record, confirm.mode) !== confirm.target || live.progress?.changed.size
      || live.loading || live.error || live.actionPending || live.movingComment || live.sending) return
    const { mode } = confirm
    if (mode === 'merge-branch' ? !preview?.canMergeBranch : !preview?.canApplyPatch) return
    setConfirm(undefined)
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

  const actionButton = (mode: TaskWorkspaceIntegrateMode): ReactElement => {
    const merge = mode === 'merge-branch'
    const enabled = merge ? preview?.canMergeBranch : preview?.canApplyPatch
    const reason = merge ? preview?.mergeBlockReason : preview?.applyBlockReason
    const primary = mode === primaryMode
    return (
      <button type="button" key={mode} className={primary && !blocked ? 'rv-primary' : 'rv-option'}
        disabled={!enabled || blocked || locked}
        title={blocked ? t('reviewVersionCheckRequired') : recheck ? t('reviewNextPending') : reason}
        onClick={() => {
          if (!preview || !enabled || locked || blocked || !isCurrentActionable()) return
          saveReviewEditors(workspaceId)
          setConfirm({ mode, preview, revision: review?.revision, target: destination(binding, mode) })
        }} data-primary={primary || undefined}>
        {pending === 'integrate' && primary ? <Loader2 className="animate-spin" /> : merge ? <GitMerge /> : <GitPullRequestArrow />}
        {merge ? t('reviewMergeBranch') : t('reviewApplyPatch')}
      </button>
    )
  }

  const unsent = review ? unsentComments(review).length : 0

  const refreshPrimary = !openRequest && (blocked || Boolean(review?.error))
  const integration = !blocked && primaryMode && !review?.error ? primaryMode : null
  const version = review?.revision?.contentHash
  const discard = canDiscard && (
    <button type="button" data-testid="review-discard-open" disabled={checkingDiscard || Boolean(pending)}
      className="rv-discard inline-flex h-7 items-center gap-1.5 rounded-[7px] border border-ds-border-muted px-2.5 text-[11.5px] text-ds-muted disabled:opacity-50"
      onClick={() => void checkDiscard()}>
      {pending === 'discard' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
      {t('reviewDiscard')}
    </button>
  )
  const refreshLabel = t(refreshPrimary ? 'reviewRefreshVerify' : 'reviewRefresh')
  const refresh = (
    <button type="button" disabled={loading} className={refreshPrimary ? 'rv-primary' : compact ? 'rv-option' : 'rv-icon'}
      aria-label={refreshLabel} title={refreshPrimary ? t('reviewVersionCheckRequired') : refreshLabel}
      onClick={() => { void loadWorkspaceDiff(workspaceId); void loadReviewComments(workspaceId) }}>
      <RefreshCw className={review?.loading ? 'animate-spin' : ''} />{(refreshPrimary || compact) && refreshLabel}
    </button>
  )
  const secondary = <>
    {!refreshPrimary && refresh}
    {canRunChecks && <button type="button" onClick={() => {
      if (!isCurrentActionable()) return
      if (checks.result && checks.hidden) checks.setHidden(false)
      else void checks.run()
    }} disabled={checks.pending || loading} className={compact ? 'rv-option' : 'rv-outline'}>
      {checks.pending ? <Loader2 className="animate-spin" /> : <ListChecks />}
      {t(checks.pending ? 'reviewCheckRunning' : checks.result && checks.hidden ? 'reviewCheckDetails' : 'reviewRunChecks')}
    </button>}
  </>
  const alternate = integration && actionButton(integration === 'merge-branch' ? 'apply-patch' : 'merge-branch')
  return (
    <div className={discardOnly ? '' : 'rv-actions'} data-testid="review-primary-action">
      {discardOnly ? discard : <div className="rv-tools">
        {!compact && secondary}
        {refreshPrimary && refresh}
        {openRequest && <button type="button" className="rv-primary" data-primary
          onClick={() => void window.kunGui?.openExternal?.(openRequest.url)}>
          <GitPullRequestArrow />{t('reviewCrView')}
        </button>}
        {integration && <div className="rv-combo">
          {actionButton(integration)}
          {!compact && <ReviewPopover className="rv-mode" trigger={<ChevronDown />} label={t('reviewModeMenu')} closeOnSelect>
            {alternate}
          </ReviewPopover>}
        </div>}
        <ReviewPopover className="rv-more" label={t('reviewMore')} trigger={<Ellipsis />} closeOnSelect>
          <div className="rv-info">
            <span>{t(`reviewWorkspaceState.${binding.state}`)}
              {binding.baseRevision && <small title={binding.baseRevision}>{t('reviewBase')} · {binding.baseRevision.slice(0, 8)}</small>}
            </span>
            {version && <ReviewCopy text={version} label={t('reviewCopyVersion')} />}
          </div>
          {compact && secondary}
          {compact && alternate}
          {!integration && <>{actionButton('merge-branch')}{actionButton('apply-patch')}</>}
          {discard}
        </ReviewPopover>
      </div>}
      {!discardOnly && review?.actionError && <div className="rv-message rv-del" role="alert">{review.actionError}</div>}
      {!discardOnly && !integration && !openRequest && !blocked && !loading && !review?.error && previewLoaded && (
        <div className="rv-message" role="status">{preview?.mergeBlockReason || preview?.applyBlockReason || t('reviewUnavailable')}</div>
      )}
      {canRunChecks && <ReviewChecks checks={checks} revision={loading || review?.error ? undefined : review?.revision} disabled={loading} />}
      {canIntegrate && confirm && <ReviewConfirm
        title={t(confirm.mode === 'merge-branch' ? 'reviewConfirmMergeTitle' : 'reviewConfirmPatchTitle')}
        action={t(confirm.mode === 'merge-branch' ? 'reviewConfirmMerge' : 'reviewConfirmPatch')}
        onCancel={() => setConfirm(undefined)} onConfirm={runIntegrate} disabled={locked || blocked || changed}>
        <p>{binding.label || binding.branch || workspaceId} · {t('reviewFileCount', { count: review?.files.length ?? 0 })}</p>
        <div className="rv-route"><code>{confirm.revision?.contentHash?.slice(0, 8) || binding.branch || workspaceId}</code>
          <ArrowRight /><b>{confirm.target}</b>
          {!changed && review && <span className="rv-totals">
            <span className="rv-add">+{review.files.reduce((n, file) => n + file.insertions, 0)}</span>
            <span className="rv-del">−{review.files.reduce((n, file) => n + file.deletions, 0)}</span>
          </span>}
        </div>
        {changed || blocked ? <p role="alert" className="rv-del">{t('reviewDiffStale')}</p>
          : <p className={verification === 'verified' ? 'rv-add' : 'rv-warn'}>{t(verification === 'verified' ? 'reviewVerified' : 'reviewRevision_unknown')}</p>}
        <ReviewChecks checks={checks} compact revision={review?.revision} />
        <p>{t('reviewProgress')} · {review?.progress?.viewed.size ?? 0} / {review?.files.length ?? 0}</p>
        {unsent > 0 && <p className="rv-warn">{t('reviewUnsentWarning', { total: unsent })}</p>}
      </ReviewConfirm>}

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
