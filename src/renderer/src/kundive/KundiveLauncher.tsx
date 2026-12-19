import { useEffect, useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { LoaderCircle } from 'lucide-react'
import type { AppSettingsV1 } from '@shared/app-settings'
import type { KundiveLauncherState } from '@shared/kundive'
import { rendererRuntimeClient } from '../agent/runtime-client'
import { SidebarIconButton } from '../components/sidebar/SidebarPrimitives'
import { SETTINGS_CHANGED_EVENT } from '../lib/keyboard-shortcut-settings'
import { useChatStore } from '../store/chat-store'
import { useToastStore } from '../toast/toast-store'
import { KundiveIcon } from './KundiveIcon'
import { localKundivePlatform } from './platform'

const closed: KundiveLauncherState = { phase: 'idle', visible: false }
const toastId = 'kundive-open'

export function KundiveLauncher(): ReactElement | null {
  const api = localKundivePlatform() ? window.kundiveLauncher : undefined
  const [enabled, setEnabled] = useState(false)
  const [{ phase, visible }, setPanel] = useState(closed)
  const [opening, setOpening] = useState(false)
  const pending = useRef<symbol | null>(null)
  const { t } = useTranslation('settings')

  useEffect(() => {
    if (!api) return
    let initial = true
    const apply = (settings: AppSettingsV1): void => {
      const enabled = settings.agents?.kun?.lab?.kundive?.enabled !== false
      setEnabled(enabled)
      if (!enabled) {
        setPanel(closed)
        setOpening(false)
      }
    }
    const changed = (event: Event): void => {
      const settings = (event as CustomEvent<AppSettingsV1>).detail
      if (!settings) return
      initial = false
      apply(settings)
    }
    window.addEventListener(SETTINGS_CHANGED_EVENT, changed)
    void rendererRuntimeClient.getSettings().then((settings) => {
      if (initial) apply(settings)
    }).catch(() => undefined)
    return () => {
      initial = false
      window.removeEventListener(SETTINGS_CHANGED_EVENT, changed)
    }
  }, [api])

  useEffect(() => {
    if (!api || !enabled) return
    const offState = api.onState(state => setPanel(state))
    const offSettings = api.onSettings((section) => useChatStore.getState().openSettings(section))
    return () => {
      pending.current = null
      useToastStore.getState().dismiss(toastId)
      offState()
      offSettings()
    }
  }, [api, enabled])

  async function open(): Promise<void> {
    if (!api || !enabled || pending.current) return
    const attempt = Symbol()
    pending.current = attempt
    setOpening(true)
    useToastStore.getState().dismiss(toastId)
    try {
      await api.open()
    } catch {
      if (pending.current !== attempt) return
      useToastStore.getState().publish({
        id: toastId, tone: 'error', title: t('kundiveOpenFailed'),
        actions: [{ label: t('common:appSurfaceRetry'), run: () => { void open() } }]
      })
    } finally {
      if (pending.current === attempt) {
        pending.current = null
        setOpening(false)
      }
    }
  }

  if (!api || !enabled) return null
  const status = opening ? t('loading') : phase === 'idle' ? '' : t(`kundivePhase_${phase}`)
  const title = status ? `${t('labKundiveTitle')} · ${status}` : t('labKundiveTitle')
  return (
    <SidebarIconButton className="kundive-launcher" title={title} active={visible || opening}
      disabled={opening} onClick={() => { void open() }}>
      {opening ? <LoaderCircle className="h-4 w-4 motion-safe:animate-spin" aria-hidden />
        : <KundiveIcon className="h-4 w-4" strokeWidth={1.75} aria-hidden />}
    </SidebarIconButton>
  )
}
