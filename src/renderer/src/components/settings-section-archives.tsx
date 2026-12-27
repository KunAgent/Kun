import { settingsButtonClass } from './settings-button'
import { useEffect, useMemo, useState } from 'react'
import type { ReactElement } from 'react'
import { Archive, Folder, RefreshCw, RotateCcw, Search, Trash2 } from 'lucide-react'
import type { NormalizedThread } from '../agent/types'
import { useArchivedThreads } from '../hooks/use-archived-threads'
import { confirmDialog } from '../lib/confirm-dialog'
import { formatRelativeTime } from '../lib/format-relative-time'
import { formatRuntimeError } from '../lib/format-runtime-error'
import { workspaceLabelFromPath } from '../lib/workspace-label'
import { normalizeWorkspaceRoot } from '../lib/workspace-path'
import { useChatStore } from '../store/chat-store'
import { WRITE_ASSISTANT_THREAD_TITLE } from '../write/write-thread-registry'
import { SettingsCard, SettingRow } from './settings-controls'
import { ListExitRow } from './sidebar/ListExitRow'
import { useListExitMotion } from './sidebar/use-list-exit-motion'

export function archivedThreadDisplayTitle(
  thread: NormalizedThread,
  workAssistantLabel: string
): string {
  if (
    thread.agentSurface === 'write' &&
    thread.title.trim() === WRITE_ASSISTANT_THREAD_TITLE
  ) {
    return workAssistantLabel
  }
  return thread.title
}

export function filterArchivedThreads(
  threads: NormalizedThread[],
  query: string,
  workAssistantLabel = ''
): NormalizedThread[] {
  const normalizedQuery = query.trim().toLowerCase()
  return threads
    .filter((thread) => thread.archived === true)
    .filter((thread) => {
      if (!normalizedQuery) return true
      return [
        workAssistantLabel ? archivedThreadDisplayTitle(thread, workAssistantLabel) : thread.title,
        thread.preview,
        thread.workspace,
        workspaceLabelFromPath(thread.workspace ?? ''),
        thread.model,
        thread.mode
      ].some((value) => value?.toLowerCase().includes(normalizedQuery))
    })
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
}

function groupArchivedThreads(threads: NormalizedThread[]): Array<[string, NormalizedThread[]]> {
  const groups = new Map<string, NormalizedThread[]>()
  for (const thread of threads) {
    const workspace = thread.workspace?.trim() || ''
    const key = workspace || workspaceLabelFromPath('')
    const existing = groups.get(key) ?? []
    existing.push(thread)
    groups.set(key, existing)
  }
  return Array.from(groups.entries()).sort(([a], [b]) => a.localeCompare(b))
}

