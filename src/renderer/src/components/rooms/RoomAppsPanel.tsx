import { useEffect, useRef, useState } from 'react'
import { Check, PlugZap, X } from 'lucide-react'
import { KubaiRefresh as RefreshCw } from '../icons/kubai-main-icons'
import { useTranslation } from 'react-i18next'
import { addRoomApp, authorizeRoomApp, listRoomApps, type RoomAppInventory } from './room-apps-client'
import { XGrokConnectionCard } from '../XGrokConnectionCard'

export function RoomAppsPanel({ onClose, onOpenPlugins, showX }: { onClose: () => void; onOpenPlugins: () => void; showX?: boolean }) {
  const { t } = useTranslation('common')
  const panel = useRef<HTMLElement>(null)
  const [inventory, setInventory] = useState<RoomAppInventory | null>(null)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [id, setId] = useState('')
  const [url, setUrl] = useState('')

  const refresh = async () => {
    setError('')
    try { setInventory(await listRoomApps()) }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
  }
  useEffect(() => { void refresh() }, [])
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    panel.current?.querySelector<HTMLButtonElement>('button')?.focus()
    return () => { if (previous?.isConnected) previous.focus() }
  }, [])
  const act = async (key: string, action: () => Promise<void>) => {
    if (busy) return
    setBusy(key); setError('')
    try { await action(); await refresh() }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { setBusy('') }
  }
  const installed = new Set(inventory?.servers.map((server) => server.id))
  return <div className="absolute inset-0 z-[60] flex justify-end bg-black/25" onMouseDown={(event) => {
    if (event.target === event.currentTarget) onClose()
  }}>
    <aside ref={panel} role="dialog" aria-modal="true" aria-label={t('roomsAppsTitle')}
      className="flex h-full w-[min(440px,100%)] flex-col border-l border-ds-border bg-ds-main shadow-xl"
      onKeyDown={(event) => {
        if (event.key === 'Escape') { event.stopPropagation(); onClose() }
        if (event.key !== 'Tab') return
        const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), a[href]'))
        const first = controls[0], last = controls.at(-1)
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus() }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus() }
      }}>
      <header className="flex items-center gap-3 border-b border-ds-border p-4">
        <PlugZap size={19} className="text-ds-muted" />
        <h2 className="min-w-0 flex-1 text-base font-semibold text-ds-ink">{t('roomsAppsTitle')}</h2>
        <button className="rooms-icon-button" aria-label={t('roomsRefresh')} disabled={!!busy} onClick={() => void refresh()}><RefreshCw size={17} /></button>
        <button className="rooms-icon-button" aria-label={t('roomsClose')} onClick={onClose}><X size={19} /></button>
      </header>
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-4 text-sm">
        <p className="text-ds-muted">{t('roomsAppsIntro')}</p>
        {showX ? <XGrokConnectionCard /> : null}
        <section className="space-y-2">
          <h3 className="font-semibold text-ds-ink">{t('roomsAppsConfigured')}</h3>
          {!inventory && !error ? <p className="text-ds-muted">{t('roomsLoading')}</p> : null}
          {inventory && !inventory.servers.length ? <p className="text-ds-muted">{t('roomsAppsEmpty')}</p> : null}
          {inventory?.servers.map((server) => {
            const status = inventory.statuses[server.id] ?? (server.enabled ? 'not_connected' : 'disabled')
            const authorized = inventory.oauth[server.id] === 'authorized'
            const connected = status === 'connected'
            const needsAuth = status === 'authorization_required'
            return <article key={server.id} className={`space-y-2 rounded-xl border p-3.5 transition-colors ${connected ? 'border-emerald-500/30 bg-emerald-500/[0.03]' : needsAuth ? 'border-amber-500/35 bg-amber-500/[0.04]' : 'border-ds-border'}`}>
              <div className="flex items-center gap-2.5">
                <span className={`h-2 w-2 shrink-0 rounded-full ${connected ? 'bg-emerald-500' : needsAuth ? 'bg-amber-500' : 'bg-ds-faint'}`} aria-hidden="true" />
                <strong className="min-w-0 flex-1 truncate text-ds-ink">{server.id}</strong>
                <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${connected ? 'bg-emerald-500/10 text-emerald-600' : needsAuth ? 'bg-amber-500/12 text-amber-600' : 'bg-ds-hover text-ds-muted'}`}>
                  {connected ? <><Check size={11} className="inline mr-0.5" />{t('pluginMcpRuntimeConnected')}</>
                    : needsAuth ? t('roomsAppsAuthRequired')
                      : status === 'disabled' ? t('pluginMcpRuntimeDisabled')
                        : status === 'reconnecting' ? t('roomsLoading')
                          : status === 'not_connected' ? t('roomsAppsNotConnected')
                            : t('pluginMcpRuntimeError')}
                </span>
              </div>
              <p className="break-all pl-4 text-xs text-ds-muted">{server.target}</p>
              {server.enabled && server.oauth && !connected ? <div className="flex gap-2 pl-4">
                <button className="rounded-lg bg-ds-hover px-3 py-1.5 text-xs font-medium text-ds-ink hover:bg-ds-border/40" disabled={!!busy}
                  onClick={() => void act(server.id, () => authorizeRoomApp(server.id))}>{busy === server.id ? t('roomsLoading') : t(authorized ? 'roomsAppsReconnect' : 'roomsAppsAuthorize')}</button>
              </div> : null}
            </article>
          })}
        </section>
        <details className="rounded-xl border border-ds-border p-3">
          <summary className="cursor-pointer font-semibold text-ds-ink">{t('roomsAppsCustom')}</summary>
          <div className="mt-3 space-y-2">
            <input className="w-full rounded-lg border border-ds-border bg-ds-main p-2 text-ds-ink" aria-label={t('roomsAppsId')} placeholder={t('roomsAppsId')} value={id} onChange={(event) => setId(event.target.value)} />
            <input className="w-full rounded-lg border border-ds-border bg-ds-main p-2 text-ds-ink" aria-label={t('roomsAppsUrl')} placeholder="https://example.com/mcp" value={url} onChange={(event) => setUrl(event.target.value)} />
            <button className="rounded-lg bg-ds-hover px-3 py-2 text-xs text-ds-ink" disabled={!!busy || !inventory || !id.trim() || !url.trim()}
              onClick={() => {
                if (installed.has(id.trim())) { setError(t('roomsAppsIdExists')); return }
                void act(id, async () => { await addRoomApp(id.trim(), url.trim()); setId(''); setUrl('') })
              }}>{t('pluginOAuthInstall')}</button>
          </div>
        </details>
        <button className="text-xs text-ds-muted underline" onClick={onOpenPlugins}>{t('roomsAppsOpenPlugins')}</button>
        {error ? <p role="alert" className="break-words text-xs text-red-500">{error}</p> : null}
      </div>
    </aside>
  </div>
}
