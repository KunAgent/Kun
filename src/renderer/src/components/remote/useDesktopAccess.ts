import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { DesktopAccessStatus } from '@shared/remote-desktop'
import type { MobileLink } from './useMobileLink'

export function useDesktopAccess(link: MobileLink) {
  const { t } = useTranslation('common')
  const api = link.api
  const owner = link.signedIn ? link.account.state.user?.id : undefined
  const [value, setValue] = useState<DesktopAccessStatus>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const generation = useRef(0)
  const sequence = useRef(0)
  const pending = useRef(false)
  const invalidate = useCallback(() => { ++generation.current; ++sequence.current }, [])
  const refresh = useCallback(async () => {
    if (!api?.desktopStatus || !owner || pending.current) return
    const current = generation.current, request = ++sequence.current
    try {
      const next = await api.desktopStatus()
      if (current === generation.current && request === sequence.current) { setValue(next); setError('') }
    } catch {
      if (current === generation.current && request === sequence.current) setError(t('remoteCompact.desktopReadError'))
    }
  }, [api, owner, t])
  useEffect(() => {
    invalidate(); pending.current = false
    setValue(undefined); setError(''); setBusy(false)
    if (!owner) return
    const onFocus = () => void refresh()
    const onVisible = () => { if (document.visibilityState === 'visible') void refresh() }
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onVisible)
    const timer = setInterval(() => void refresh(), 5000)
    return () => {
      invalidate(); clearInterval(timer)
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [owner, refresh, invalidate])
  useEffect(() => { void refresh() }, [link.enabled, link.state?.desktopAccess, link.state?.computerAccess, refresh])

  async function action(run: () => Promise<DesktopAccessStatus | void>) {
    if (pending.current) return
    pending.current = true
    const current = generation.current
    ++sequence.current
    setBusy(true); setError('')
    try {
      const next = await run()
      if (current === generation.current) {
        pending.current = false
        if (next) setValue(next)
        else await refresh()
      }
    } catch {
      if (current === generation.current) setError(t('remoteCompact.desktopActionError'))
    } finally { if (current === generation.current) { pending.current = false; setBusy(false) } }
  }
  function permission(kind: 'screenRecording' | 'accessibility') {
    void action(async () => { await window.kunGui.requestComputerUsePermission(kind) })
  }
  function setVirtual(allowVirtual: boolean) {
    if (!api?.desktopConfigure || !value?.virtualSupported || !link.state?.desktopAccess || !link.enabled) return
    const displayTokens = value.displays.filter(d => d.allowed).map(d => d.token)
    void action(() => api.desktopConfigure!({ enabled: allowVirtual || displayTokens.length > 0, displayTokens, allowVirtual,
      ...(value.unlockSupported ? { allowUnlock: value.unlockEnabled !== false } : {}) }))
  }
  function setUnlock(allowUnlock: boolean) {
    if (!api?.desktopConfigure || !value?.unlockSupported || !link.state?.desktopAccess || !link.enabled) return
    const displayTokens = value.displays.filter(d => d.allowed).map(d => d.token)
    const allowVirtual = value.virtualSupported ? value.virtualEnabled === true : undefined
    void action(() => api.desktopConfigure!({ enabled: Boolean(allowVirtual) || displayTokens.length > 0, displayTokens,
      ...(allowVirtual !== undefined ? { allowVirtual } : {}), allowUnlock }))
  }
  return {
    value, error, busy, refresh, permission, setVirtual, setUnlock,
    setWindowOnly(windowOnly: boolean) {
      if (!api?.desktopConfigure || !value?.enabled || value.windowOnly === undefined || !link.enabled || !link.state?.desktopAccess) return
      void action(() => api.desktopConfigure!({ enabled: true, displayTokens: [], windowOnly }))
    },
    setPhoneMicrophone(allowPhoneMicrophone: boolean) {
      if (!api?.desktopConfigure || !value?.enabled || !value.microphoneSupported || !link.enabled || !link.state?.desktopAccess) return
      if (allowPhoneMicrophone && !link.mobileAllowed) return
      const displayTokens = value.displays.filter(d => d.allowed).map(d => d.token)
      void action(() => api.desktopConfigure!({ enabled: true, displayTokens, allowPhoneMicrophone }))
    },
    stop: () => api?.desktopStop && void action(() => api.desktopStop!())
  }
}
export type DesktopAccess = ReturnType<typeof useDesktopAccess>