export function ArchivedThreadsSettingsSection({ ctx }: { ctx: Record<string, any> }): ReactElement {
  const {
    t,
    tCommon,
    threads: cachedThreads,
    runtimeReady,
    locale,
    openCode,
    selectThread,
    archiveThread,
    deleteThread
  } = ctx

  const [query, setQuery] = useState('')
  const [busyThreadIds, setBusyThreadIds] = useState<Record<string, boolean>>({})
  const [actionError, setActionError] = useState<string | null>(null)
  const threadExits = useListExitMotion<NormalizedThread>((thread) => thread.id)
  const clearThreadExits = threadExits.clear
  useEffect(() => { clearThreadExits() }, [clearThreadExits, query])
  const workAssistantLabel = tCommon('writeAssistant')
  const { threads, loading, error, refresh } = useArchivedThreads(
    runtimeReady,
    Array.isArray(cachedThreads) ? cachedThreads : []
  )

  const archivedThreads = useMemo(
    () => filterArchivedThreads(threads, query, workAssistantLabel),
    [query, threads, workAssistantLabel]
  )
  const renderedArchived = threadExits.merge(`archives:${query.trim().toLowerCase()}`, archivedThreads)
  const exitingById = useMemo(
    () => new Set(renderedArchived.filter((entry) => entry.exiting).map((entry) => entry.item.id)),
    [renderedArchived]
  )
  const groups = useMemo(
    () => groupArchivedThreads(renderedArchived.map((entry) => entry.item)),
    [renderedArchived]
  )
  const totalArchived = threads.length

  const runThreadAction = async (threadId: string, action: () => Promise<void>): Promise<boolean> => {
    setBusyThreadIds((current) => ({ ...current, [threadId]: true }))
    setActionError(null)
    try {
      await action()
      return true
    } catch (error) {
      setActionError(formatRuntimeError(error))
      return false
    } finally {
      setBusyThreadIds((current) => {
        const next = { ...current }
        delete next[threadId]
        return next
      })
    }
  }

  const openThread = async (thread: NormalizedThread): Promise<void> => {
    await runThreadAction(thread.id, async () => {
      if (typeof openCode === 'function') await openCode()
      // Selection needs metadata even when this archive was never loaded by
      // the active sidebar. Retain the rest of its inventory and cursors.
      useChatStore.setState((state) => ({
        threads: state.threads.some((item) => item.id === thread.id)
          ? state.threads
          : [...state.threads, { ...thread, workspace: normalizeWorkspaceRoot(thread.workspace) }]
      }))
      if (typeof selectThread === 'function') await selectThread(thread.id)
    })
  }

  const restoreThread = async (threadId: string): Promise<void> => {
    threadExits.hold(threadId)
    const ok = await runThreadAction(threadId, async () => {
      if (typeof archiveThread === 'function') await archiveThread(threadId, false)
      await refresh()
    })
    if (ok) threadExits.commit(threadId)
    else threadExits.cancel(threadId)
  }

  const removeThread = async (thread: NormalizedThread): Promise<void> => {
    const displayTitle = archivedThreadDisplayTitle(thread, workAssistantLabel)
    const ok = await confirmDialog(
      t('archivesDeleteConfirmTitle', { title: displayTitle }),
      t('archivesDeleteConfirmDesc'), t('archivesDelete'), { presentation: 'delete' }
    )
    if (!ok) return
    threadExits.hold(thread.id)
    const removed = await runThreadAction(thread.id, async () => {
      if (typeof deleteThread === 'function') await deleteThread(thread.id)
      await refresh()
    })
    if (removed) threadExits.commit(thread.id)
    else threadExits.cancel(thread.id)
  }

  const emptyMessage = !runtimeReady
    ? t('archivesOffline')
    : loading
      ? tCommon('loading')
      : query.trim()
        ? t('archivesSearchEmpty')
        : t('archivesEmpty')

  return (
    <SettingsCard title={t('archivesTitle')}>
      <SettingRow
        title={t('archivesOverview')}
        description={t('archivesOverviewDesc')}
        wideControl
        control={
          <div className="flex flex-col gap-3">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <label className="flex min-w-0 flex-1 items-center gap-2 rounded-xl border border-ds-border bg-ds-main/70 px-3 py-2 shadow-sm">
                <Search className="h-4 w-4 shrink-0 text-ds-faint" strokeWidth={1.75} />
                <input
                  type="search"
                  aria-label={t('archivesSearchPlaceholder')}
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder={t('archivesSearchPlaceholder')}
                  className="min-w-0 flex-1 bg-transparent text-[13px] text-ds-ink outline-none placeholder:text-ds-faint"
                />
              </label>
              <div className="flex shrink-0 items-center gap-2 rounded-xl border border-ds-border-muted bg-ds-main/50 px-3 py-2 text-[12px] font-medium text-ds-muted">
                <Archive className="h-3.5 w-3.5" strokeWidth={1.75} />
                {t('archivesCount', { count: totalArchived })}
              </div>
              <button aria-busy={Boolean(loading)}
                type="button"
                disabled={!runtimeReady}
                onClick={() => void refresh()}
                title={t('refresh')}
                aria-label={t('refresh')}
                  className={settingsButtonClass({ variant: 'ghost', size: 'icon', className: 'self-end' })}
              >
                <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} strokeWidth={1.75} />
              </button>
            </div>

            {error || actionError ? (
              <div role="alert" className="text-[13px] text-red-600">{actionError || error}</div>
            ) : null}

            {groups.length === 0 ? error ? null : (
              <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-ds-border-muted bg-ds-main/40 px-4 py-10 text-center">
                <Archive className="h-7 w-7 text-ds-faint" strokeWidth={1.5} />
                <div className="text-[13px] text-ds-faint">{emptyMessage}</div>
              </div>
            ) : (
              <div className="overflow-hidden rounded-xl border border-ds-border-muted bg-ds-main/35">
                {groups.map(([workspace, items]) => (
                  <div key={workspace} className="border-b border-ds-border-muted last:border-b-0">
                    <div className="flex items-center justify-between gap-2 bg-ds-hover/30 px-3 py-2 text-[12px] text-ds-faint">
                      <div className="flex min-w-0 items-center gap-2">
                        <Folder className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} />
                        <span className="truncate font-medium text-ds-muted">
                          {workspaceLabelFromPath(workspace)}
                        </span>
                      </div>
                      <span>{t('archivesWorkspaceCount', { count: items.filter((item) => !exitingById.has(item.id)).length })}</span>
                    </div>
                    {items.map((thread) => {
                      const exiting = exitingById.has(thread.id)
                      const busy = !exiting && busyThreadIds[thread.id] === true
                      const displayTitle = archivedThreadDisplayTitle(thread, workAssistantLabel)
                      return (
                        <ListExitRow key={thread.id} exiting={exiting}>
                          <div
                            className="flex flex-col gap-3 border-t border-ds-border-muted px-3 py-3 sm:flex-row sm:items-center sm:justify-between"
                          >
                            <button
                              type="button"
                              disabled={exiting}
                              className="min-w-0 text-left"
                              onClick={() => void openThread(thread)}
                            >
                              <div className="truncate text-[14px] font-semibold text-ds-ink">
                                {displayTitle || t('archivesUntitled')}
                              </div>
                              <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[12px] text-ds-faint">
                                <span>{formatRelativeTime(thread.updatedAt, locale)}</span>
                                <span>·</span>
                                <span className="truncate">{thread.model || 'auto'}</span>
                              </div>
                              {thread.preview ? (
                                <div className="mt-1 line-clamp-2 text-[12px] leading-5 text-ds-muted">
                                  {thread.preview}
                                </div>
                              ) : null}
                            </button>
                            <div className="flex shrink-0 items-center gap-1.5 self-end sm:self-auto">
                              <button className={settingsButtonClass()}
                                type="button"
                                disabled={exiting || busy || !runtimeReady}
                                onClick={() => void restoreThread(thread.id)}
                              >
                                <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.8} />
                                {t('archivesRestore')}
                              </button>
                              <button
                                type="button"
                                disabled={exiting || busy || !runtimeReady}
                                onClick={() => void removeThread(thread)}
                                aria-label={t('archivesDelete')}
                                title={t('archivesDelete')}
                                className={settingsButtonClass({ variant: 'danger-ghost', size: 'icon' })}
                              >
                                <Trash2 className="h-3.5 w-3.5" strokeWidth={1.8} />
                              </button>
                            </div>
                          </div>
                        </ListExitRow>
                      )
                    })}
                  </div>
                ))}
              </div>
            )}

            <p className="text-[12px] leading-5 text-ds-faint">
              {tCommon('sidebarThreadRestore')} / {tCommon('sidebarThreadDelete')}
            </p>
          </div>
        }
      />
    </SettingsCard>
  )
}
