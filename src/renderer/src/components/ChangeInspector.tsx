import type { ReactElement } from 'react'
import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { FileEdit, PanelRightClose } from 'lucide-react'
import type { ChatBlock } from '../agent/types'
import { countDiffStats } from '../lib/diff-stats'
import { conversationFileChanges } from '../lib/conversation-file-changes'
import { useChatStore } from '../store/chat-store'
import { DiffView } from './DiffView'
import { ConversationReview, type ConversationDiffReview } from './review/ConversationReview'
import { conversationReviewKey, type ConversationReviewScope } from './review/ConversationReviewModel'

/**
 * Selecting a changed file reveals its patch when one was recorded.
 */
export function ChangeInspector({
  blocks,
  className,
  workspaceRoot: workspaceRootOverride,
  isolated = false,
  reviewThreadId,
  onCollapse
}: {
  blocks: ChatBlock[]
  className?: string
  workspaceRoot?: string
  isolated?: boolean
  reviewThreadId?: string
  onCollapse: () => void
}): ReactElement {
  const { t } = useTranslation('common')
  const sharedSelectedId = useChatStore((s) => s.inspectorSelectedId)
  const sharedSelectItem = useChatStore((s) => s.selectInspectorItem)
  const sharedWorkspaceRoot = useChatStore((s) => s.workspaceRoot)
  const [localSelectedId, setLocalSelectedId] = useState<string | null>(null)
  const selectedId = isolated ? localSelectedId : sharedSelectedId
  const selectInspectorItem = isolated ? setLocalSelectedId : sharedSelectItem
  const workspaceRoot = workspaceRootOverride ?? sharedWorkspaceRoot

  const fileChanges = useMemo(() => conversationFileChanges(blocks, workspaceRoot), [blocks, workspaceRoot])

  useEffect(() => {
    if (fileChanges.length === 0 && selectedId !== null) {
      selectInspectorItem(null)
      return
    }
    if (selectedId && !fileChanges.some((b) => b.id === selectedId)) {
      selectInspectorItem(fileChanges[fileChanges.length - 1]?.id ?? null)
    }
  }, [fileChanges, selectedId, selectInspectorItem])

  const active = fileChanges.find((b) => b.id === selectedId) ?? fileChanges[fileChanges.length - 1]

  const renderDiff = (review?: ConversationDiffReview): ReactElement | null => fileChanges.length ? (
    <div className="ds-panel-strip flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden border-t border-ds-border-muted">
      {active?.detail ? (
        <DiffView
          key={review ? active.id : undefined}
          patch={active.detail}
          maxHeight={9999}
          className="h-full min-w-0 rounded-none border-0"
          {...(review ? { review } : {})}
        />
      ) : (
        <div className="ds-surface-soft flex h-full items-center justify-center border border-dashed border-ds-border-muted px-4 py-6 text-center text-[11px] leading-6 text-ds-muted">
          {active ? t('changesDiffEmpty') : t('inspectorSelectHint')}
        </div>
      )}
    </div>
  ) : null
  const scope: ConversationReviewScope | null = reviewThreadId?.trim() ? {
    threadId: reviewThreadId, workspaceRoot, view: isolated ? 'last-turn' : 'conversation'
  } : null

  return (
    <aside
      className={`ds-sidebar-surface ds-no-drag flex flex-col border-l border-ds-border-muted backdrop-blur-xl ${className ?? ''}`}
    >
      <div className="flex min-h-[58px] shrink-0 items-center gap-3 border-b border-ds-border-muted px-3 py-3">
        <button
          type="button"
          onClick={onCollapse}
          className="ds-sidebar-toggle-button shrink-0"
          aria-label={t('rightPanelCollapse')}
          title={t('rightPanelCollapse')}
        >
          <PanelRightClose className="h-4 w-4" strokeWidth={1.85} />
        </button>
        <div className="min-w-0 flex-1">
          <div className="text-[11px] font-semibold tracking-wide text-ds-muted">
            {t('inspectorTitle')}
          </div>
          <div className="mt-1 truncate text-[11px] text-ds-faint">
            {fileChanges.length > 0
              ? t('inspectorSummaryFiles', { count: fileChanges.length })
              : t('inspectorEmpty')}
          </div>
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col">
        {fileChanges.length === 0 ? (
          <div className="flex flex-1 items-center justify-center px-6 py-10 text-center">
            <div>
              <FileEdit className="mx-auto h-7 w-7 text-ds-faint" strokeWidth={1.25} />
              <div className="mt-3 text-[12px] font-medium text-ds-muted">
                {t('inspectorEmptyTitle')}
              </div>
              <div className="mt-1 text-[11px] leading-6 text-ds-faint">{t('inspectorEmpty')}</div>
            </div>
          </div>
        ) : (
          <div className={scope ? 'max-h-[32%] min-h-0 overflow-y-auto' : 'max-h-[42%] min-h-0 overflow-y-auto'}>
            <div className="py-2">
              <ul className="divide-y divide-ds-border-muted/60">
                {fileChanges.map((b) => {
                  const stats = countDiffStats(b.detail)
                  return (
                    <li key={b.id}>
                      <button
                        type="button"
                        onClick={() => selectInspectorItem(b.id)}
                        className={`flex w-full items-start gap-2 px-4 py-2.5 text-left transition ${
                          active?.id === b.id
                            ? 'bg-ds-hover text-ds-ink'
                            : 'text-ds-ink hover:bg-ds-hover/70'
                        }`}
                      >
                        <FileEdit
                          className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${
                            b.status === 'error' ? 'text-red-700' : 'text-ds-muted'
                          }`}
                          strokeWidth={1.75}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-[12px] text-ds-ink">
                            {b.filePath ?? t('toolActionFile')}
                          </div>
                          {stats ? (
                            <div className="mt-0.5 flex gap-2 text-[10px] font-mono">
                              <span className="text-ds-diff-added">
                                +{stats.added}
                              </span>
                              <span className="text-ds-diff-removed">
                                -{stats.removed}
                              </span>
                            </div>
                          ) : null}
                        </div>
                        {b.status === 'running' ? (
                          <span className="rounded-full bg-amber-200/40 px-2 py-0.5 text-[10px] font-medium text-amber-900 dark:bg-amber-700/30 dark:text-amber-100">
                            {t('inspectorStatusRunning')}
                          </span>
                        ) : null}
                      </button>
                    </li>
                  )
                })}
              </ul>
            </div>
          </div>
        )}
        {scope ? (
          <ConversationReview
            key={conversationReviewKey(scope)}
            scope={scope}
            files={fileChanges}
            active={active}
            selectFile={selectInspectorItem}
          >
            {renderDiff}
          </ConversationReview>
        ) : renderDiff()}
      </div>
    </aside>
  )
}
