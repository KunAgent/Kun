import { useEffect, useRef, useState, type ReactElement } from 'react'
import { AlertCircle, Loader2, LogIn, Plus, RotateCw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { AdeHarnessRow } from '@shared/ade-harnesses'
import type { AppSettingsV1, KunHarnessSettingsV1 } from '@shared/app-settings'
import { getKunRuntimeSettings } from '@shared/app-settings-kun-defaults'
import { harnessProfileEnabled, harnessProfileReady } from '@shared/harness-enablement'
import { rendererRuntimeClient } from '../../agent/runtime-client'
import { SETTINGS_CHANGED_EVENT } from '../../lib/keyboard-shortcut-settings'
import { harnessRowAvailable, useHarnessStore } from '../../store/harness-store'
import { rescanLocalAgents } from '../../store/local-agent-discovery'
import { saveConnection, systemLogin } from '../ade/local-agent-connection'
import { useAgentEnablement } from '../ade/use-agent-enablement'
import { AgentIcon } from '../agent-icon'
import { onboardingAgentStatus } from '../onboarding/onboarding-agents'
import type { ComposerAgentModeControls } from './FloatingComposerAgentModePicker'

type Props = {
  controls: ComposerAgentModeControls
  rail?: boolean
  onReady: (row: AdeHarnessRow) => void
  onClose: () => void
}

function LocalAgent({ row, settings, controls, rail, onReady, onClose, busy, run }: Props & {
  row: AdeHarnessRow
  settings: KunHarnessSettingsV1
  busy: boolean
  run: (operation: () => Promise<void>) => void
}): ReactElement | null {
  const { t } = useTranslation('common')
  const { id, displayName } = row.definition
  const [result, setResult] = useState<'pending' | 'notReady' | null>(null)
  const gate = useAgentEnablement({ row, settings, patch: (_patch, signal) => saveConnection(row, settings, signal),
    onCommitted: () => setResult('pending') })
  const loading = useHarnessStore((state) => state.rowsLoading)
  const available = harnessRowAvailable(row)
  const status = onboardingAgentStatus(row, settings)
  const login = status === 'login'
  // The gate finishes against the runtime store. Wait for the picker's own
  // filtered rows and current workspace callbacks, not those from click time.
  useEffect(() => {
    if (result !== 'pending' || loading) return
    const ready = controls.rows.find((entry) => entry.definition.id === id)
    // Never carry an earlier click into a later rescan or account change.
    setResult(available ? null : 'notReady')
    if (available && ready && systemLogin(ready, settings) && harnessProfileEnabled(settings, gate.profile) &&
      harnessProfileReady(ready, gate.profile)) onReady(ready)
  }, [available, result, loading, controls.rows, gate.profile, id, onReady, settings])

  if (available || (status !== 'ready' && !login)) return null
  const checking = gate.checking || result === 'pending'
  const errorKey = gate.error || (result === 'notReady' ? 'composerLocalAgents.notReady' : '')
  const error = !login && !checking && errorKey ? t(errorKey) : ''
  const action = checking ? t(`agentEnablement.phases.${gate.phase}`) : login ? t('composerLocalAgents.login')
    : error ? t('composerLocalAgents.retry') : t(rail ? 'composerLocalAgents.browse' : 'composerLocalAgents.connect')
  const label = [displayName, action, error].filter(Boolean).join(' · ')
  const Badge = checking ? Loader2 : login ? LogIn : error ? AlertCircle : Plus
  return (
    <button type="button" role="menuitem" tabIndex={rail ? 0 : -1} data-composer-local-agent={id}
      aria-label={label} title={label} disabled={busy || checking} aria-busy={checking}
      onClick={() => {
        if (login) { onClose(); controls.onManage(id); return }
        setResult(null)
        run(gate.enable)
      }}
      className={rail ? 'ds-composer-agent-rail-item' : 'flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left hover:bg-ds-hover disabled:opacity-60'}>
      <AgentIcon harnessId={id} size={rail ? 18 : 16} className="shrink-0" />
      {!rail ? <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{displayName}</span>
        <span className="block text-[11px] leading-4 text-ds-muted" role="status">{error || action}</span>
      </span> : null}
      <Badge aria-hidden size={rail ? 13 : 14} className={`shrink-0 ${rail ? 'absolute bottom-0.5 right-0.5 rounded-full bg-ds-card' : ''} ${checking ? 'animate-spin' : ''} ${error ? 'text-red-500' : 'text-accent'}`} />
      {error && !rail ? <span className="text-[11px] text-accent">{action}</span> : null}
    </button>
  )
}

export function ComposerLocalAgents(props: Props): ReactElement | null {
  if (!props.controls.discoverLocalAgents || typeof window === 'undefined' || !window.kunGui?.runtimeRequest || window.kunGui.isRemoteWeb) return null
  return <LocalCatalog {...props} />
}

function LocalCatalog(props: Props): ReactElement {
  const { t } = useTranslation('common')
  const rows = useHarnessStore((state) => state.rows)
  const rowsError = useHarnessStore((state) => state.rowsError)
  const loading = useHarnessStore((state) => state.rowsLoading)
  const [settings, setSettings] = useState<KunHarnessSettingsV1>()
  const [failed, setFailed] = useState(false)
  const [scanning, setScanning] = useState(false)
  const [busy, setBusy] = useState(false)
  const locked = useRef(false)
  const revision = useRef(0)
  const read = async (scan: boolean): Promise<void> => {
    const request = ++revision.current
    try {
      const app = await rendererRuntimeClient.getSettings({ forceRefresh: true })
      if (request !== revision.current) return
      const latest = getKunRuntimeSettings(app).harnesses
      setSettings(latest)
      if (scan) await rescanLocalAgents(useHarnessStore.getState().rows.filter((row) => systemLogin(row, latest)), latest.disabledIds)
      setFailed(false)
    } catch {
      if (request === revision.current) setFailed(true)
    }
  }
  useEffect(() => {
    const invalidate = (): void => { revision.current++ }
    const changed = (event: Event): void => {
      const app = (event as CustomEvent<AppSettingsV1>).detail
      if (!app) return
      invalidate()
      setSettings(getKunRuntimeSettings(app).harnesses)
      setFailed(false)
    }
    window.addEventListener(SETTINGS_CHANGED_EVENT, changed)
    void read(false)
    return () => { invalidate(); window.removeEventListener(SETTINGS_CHANGED_EVENT, changed) }
  }, [])
  const run = (operation: () => Promise<void>): void => {
    if (locked.current) return
    locked.current = true
    setBusy(true)
    void operation().finally(() => { locked.current = false; setBusy(false) })
  }
  const refresh = t(failed || rowsError ? 'composerLocalAgents.scanFailed' : 'composerLocalAgents.refresh')
  const button = (
    <button type="button" role="menuitem" tabIndex={props.rail ? 0 : -1} data-composer-local-refresh title={refresh} aria-label={refresh}
      className={props.rail ? 'ds-composer-agent-rail-item text-ds-muted' : 'flex items-center gap-1 rounded-md px-1.5 py-1 text-ds-muted hover:bg-ds-hover'}
      disabled={busy || loading} onClick={() => run(async () => {
        setScanning(true)
        try { await read(true) } finally { setScanning(false) }
      })}>
      <RotateCw size={14} aria-hidden className={scanning || loading ? 'animate-spin' : failed || rowsError ? 'text-red-500' : ''} />
      {!props.rail && (failed || rowsError) ? refresh : null}
    </button>
  )
  const agents = settings && rows.filter((row) => systemLogin(row, settings)).map((row) => (
    <LocalAgent key={row.definition.id} {...props} row={row} settings={settings} busy={busy} run={run} />
  ))
  if (props.rail) return <><span className="ds-composer-agent-rail-divider" aria-hidden />{agents}{button}</>
  return (
    <div role="group" aria-label={t('composerLocalAgents.title')} className="mt-1 border-t border-ds-border-muted pt-1">
      <div className="flex items-center justify-between px-2.5 text-[11px] font-semibold text-ds-faint">
        {t('composerLocalAgents.title')}{button}
      </div>
      {agents}
    </div>
  )
}
