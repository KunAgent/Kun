import { useState, type MouseEvent, type RefObject } from 'react'
import { KeyRound, Loader2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { DevPreviewCookieResult } from '@shared/dev-preview-cookies'
import { useToastStore } from '../toast/toast-store'
import { iconButtonClass } from './dev-browser-support'
import type { DevWebviewTag } from './dev-browser-types'

type Props = {
  url: string | null
  loading: boolean
  webview: RefObject<DevWebviewTag | null>
  closeMenus: () => void
}

export function DevBrowserCookieButton({ url, loading, webview, closeMenus }: Props) {
  const { t } = useTranslation('common')
  const [pending, setPending] = useState(false)
  const site = url?.startsWith('https://') ? new URL(url) : null
  const supported = site && site.hostname.includes('.') && !site.hostname.endsWith('.') &&
    !/^[\d.]+$/.test(site.hostname)
  const label = t('previewCookieMenu')
  const title = !supported ? t('previewCookieHttps') : t('previewCookieForSite', { host: site.hostname })

  const open = async (event: MouseEvent<HTMLButtonElement>) => {
    const guest = webview.current
    if (!guest || pending || !supported || loading) return
    const { left, bottom } = event.currentTarget.getBoundingClientRect()
    closeMenus()
    setPending(true)
    let result: DevPreviewCookieResult
    try {
      result = await window.kunGui.openDevPreviewCookieMenu({
        guestWebContentsId: guest.getWebContentsId(), origin: site.origin,
        x: Math.max(0, Math.round(left)), y: Math.max(0, Math.round(bottom + 4))
      })
    } catch {
      result = { status: 'failed' }
    } finally {
      setPending(false)
    }
    if (result.status === 'cancelled' || webview.current !== guest) return
    const total = 'count' in result ? result.count : undefined
    const informational = result.status === 'empty' || result.status === 'changed'
    useToastStore.getState().publish({
      id: 'dev-preview-cookies',
      tone: total !== undefined ? 'success' : informational ? 'info' : 'error',
      title: t('previewCookies.' + result.status, { host: site.hostname, total })
    })
  }

  return (
    <button type="button" className={iconButtonClass(pending)}
      aria-label={label} title={title} aria-haspopup="menu" aria-busy={pending}
      disabled={!supported || loading || pending} onClick={open}>
      {pending ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" /> :
        <KeyRound className="h-4 w-4" strokeWidth={1.8} />}
    </button>
  )
}
