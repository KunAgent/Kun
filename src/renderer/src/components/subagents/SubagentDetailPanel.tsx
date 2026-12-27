import '../../styles/paired-tabs.css'
import { selectTabByKey } from '../../lib/tab-list-navigation'
import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import {
  type KunRuntimeSettingsPatchV1,
  type KunRuntimeSettingsV1
} from '@shared/app-settings'
import { getKunRuntimeSettings } from '@shared/app-settings-kun-defaults'
import { mergeKunRuntimeSettings } from '@shared/app-settings-kun-merge'
import { rendererRuntimeClient } from '../../agent/runtime-client'
import { emitRendererSettingsChanged } from '../../lib/keyboard-shortcut-settings'
import { SubagentPanelHeader, SubagentSettingsEditor } from './SubagentSettingsEditor'
import { ConversationRuns, useConversationRows } from './ConversationSubagentList'
import { ConversationQueue, ConversationSubagentEmpty } from './ConversationSubagentControls'

type PanelTab = 'run' | 'roles'

type Props = {
  className?: string
  onCollapse: () => void
}

/**
 * Right-panel shell for the shared subagent editor. The editor itself is fully
 * controlled so Settings can reuse the same UI through SettingsView's form and
 * autosave pipeline. This shell owns only the panel-specific loading and
 * immediate persistence behavior.
 */
export function SubagentDetailPanel({ className, onCollapse }: Props): ReactElement {
  const { t } = useTranslation('common')
  const [kun, setKun] = useState<KunRuntimeSettingsV1 | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [tab, setTab] = useState<PanelTab>('run')
  const rows = useConversationRows()
  const runCount = rows.length
  const rolesRef = useRef<HTMLButtonElement>(null)
  const mountedRef = useRef(true)
  const revisionRef = useRef(0)
  const saveQueueRef = useRef<Promise<void>>(Promise.resolve())

  const readRef = useRef(0)
  const load = useCallback(async (recovering = false): Promise<void> => {
    const read = ++readRef.current
    const revision = revisionRef.current
    const current = (): boolean => mountedRef.current && read === readRef.current && revision === revisionRef.current
    try {
      const settings = await rendererRuntimeClient.getSettings({ forceRefresh: true })
      if (!current()) return
      setKun(getKunRuntimeSettings(settings))
      // A successful read restores the persisted snapshot, not the failed write.
      if (!recovering) setError(null)
    } catch (caught) {
      if (!current()) return
      const message = caught instanceof Error ? caught.message : String(caught)
      setError((previous) => recovering && previous ? `${previous} · ${message}` : message)
    }
  }, [])

  useEffect(() => {
    mountedRef.current = true
    void load()
    return () => {
      mountedRef.current = false
    }
  }, [load])

  const persistPatch = useCallback((patch: KunRuntimeSettingsPatchV1): Promise<void> => {
    const revision = ++revisionRef.current
    setKun((current) => current ? mergeKunRuntimeSettings(current, patch) : current)
    setError(null)

    const save = saveQueueRef.current
      .then(async () => {
        const saved = await rendererRuntimeClient.setSettings({ agents: { kun: patch } })
        if (!mountedRef.current) return
        // A newer optimistic patch may already be visible. Only replace it with
        // the normalized server snapshot when this is still the newest save.
        if (revision === revisionRef.current) {
          setKun(getKunRuntimeSettings(saved))
          emitRendererSettingsChanged(saved)
        }
      })
      .catch((caught: unknown) => {
        if (mountedRef.current && revision === revisionRef.current) {
          setError(caught instanceof Error ? caught.message : String(caught))
          void load(true)
        }
        throw caught
      })
    // Only the queue tail recovers. A dialog awaiting this write must keep its draft on rejection.
    saveQueueRef.current = save.catch(() => undefined)
    return save
  }, [load])

  return (
    <div className={`ds-no-drag flex h-full min-h-0 flex-col overflow-hidden bg-ds-sidebar ${className ?? ''}`}>
      <SubagentPanelHeader onCollapse={onCollapse} />
      <div role="tablist" onKeyDown={selectTabByKey} aria-label={t('subagents', 'Subagents')} className="ds-paired-tabs mx-4 mb-3 mt-1 shrink-0 rounded-[10px] bg-ds-card-muted p-[3px]">
        {([
          ['run', t('subagentsPanel.tab.run', 'This chat'), runCount],
          ['roles', t('subagentsPanel.tab.roles', 'Roles'), null]
        ] as const).map(([id, label, count]) => (
          <button
            key={id}
            type="button"
            ref={id === 'roles' ? rolesRef : undefined}
            role="tab"
            aria-selected={tab === id} tabIndex={tab === id ? 0 : -1}
            onClick={() => setTab(id)}
            className={`flex h-[30px] items-center justify-center gap-1.5 rounded-[8px] text-[13px] transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 ${
              tab === id ? 'font-semibold text-ds-ink' : 'font-medium text-ds-muted hover:text-ds-ink'
            }`}
          >
            {label}
            {count ? <span className="font-medium tabular-nums text-ds-muted">{count}</span> : null}
          </button>
        ))}
      </div>
      {tab === 'run' ? (
        <>
          {runCount > 0 ? <ConversationRuns rows={rows} /> : (
            <ConversationSubagentEmpty onRoles={() => {
              setTab('roles')
              rolesRef.current?.focus()
            }} />
          )}
          {kun && <ConversationQueue limit={kun.subagents?.maxParallel} onSave={(maxParallel) => {
            void persistPatch({ subagents: { maxParallel } }).catch(() => undefined)
          }} />}
        </>
      ) : null}
      {error ? (
        <div role="alert" className="mx-3 mt-3 flex items-start gap-2 rounded-lg border border-red-300/70 bg-red-50 px-3 py-2 text-[12px] leading-5 text-red-800 dark:border-red-700/60 dark:bg-red-950/30 dark:text-red-200">
          <span className="min-w-0 flex-1 break-words">{error}</span>
          <button
            type="button"
            onClick={() => void load()}
            className="shrink-0 rounded-md border border-current/25 px-2 py-0.5 font-semibold hover:bg-red-100 dark:hover:bg-red-900/30"
          >
            {t('dispatchIntent.group.retry')}
          </button>
        </div>
      ) : null}
      {tab === 'roles' && kun ? (
        <SubagentSettingsEditor
          kun={kun}
          onPatch={persistPatch}
          variant="panel"
          className="min-h-0 flex-1"
        />
      ) : tab === 'roles' ? (
        <div className="flex flex-1 items-center justify-center text-sm text-ds-muted">{t('loading', 'Loading')}</div>
      ) : null}
    </div>
  )
}
