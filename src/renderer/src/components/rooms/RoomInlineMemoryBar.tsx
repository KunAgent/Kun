import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactElement } from 'react'
import { Check, ChevronRight, ChevronUp, EyeOff, Minus, RotateCcw, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { AgentMemoryCandidate } from '../../../../../kun/src/agents/agent-memory-capture-types'
import {
  KubaiCircleHelp,
  KubaiClock,
  KubaiColumns,
  KubaiEye,
  KubaiFileDiff,
  KubaiFolder,
  KubaiGitCompare,
  KubaiGlobe,
  KubaiMessageCircle,
  KubaiSliders,
  KubaiSparkles,
  KubaiSquarePen
} from '../icons/kubai-main-icons'
import { agentPath } from './agent-client'
import { diffMemoryText, plainMemoryText, renderInlineCodeRuns, type MemoryRenderedRun } from './memory-diff'
import { roomRequestId, roomsRequest } from './rooms-client'
import { emitAgentMemoryUpdated } from './useRoomCompanionState'

export type InlineMemoryCandidateEntry = {
  candidate: AgentMemoryCandidate
  revision: number
  target?: { content: string; fingerprint: string; shared?: boolean; disabled: boolean }
}

type CompareMode = 'split' | 'inline' | 'updated'
type MemoryReceipt = {
  id: string
  kind: 'updated' | 'created' | 'skipped'
  snippet: string
}

const MAX_MEMORY_LENGTH = 4000
const RECEIPT_TTL_MS = 5000

const isMacPlatform = (): boolean =>
  typeof navigator !== 'undefined' && /mac/i.test(navigator.platform ?? navigator.userAgent ?? '')

function formatRelativeTime(observedAt: string | undefined, t: (key: string, opts?: Record<string, unknown>) => string): string | null {
  if (!observedAt) return null
  const ts = Date.parse(observedAt)
  if (!Number.isFinite(ts)) return null
  const diffMs = Math.max(0, Date.now() - ts)
  const mins = Math.floor(diffMs / 60_000)
  if (mins < 1) return t('directMemoryBarJustNow')
  if (mins < 60) return t('directMemoryBarMinutesAgo', { count: mins })
  const hours = Math.floor(mins / 60)
  if (hours < 24) return t('directMemoryBarHoursAgo', { count: hours })
  const days = Math.floor(hours / 24)
  return t('directMemoryBarDaysAgo', { count: days })
}

export function MemoryDiffRuns({
  runs,
  highlightAdded = true
}: {
  runs: readonly MemoryRenderedRun[]
  highlightAdded?: boolean
}): ReactElement {
  return (
    <>
      {runs.map((run, index) => {
        const inner = run.code ? <code className="direct-memory-code">{run.text}</code> : run.text
        if (run.diff === 'added' && highlightAdded) {
          return <ins key={index} className="direct-memory-diff-add">{inner}</ins>
        }
        if (run.diff === 'removed') {
          return <del key={index} className="direct-memory-diff-del">{inner}</del>
        }
        return <span key={index}>{inner}</span>
      })}
    </>
  )
}

export function RoomInlineMemoryBar({
  agentId,
  roomId,
  workspaceLabel,
  candidates,
  onUpdated,
  onOpenReview,
  onOpenMemory
}: {
  agentId: string
  roomId: string
  workspaceLabel?: string
  candidates: readonly InlineMemoryCandidateEntry[]
  onUpdated: () => Promise<void> | void
  onOpenReview: () => void
  onOpenMemory?: () => void
}): ReactElement | null {
  const { t } = useTranslation('common')
  const [dismissedId, setDismissedId] = useState('')
  const [editing, setEditing] = useState(false)
  const [compareOpen, setCompareOpen] = useState(false)
  const [compareMode, setCompareMode] = useState<CompareMode>('split')
  const [draft, setDraft] = useState('')
  const [draftShared, setDraftShared] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [receipt, setReceipt] = useState<MemoryReceipt | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)

  const first = candidates[0]
  const currentId = first?.candidate.id ?? ''
  const initialShared = Boolean(first?.target?.shared)
  const canToggleShared = first?.candidate.candidate.type === 'preference' && !first?.target?.disabled

  useEffect(() => {
    setEditing(false)
    setCompareOpen(false)
    setCompareMode('split')
    setDraft('')
    setDraftShared(Boolean(first?.target?.shared))
    setError('')
  }, [currentId, roomId, first?.target?.shared])

  useEffect(() => {
    setReceipt(null)
    setDismissedId('')
  }, [roomId])

  useEffect(() => {
    if (!editing) return
    const el = textareaRef.current
    if (!el) return
    el.focus()
    const end = el.value.length
    el.setSelectionRange?.(end, end)
  }, [editing])

  useEffect(() => {
    if (!receipt) return undefined
    const timer = window.setTimeout(() => setReceipt(null), RECEIPT_TTL_MS)
    return () => window.clearTimeout(timer)
  }, [receipt])

  const targetContent = first?.target?.content
  const proposedContent = first?.candidate.candidate.content

  const diff = useMemo(() => {
    if (targetContent === undefined || proposedContent === undefined) return null
    return diffMemoryText(targetContent, proposedContent)
  }, [targetContent, proposedContent])

  const plainRuns = useMemo(() => {
    if (proposedContent === undefined) return []
    return renderInlineCodeRuns(proposedContent)
  }, [proposedContent])

  const hasVisibleCandidate = Boolean(first && dismissedId !== currentId)

  if (!hasVisibleCandidate) {
    if (!receipt) return null
    const openManage = onOpenMemory ?? onOpenReview
    if (receipt.kind === 'skipped') {
      return (
        <div className="direct-memory-receipt-wrap" role="status" aria-live="polite">
          <div className="direct-memory-receipt is-skipped">
            <EyeOff size={14} strokeWidth={1.8} aria-hidden="true" />
            <span>{t('directMemoryBarReceiptIgnored')}</span>
            <button
              type="button"
              className="direct-memory-receipt-close"
              aria-label={t('roomsDismissNotice')}
              onClick={() => setReceipt(null)}
            >
              <X size={12} strokeWidth={1.8} aria-hidden="true" />
            </button>
          </div>
        </div>
      )
    }
    return (
      <div className="direct-memory-receipt-wrap" role="status" aria-live="polite">
        <div className="direct-memory-receipt is-saved">
          <span className="direct-memory-receipt-check" aria-hidden="true">
            <Check size={11} strokeWidth={2.6} />
          </span>
          <strong>
            {t(receipt.kind === 'updated' ? 'directMemoryBarReceiptUpdated' : 'directMemoryBarReceiptSaved')}
          </strong>
          {receipt.snippet ? <span className="direct-memory-receipt-snippet">{receipt.snippet}</span> : null}
          <button type="button" className="direct-memory-receipt-pill" onClick={openManage}>
            <KubaiSliders size={12} aria-hidden="true" />
            <span>{t('directMemoryBarManage')}</span>
          </button>
          <button
            type="button"
            className="direct-memory-receipt-close"
            aria-label={t('roomsDismissNotice')}
            onClick={() => setReceipt(null)}
          >
            <X size={12} strokeWidth={1.8} aria-hidden="true" />
          </button>
        </div>
      </div>
    )
  }

  // Inline edits create ordinary memories and would discard the Code source binding.
  if (first.candidate.codeImport) {
    if (first.candidate.roomId !== roomId) return null
    return <aside className="direct-memory-bar" aria-label={t('agentsMemoryCandidates')}>
      <button type="button" className="rooms-run-secondary" onClick={onOpenReview}>
        {t('memoryTab_code')} · {t('memoryTab_pending')}
      </button>
    </aside>
  }

  const isUpdate = Boolean(first.target)
  const isScopedCreate = first.candidate.action === 'create'
    && !first.candidate.targetId
    && Boolean(first.candidate.captureScope?.conversationId)
  const canAccept = first.target ? !first.target.disabled : isScopedCreate
  const canTweak = first.target ? !first.target.disabled : first.candidate.action === 'create'
  const modKey = isMacPlatform() ? '⌘' : 'Ctrl+'
  const kindLabel = t(`memoryKind_${first.candidate.candidate.type}`, { defaultValue: t('memoryKind_fact') })
  const relativeTime = formatRelativeTime(first.candidate.candidate.observedAt, t)
  const isDraftChanged = draft !== first.candidate.candidate.content
  const isSharedChanged = canToggleShared && draftShared !== initialShared

  const scopeBadge = first.target?.shared
    ? { icon: KubaiGlobe, label: t('directMemoryBarScopeGlobal') }
    : workspaceLabel
      ? { icon: KubaiFolder, label: t('directMemoryBarScopeProject', { name: workspaceLabel }) }
      : { icon: KubaiMessageCircle, label: kindLabel }
  const ScopeIcon = scopeBadge.icon

  const startEdit = () => {
    setEditing(true)
    setDraft(first.candidate.candidate.content)
    setDraftShared(initialShared)
    setError('')
  }

  const cancelEdit = () => {
    setEditing(false)
    setDraft('')
    setDraftShared(initialShared)
    setError('')
  }

  const decide = async (decision: 'allow' | 'skip') => {
    if (busy) return
    setBusy(true)
    setError('')
    const snippet = plainMemoryText(first.candidate.candidate.content)
    const id = first.candidate.id
    try {
      await roomsRequest(`${agentPath(agentId)}/memory-candidates/${encodeURIComponent(id)}/decision`, 'POST', {
        expectedRevision: first.revision,
        decision,
        ...(first.target?.fingerprint ? { expectedTargetFingerprint: first.target.fingerprint } : {}),
        clientRequestId: roomRequestId()
      })
      emitAgentMemoryUpdated(agentId)
      setReceipt({
        id,
        kind: decision === 'skip' ? 'skipped' : isUpdate ? 'updated' : 'created',
        snippet
      })
      await onUpdated()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  const saveTweaked = async () => {
    const content = draft.trim()
    if (busy || !content) return
    if (content === first.candidate.candidate.content.trim() && !isSharedChanged && canAccept) {
      await decide('allow')
      return
    }
    setBusy(true)
    setError('')
    const id = first.candidate.id
    const snippet = plainMemoryText(content)
    try {
      if (first.target && first.candidate.targetId) {
        await roomsRequest(`${agentPath(agentId)}/memories/${encodeURIComponent(first.candidate.targetId)}`, 'PATCH', {
          content,
          ...(isSharedChanged ? { shared: draftShared } : {}),
          expectedFingerprint: first.target.fingerprint,
          clientRequestId: roomRequestId()
        })
      } else {
        await roomsRequest(`${agentPath(agentId)}/memories`, 'POST', {
          clientRequestId: roomRequestId(),
          conversationId: roomId,
          content,
          type: first.candidate.candidate.type,
          ...(isSharedChanged ? { shared: draftShared } : {})
        })
      }
      await roomsRequest(`${agentPath(agentId)}/memory-candidates/${encodeURIComponent(id)}/decision`, 'POST', {
        expectedRevision: first.revision,
        decision: 'skip',
        ...(first.target?.fingerprint ? { expectedTargetFingerprint: first.target.fingerprint } : {}),
        clientRequestId: roomRequestId()
      })
      emitAgentMemoryUpdated(agentId)
      setEditing(false)
      setDraft('')
      setDraftShared(initialShared)
      setReceipt({ id, kind: isUpdate ? 'updated' : 'created', snippet })
      await onUpdated()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  const onCardKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (busy) return
    if (editing) {
      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && draft.trim()) {
        event.preventDefault()
        void saveTweaked()
      } else if (event.key === 'Escape') {
        event.preventDefault()
        cancelEdit()
      }
      return
    }
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && canAccept) {
      event.preventDefault()
      void decide('allow')
    } else if (event.key === 'Escape' && compareOpen) {
      event.preventDefault()
      setCompareOpen(false)
    }
  }

  const changeCountLabel = diff
    ? diff.changeCount === 1
      ? t('directMemoryBarChangeCountSingle')
      : t('directMemoryBarChangeCount', { count: diff.changeCount })
    : ''

  if (editing) {
    return (
      <aside className="direct-memory-bar is-editing" aria-label={t('agentsMemoryCandidates')} onKeyDown={onCardKeyDown}>
        <div className="direct-memory-bar-head">
          <span className="direct-memory-bar-icon" aria-hidden="true">
            <KubaiSquarePen size={15} />
          </span>
          <span className="direct-memory-bar-title">{t('directMemoryBarEditTitle')}</span>
          <span className="direct-memory-bar-meta">
            <KubaiGitCompare size={13} aria-hidden="true" />
            <span>{t(isUpdate ? 'directMemoryBarEditReplaceHint' : 'directMemoryBarEditCreateHint')}</span>
          </span>
        </div>

        <div className="direct-memory-bar-body">
          <div className="direct-memory-bar-editor">
            <textarea
              ref={textareaRef}
              rows={3}
              maxLength={MAX_MEMORY_LENGTH}
              value={draft}
              disabled={busy}
              aria-label={t('agentsMemoryContent')}
              onChange={(event) => setDraft(event.target.value)}
            />
            <span className="direct-memory-bar-count" aria-hidden="true">
              {draft.length} / {MAX_MEMORY_LENGTH}
            </span>
          </div>

          {canToggleShared ? (
            <div className="direct-memory-scope-row" role="group" aria-label={t('directMemoryBarScopeLabel')}>
              <span className="direct-memory-scope-label">{t('directMemoryBarScopeLabel')}</span>
              <button
                type="button"
                className={`direct-memory-scope-chip${!draftShared ? ' is-selected' : ''}`}
                aria-pressed={!draftShared}
                disabled={busy}
                onClick={() => setDraftShared(false)}
              >
                <KubaiMessageCircle size={13} aria-hidden="true" />
                <span>{t('directMemoryBarScopeConversation')}</span>
              </button>
              <button
                type="button"
                className={`direct-memory-scope-chip${draftShared ? ' is-selected' : ''}`}
                aria-pressed={draftShared}
                disabled={busy}
                onClick={() => setDraftShared(true)}
              >
                <KubaiGlobe size={13} aria-hidden="true" />
                <span>{t('directMemoryBarScopeGlobal')}</span>
              </button>
            </div>
          ) : null}

          {error ? <p role="alert" className="direct-memory-bar-error">{error}</p> : null}
        </div>

        <div className="direct-memory-bar-foot">
          <span className="direct-memory-bar-hint">
            <kbd className="direct-memory-keycap">{isMacPlatform() ? '⌘' : 'Ctrl'}</kbd>
            <kbd className="direct-memory-keycap">↵</kbd>
            <span>{t('agentsSave')}</span>
            <span aria-hidden="true">·</span>
            <kbd className="direct-memory-keycap">Esc</kbd>
            <span>{t('roomsCancel')}</span>
          </span>
          <div className="direct-memory-bar-actions">
            {candidates.length > 1 ? (
              <button type="button" className="is-link" disabled={busy} onClick={onOpenReview}>
                {t('directMemoryBarAllPending', { count: candidates.length })}
              </button>
            ) : null}
            <button type="button" className="is-ghost" disabled={busy} onClick={cancelEdit}>
              <span>{t('roomsCancel')}</span>
            </button>
            {isDraftChanged ? (
              <button
                type="button"
                className="is-ghost"
                disabled={busy}
                onClick={() => setDraft(first.candidate.candidate.content)}
              >
                <RotateCcw size={13} strokeWidth={1.8} aria-hidden="true" />
                <span>{t('directMemoryBarRestore')}</span>
              </button>
            ) : null}
            <button
              type="button"
              className="is-primary"
              disabled={busy || !draft.trim()}
              onClick={() => void saveTweaked()}
            >
              <Check size={14} strokeWidth={2.2} aria-hidden="true" />
              <span>{t('agentsSave')}</span>
            </button>
          </div>
        </div>
      </aside>
    )
  }

  if (!isUpdate) {
    return (
      <aside className="direct-memory-bar is-compact" aria-label={t('agentsMemoryCandidates')} onKeyDown={onCardKeyDown}>
        <div className="direct-memory-bar-compact">
          <span className="direct-memory-bar-icon" aria-hidden="true">
            <KubaiSparkles size={15} />
          </span>
          <div className="direct-memory-bar-copy">
            <div className="direct-memory-bar-compact-head">
              <span className="direct-memory-bar-label">{t('directMemoryBarCreateHint')}</span>
              <span className="direct-memory-bar-tag">
                <ScopeIcon size={11} aria-hidden="true" />
                <span>{scopeBadge.label}</span>
              </span>
              {relativeTime ? <span className="direct-memory-bar-time">{relativeTime}</span> : null}
            </div>
            <p className="direct-memory-bar-text">
              <MemoryDiffRuns runs={plainRuns} highlightAdded={false} />
            </p>
            {!isScopedCreate ? <p className="direct-memory-bar-note">{t('agentsMemoryTargetMissing')}</p> : null}
            {error ? <p role="alert" className="direct-memory-bar-error">{error}</p> : null}
          </div>
          <div className="direct-memory-bar-actions">
            {candidates.length > 1 ? (
              <button type="button" className="is-link" disabled={busy} onClick={onOpenReview}>
                {t('directMemoryBarAllPending', { count: candidates.length })}
              </button>
            ) : null}
            <button type="button" className="is-ghost" disabled={busy} onClick={() => void decide('skip')}>
              <span>{t('directMemoryBarIgnore')}</span>
            </button>
            {canTweak ? (
              <button type="button" disabled={busy} onClick={startEdit}>
                <KubaiSquarePen size={14} aria-hidden="true" />
                <span>{t('directMemoryBarTweak')}</span>
              </button>
            ) : null}
            <button
              type="button"
              className="is-primary"
              disabled={busy || !canAccept}
              onClick={() => void decide('allow')}
            >
              <Check size={14} strokeWidth={2.2} aria-hidden="true" />
              <span>{t('directMemoryBarRemember')}</span>
            </button>
            <button
              type="button"
              className="direct-memory-bar-dismiss"
              aria-label={t('directMemoryBarDefer')}
              title={t('directMemoryBarDefer')}
              onClick={() => setDismissedId(currentId)}
            >
              <X size={14} strokeWidth={1.8} aria-hidden="true" />
            </button>
          </div>
        </div>
      </aside>
    )
  }

  return (
    <aside className="direct-memory-bar" aria-label={t('agentsMemoryCandidates')} onKeyDown={onCardKeyDown}>
      <div className="direct-memory-bar-head">
        <span className="direct-memory-bar-icon" aria-hidden="true">
          <KubaiSparkles size={15} />
        </span>
        <span className="direct-memory-bar-title">{t('directMemoryBarUpdateHint')}</span>
        <span className="direct-memory-bar-tag">
          <ScopeIcon size={11} aria-hidden="true" />
          <span>{scopeBadge.label}</span>
        </span>
        <span className="direct-memory-bar-meta">
          <KubaiMessageCircle size={13} aria-hidden="true" />
          <span>
            {t('directMemoryBarSourceCurrent')}
            {relativeTime ? ` · ${relativeTime}` : ''}
          </span>
        </span>
        <button
          type="button"
          className="direct-memory-bar-dismiss"
          aria-label={t('directMemoryBarDefer')}
          title={t('directMemoryBarDefer')}
          onClick={() => setDismissedId(currentId)}
        >
          <X size={14} strokeWidth={1.8} aria-hidden="true" />
        </button>
      </div>

      {compareOpen && diff ? (
        <div className="direct-memory-bar-body">
          <div className="direct-memory-bar-seg" role="tablist" aria-label={t('directMemoryBarViewPrevious')}>
            <button
              type="button"
              role="tab"
              aria-selected={compareMode === 'split'}
              className={compareMode === 'split' ? 'is-active' : undefined}
              onClick={() => setCompareMode('split')}
            >
              <KubaiColumns size={13} aria-hidden="true" />
              <span>{t('directMemoryBarDiffSplit')}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={compareMode === 'inline'}
              className={compareMode === 'inline' ? 'is-active' : undefined}
              onClick={() => setCompareMode('inline')}
            >
              <KubaiFileDiff size={13} aria-hidden="true" />
              <span>{t('directMemoryBarDiffInline')}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={compareMode === 'updated'}
              className={compareMode === 'updated' ? 'is-active' : undefined}
              onClick={() => setCompareMode('updated')}
            >
              <KubaiEye size={13} aria-hidden="true" />
              <span>{t('directMemoryBarDiffUpdated')}</span>
            </button>
          </div>

          {compareMode === 'split' ? (
            <div className="direct-memory-bar-grid">
              <div className="direct-memory-diff-col is-old">
                <div className="direct-memory-diff-col-head">
                  <span className="direct-memory-diff-badge" aria-hidden="true">
                    <Minus size={9} strokeWidth={2.6} />
                  </span>
                  <span>{t('directMemoryBarPreviousLabel')}</span>
                </div>
                <p className="direct-memory-diff-text">
                  <MemoryDiffRuns runs={diff.previousRuns} highlightAdded={false} />
                </p>
              </div>
              <div className="direct-memory-diff-col is-new">
                <div className="direct-memory-diff-col-head">
                  <span className="direct-memory-diff-badge" aria-hidden="true">
                    <Check size={9} strokeWidth={2.6} />
                  </span>
                  <span>{t('directMemoryBarUpdatedLabel')}</span>
                </div>
                <p className="direct-memory-diff-text">
                  <MemoryDiffRuns runs={diff.proposedRuns} />
                </p>
              </div>
            </div>
          ) : compareMode === 'inline' ? (
            <div className="direct-memory-diff-col is-inline">
              <p className="direct-memory-diff-text">
                <MemoryDiffRuns runs={diff.inlineRuns} />
              </p>
            </div>
          ) : (
            <div className="direct-memory-diff-col is-new">
              <div className="direct-memory-diff-col-head">
                <span className="direct-memory-diff-badge" aria-hidden="true">
                  <Check size={9} strokeWidth={2.6} />
                </span>
                <span>{t('directMemoryBarUpdatedLabel')}</span>
              </div>
              <p className="direct-memory-diff-text">
                <MemoryDiffRuns runs={plainRuns} highlightAdded={false} />
              </p>
            </div>
          )}

          {first.target?.disabled ? <p className="direct-memory-bar-note">{t('agentsMemoryTargetMissing')}</p> : null}
          {error ? <p role="alert" className="direct-memory-bar-error">{error}</p> : null}
        </div>
      ) : (
        <div className="direct-memory-bar-body">
          <div className="direct-memory-bar-sublabel">
            <span>{t('directMemoryBarUpdatedLabel')}</span>
            {scopeBadge.label !== kindLabel ? <span className="direct-memory-bar-kind">· {kindLabel}</span> : null}
          </div>
          <p className="direct-memory-bar-text">
            {diff ? <MemoryDiffRuns runs={diff.proposedRuns} /> : <MemoryDiffRuns runs={plainRuns} highlightAdded={false} />}
          </p>
          <button
            type="button"
            className="direct-memory-bar-compare-toggle"
            aria-expanded={false}
            onClick={() => {
              setCompareOpen(true)
              setCompareMode('split')
            }}
          >
            <ChevronRight size={13} strokeWidth={1.8} aria-hidden="true" />
            <KubaiClock size={13} aria-hidden="true" />
            <strong>{t('directMemoryBarViewPrevious')}</strong>
            {changeCountLabel ? <span className="direct-memory-bar-change-meta">· {changeCountLabel}</span> : null}
          </button>
          {first.target?.disabled ? <p className="direct-memory-bar-note">{t('agentsMemoryTargetMissing')}</p> : null}
          {error ? <p role="alert" className="direct-memory-bar-error">{error}</p> : null}
        </div>
      )}

      <div className="direct-memory-bar-foot">
        {compareOpen ? (
          <button
            type="button"
            className="direct-memory-bar-collapse"
            aria-expanded={true}
            onClick={() => setCompareOpen(false)}
          >
            <ChevronUp size={13} strokeWidth={1.8} aria-hidden="true" />
            <span>{t('directMemoryBarHideCompare')}</span>
          </button>
        ) : (
          <span className="direct-memory-bar-hint">
            <KubaiCircleHelp size={13} aria-hidden="true" />
            <span>{t('directMemoryBarManageHint')}</span>
            {onOpenMemory ? (
              <>
                <span aria-hidden="true">·</span>
                <button type="button" className="direct-memory-bar-manage-link" onClick={onOpenMemory}>
                  {t('directMemoryBarManageAction')}
                </button>
              </>
            ) : null}
          </span>
        )}
        <div className="direct-memory-bar-actions">
          {candidates.length > 1 ? (
            <button type="button" className="is-link" disabled={busy} onClick={onOpenReview}>
              {t('directMemoryBarAllPending', { count: candidates.length })}
            </button>
          ) : null}
          <button type="button" className="is-ghost" disabled={busy} onClick={() => void decide('skip')}>
            {compareOpen ? <RotateCcw size={13} strokeWidth={1.8} aria-hidden="true" /> : null}
            <span>{t(compareOpen ? 'directMemoryBarKeepOriginal' : 'directMemoryBarIgnore')}</span>
          </button>
          {canTweak ? (
            <button type="button" disabled={busy} onClick={startEdit}>
              <KubaiSquarePen size={14} aria-hidden="true" />
              <span>{t('directMemoryBarTweak')}</span>
            </button>
          ) : null}
          <button
            type="button"
            className="is-primary"
            disabled={busy || !canAccept}
            onClick={() => void decide('allow')}
          >
            <Check size={14} strokeWidth={2.2} aria-hidden="true" />
            <span>{t('directMemoryBarUpdateAction')}</span>
            {!compareOpen ? <kbd className="direct-memory-kbd">{modKey}↵</kbd> : null}
          </button>
        </div>
      </div>
    </aside>
  )
}
