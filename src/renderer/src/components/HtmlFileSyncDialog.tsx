import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import type { HtmlSyncApi, HtmlSyncPreparation, HtmlSyncSelection, HtmlSyncStatus, HtmlSyncTarget } from '@shared/html-file-sync'

const targetKey = (target: HtmlSyncTarget) => `${target.transport}:${target.grantId}`
const button = 'rounded-lg border border-ds-border px-3 py-2 text-sm font-medium disabled:opacity-50'
const errorKeys = {
  FILE_NOT_ALLOWED: 'htmlSyncNotShared', NOT_FOUND: 'htmlSyncNotShared', HTML_FILE_LIMIT: 'htmlSyncTooLarge',
  FILE_CHANGED: 'htmlSyncFileChanged', HTML_RESOURCES_MISSING: 'htmlSyncMissing', HTML_SYNC_QUEUE_FULL: 'htmlSyncQueueFull',
  AUTHORIZATION_REQUIRED: 'htmlSyncGrantChanged', AUTHORIZATION_CHANGED: 'htmlSyncGrantChanged',
  UNSUPPORTED_OPERATION: 'htmlSyncUnavailable'
} as const

export function HtmlFileSyncDialog({ api, selection, onClose }: { api: HtmlSyncApi; selection: HtmlSyncSelection; onClose: () => void }) {
  const { t } = useTranslation('common'), dialog = useRef<HTMLDialogElement>(null), title = useId(), selector = useId()
  const [targets, setTargets] = useState<HtmlSyncTarget[]>(), [chosen, setChosen] = useState(''), [retry, setRetry] = useState(0)
  const [prepared, setPrepared] = useState<HtmlSyncPreparation>(), [offer, setOffer] = useState<{ offerId: string; status: HtmlSyncStatus }>()
  const [loading, setLoading] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const action = useRef<symbol | undefined>(undefined)
  const target = targets?.find(row => targetKey(row) === chosen)
  const { root, path } = selection, manifest = prepared?.manifest
  const problem = (failure: unknown) => {
    const message = failure instanceof Error ? failure.message : ''
    const code = Object.keys(errorKeys).find(key => message.endsWith(key)) as keyof typeof errorKeys | undefined
    return code ? errorKeys[code] : 'htmlSyncUnavailable'
  }
  useEffect(() => {
    const element = dialog.current
    const previouslyFocused = document.activeElement
    element?.showModal()
    return () => {
      action.current = undefined
      element?.close()
      if (previouslyFocused instanceof HTMLElement && previouslyFocused.isConnected) previouslyFocused.focus()
    }
  }, [])
  useEffect(() => {
    let active = true
    setTargets(undefined); setChosen(''); setError('')
    void api.targets().then(rows => {
      if (active) { setTargets(rows); setChosen(rows.length === 1 ? targetKey(rows[0]!) : '') }
    }, failure => { if (active) { setError(problem(failure)); setTargets([]) } })
    return () => { active = false }
  }, [api, retry])
  useEffect(() => {
    setPrepared(undefined); setOffer(undefined)
    if (!target) { setLoading(false); return }
    setError(''); setLoading(true)
    let active = true
    void api.prepare(target, { root, path }).then(next => {
      if (active) { setPrepared(next); setOffer(next.offer); setLoading(false) }
    }, failure => { if (active) { setError(problem(failure)); setLoading(false) } })
    return () => { active = false }
  }, [api, root, path, target])
  const pending = offer?.status === 'pending' ? offer.offerId : undefined
  useEffect(() => {
    if (!target || !pending || busy) return
    let active = true
    let timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      try {
        const next = await api.status(target, pending)
        if (!active) return
        setOffer({ offerId: pending, status: next.status }); setError('')
        if (next.status !== 'pending') return
      } catch (failure) { if (active) setError(problem(failure)) }
      if (active) timer = setTimeout(() => void poll(), 3000)
    }
    timer = setTimeout(() => void poll(), 1000)
    return () => { active = false; clearTimeout(timer) }
  }, [api, target, pending, busy])
  async function change(mode: 'send' | 'cancel') {
    if (!target || !manifest || action.current || (mode === 'send' && (manifest.missing.length || pending)) || (mode === 'cancel' && !pending)) return
    const token = Symbol(); action.current = token
    setBusy(true); setError('')
    try {
      // Invoke before the first await so preload can verify the user's real click.
      if (mode === 'send') {
        const { offerId } = await api.send(target, { root, path }, manifest.version)
        if (action.current === token) setOffer({ offerId, status: 'pending' })
      } else {
        const { status } = await api.cancel(target, pending!)
        if (action.current === token) setOffer({ offerId: pending!, status })
      }
    } catch (failure) { if (action.current === token) setError(problem(failure)) }
    finally { if (action.current === token) { action.current = undefined; setBusy(false) } }
  }
  const bytes = manifest ? [manifest.entry, ...manifest.resources].reduce((total, row) => total + row.size, 0) : 0
  return createPortal(<dialog ref={dialog} aria-labelledby={title}
    onCancel={event => { event.preventDefault(); onClose() }}
    className="m-auto max-h-[calc(100vh-48px)] w-[min(520px,calc(100vw-48px))] overflow-auto rounded-2xl border border-ds-border bg-ds-card p-0 text-ds-ink shadow-xl backdrop:bg-black/30">
    <section className="space-y-4 p-5">
      <h2 id={title} className="text-base font-semibold">{t('htmlSyncTitle')}</h2>
      <p className="text-sm text-ds-muted">{t('htmlSyncIntro')}</p>
      {!targets || loading ? <p role="status" className="text-sm text-ds-muted">{t('htmlSyncLoading')}</p> : null}
      {targets?.length ? <label htmlFor={selector} className="flex flex-col gap-1.5 text-sm">
        {t('htmlSyncTarget')}
        <select id={selector} value={chosen} disabled={busy} onChange={event => {
          setPrepared(undefined); setOffer(undefined); setChosen(event.target.value)
        }} className="w-full rounded-lg border border-ds-border bg-ds-card p-2">
          <option value="">{t('htmlSyncChoose')}</option>
          {targets.map(row => <option key={targetKey(row)} value={targetKey(row)}>{row.name} · {t(row.transport === 'direct' ? 'htmlSyncDirect' : 'htmlSyncRelay')}</option>)}
        </select>
      </label> : targets && !error ? <p className="text-sm text-ds-muted">{t('htmlSyncNoPhone')}</p> : null}
      {manifest ? <div className="space-y-2 rounded-xl border border-ds-border p-3 text-sm">
        <p className="break-all font-medium">{manifest.name}</p>
        <p className="text-ds-muted">{t('htmlSyncSize', { size: Math.max(1, Math.ceil(bytes / 1024)), resources: manifest.resources.length })}</p>
        {manifest.resources.length > 0 ? <ul className="max-h-28 space-y-1 overflow-auto text-xs text-ds-muted">
          {manifest.resources.map(member => <li key={member.path} className="break-all">{member.path}</li>)}
        </ul> : null}
        {manifest.missing.length > 0 ? <p role="status" className="break-all text-ds-status-warning">{t('htmlSyncMissing')} {manifest.missing.join(', ')}</p> : null}
      </div> : null}
      {offer ? <p role="status" className="text-sm">{t(offer.status === 'pending' ? 'htmlSyncWaiting' : offer.status === 'saved' ? 'htmlSyncSaved' : 'htmlSyncCancelled')}</p> : null}
      {error ? <p role="alert" className="text-sm text-ds-status-warning">{t(error)}</p> : null}
      <footer className="flex flex-wrap justify-end gap-2">
        <button type="button" className={button} onClick={onClose}>{t('htmlSyncClose')}</button>
        {pending ? <button type="button" className={button} disabled={busy} onClick={() => void change('cancel')}>{t('htmlSyncCancel')}</button>
          : manifest && !manifest.missing.length && !error ? <button type="button" className={button} disabled={busy} onClick={() => void change('send')}>
            {t(offer?.status === 'saved' ? 'htmlSyncSendAgain' : 'htmlSyncSend')}
          </button> : targets && (!targets.length || error) ? <button type="button" className={button} disabled={busy} onClick={() => setRetry(count => count + 1)}>{t('htmlSyncRetry')}</button> : null}
      </footer>
    </section>
  </dialog>, document.body)
}
