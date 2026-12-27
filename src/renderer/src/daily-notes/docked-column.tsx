import { lazy, Suspense, useEffect, useMemo, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { useTranslation } from 'react-i18next'
import type { AppLocale } from '@shared/app-locales'
import type { DailyNotesApi } from '@shared/daily-notes'
import {
  closeDockedDailyNotes,
  getDailyNotesInProcessHandlers,
  popoutDockedDailyNotes,
  setDailyNotesDockWidth,
  subscribeDockedDailyNoteSummaries,
  useDailyNotesDockState
} from './dock-state'
import './notes.css'
import './attachments.css'

// The docked column is part of the workbench shell, but the notes view carries
// the CodeMirror editor stack; it loads once the dock is actually opened.
const DailyNotesView = lazy(() =>
  import('./view').then((module) => ({ default: module.DailyNotesView }))
)

function currentWorkbenchTheme(): 'dark' | 'light' {
  if (typeof document === 'undefined') return 'light'
  return document.documentElement.classList.contains('dark') ||
    document.documentElement.dataset.theme === 'dark'
    ? 'dark'
    : 'light'
}

export function DailyNotesDockedColumn() {
  const dock = useDailyNotesDockState()
  const { t, i18n } = useTranslation('common')
  const [theme, setTheme] = useState<'dark' | 'light'>(currentWorkbenchTheme)

  const bridge = typeof window !== 'undefined' && !window.kunGui?.isRemoteWeb
    ? window.kunGui?.dailyNotes
    : undefined

  useEffect(() => {
    if (!dock.open || typeof document === 'undefined') return
    setTheme(currentWorkbenchTheme())
    const observer = new MutationObserver(() => setTheme(currentWorkbenchTheme()))
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme'] })
    return () => observer.disconnect()
  }, [dock.open])

  const locale = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').split('-')[0] as AppLocale

  const api = useMemo<DailyNotesApi | null>(() => {
    if (!bridge) return null
    return {
      attachments: bridge.attachments,
      organization: bridge.organization,
      didaSync: bridge.didaSync,
      cloudStatus: bridge.cloudStatus, configureCloud: bridge.configureCloud, onCloudScopeChanged: bridge.onCloudScopeChanged,
      context: async () => ({
        locale,
        theme,
        pinned: false,
        canPin: false
      }),
      listDays: scope => bridge.listDays(scope),
      read: (day,scope) => bridge.read(day,scope),
      save: (day, markdown, expectedRevision,scope) => bridge.save(day, markdown, expectedRevision,scope),
      moveTask: bridge.moveTask,
      setPinned: async () => false,
      onCloseRequest: () => () => undefined,
      rollover: (fromDay, toDay,scope) => bridge.rollover(fromDay, toDay,scope),
      sendToKun: async request => {
        const handlers = getDailyNotesInProcessHandlers()
        return handlers ? handlers.sendToKun(request) : { ok: false, error: 'Workbench unavailable' }
      },
      startThread: async request => {
        const handlers = getDailyNotesInProcessHandlers()
        return handlers ? handlers.startThread(request) : { ok: false, error: 'Workbench unavailable' }
      },
      listTargets: async () => {
        const handlers = getDailyNotesInProcessHandlers()
        return handlers ? handlers.listTargets() : { activeWorkspaceRoot: '', projects: [], threads: [] }
      },
      openLink: async url => {
        const handlers = getDailyNotesInProcessHandlers()
        return handlers ? handlers.openLink(url) : false
      },
      watchLinks: async urls => {
        const handlers = getDailyNotesInProcessHandlers()
        return handlers ? handlers.watchLinks(urls) : {}
      },
      onExternalChange: listener => bridge.onExternalChange(listener),
      onLinkSummaries: listener => subscribeDockedDailyNoteSummaries(listener)
    }
  }, [bridge, locale, theme])

  if (!dock.open || !api) return null

  const beginResize = (event: ReactPointerEvent<HTMLDivElement>): void => {
    event.preventDefault()
    const startX = event.clientX
    const startWidth = dock.width
    const onMove = (moveEvent: PointerEvent): void => {
      setDailyNotesDockWidth(startWidth + (moveEvent.clientX - startX))
    }
    const onUp = (): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  return (
    <aside
      id="daily-notes-dock"
      aria-label={t('dailyNotes.title')}
      className="note-docked-shell ds-no-drag"
      data-theme={theme}
      style={{ width: `${dock.width}px` }}
    >
      <Suspense fallback={<div className="h-full w-full" aria-hidden />}>
        <DailyNotesView
          key={locale}
          api={api}
          surface="docked"
          targetDay={dock.targetDay}
          targetViewMode={dock.targetViewMode}
          focusNonce={dock.focusNonce}
          onPopout={() => void popoutDockedDailyNotes()}
          onCloseDocked={closeDockedDailyNotes}
        />
      </Suspense>
      <div
        role="separator"
        aria-orientation="vertical"
        className="note-dock-resizer"
        onPointerDown={beginResize}
      />
    </aside>
  )
}
