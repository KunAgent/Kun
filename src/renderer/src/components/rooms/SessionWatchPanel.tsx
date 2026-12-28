import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Plus, RefreshCw } from 'lucide-react'
import type { WatchCommand, WatchDashboard, WatchEntry } from '@shared/rooms-api'
import { subscribeWatchChanges } from './useWatchCounts'
import { RoomModal } from './RoomModal'
import { SessionWatchSetup } from './SessionWatchSetup'
import { SessionWatchHandoff, SessionWatchProgress } from './SessionWatchProgress'
import {
  isActiveWatch, postWatch, publishWatchCounts, readWatch, resolveWatchRoom, watchDecision,
  type WatchIntent
} from './session-watch'

type View = 'progress' | 'setup' | 'handoff'
type Props = { intent: WatchIntent; onOpenThread: (id: string, turnId?: string) => Promise<void>; onClose: () => void }
type Start = Extract<WatchCommand, { action: 'start' }>
// The start acknowledgement has no batch ID. Only offer undo for a single,
// entirely new batch matching every confirmed turn, permission and deadline.
function startedBatch(entries: WatchEntry[], previous: WatchEntry[], start: Start) {
  const fresh = entries.filter(e => !previous.some(old => old.batchId === e.batchId))
  const matches = [...new Set(fresh.map(e => e.batchId))].filter(id => {
    const batch = fresh.filter(e => e.batchId === id)
    return batch.length === start.selections.length && start.selections.every(s => batch.some(e =>
      e.threadId === s.threadId && e.turnId === s.turnId && e.target === s.target &&
      !!e.requireReview === !!s.requireReview && e.until === start.until))
  })
  return matches.length === 1 ? matches[0] : undefined
}
const message = (cause: unknown) => cause instanceof Error ? cause.message : String(cause)

export default function SessionWatchPanel({ intent, onOpenThread, onClose }: Props) {
  const { t } = useTranslation('common')
  const initialView = !intent.entryId && (intent.threadId || intent.draft) ? 'setup' : 'progress'
  const [view, setView] = useState<View>(initialView)
  const [threadId, setThreadId] = useState(intent.draft ? undefined : intent.threadId)
  const [draft, setDraft] = useState(intent.draft)
  const [selectedId, setSelectedId] = useState(intent.entryId)
  const [data, setData] = useState<WatchDashboard>()
  const [receipt, setReceipt] = useState<string>()
  const [setupLoaded, setSetupLoaded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [readError, setReadError] = useState('')
  const [, tick] = useState(0)
  const panel = useRef<HTMLDivElement>(null)
  const [discard, setDiscard] = useState<(() => void) | null>(null)
  const [previousDraft, setPreviousDraft] = useState('')
  const [saved, setSaved] = useState<'adjust' | 'supplement'>()
  const leave = (go: () => void) => {
    if (panel.current?.querySelector('[data-unsaved=true]')) setDiscard(() => go)
    else go()
  }
  const current = useRef<WatchEntry | undefined>(undefined)
  current.current = data?.entries.find(e => e.id === selectedId)
  const room = useRef<string>('')
  const reading = useRef<AbortController | null>(null)
  const writing = useRef(false)
  const retainDraft = useRef(false)
  const mounted = useRef(false)

  const load = useCallback(async (next: View, focus?: string, background = false) => {
    if (background && (reading.current || writing.current || document.hidden)) return
    reading.current?.abort()
    const controller = new AbortController()
    reading.current = controller
    const { signal } = controller
    if (!background) setLoading(true)
    try {
      const id = room.current || await resolveWatchRoom(intent.roomId)
      if (signal.aborted) return
      room.current = id
      const dashboard = await readWatch(id, signal, next === 'setup', focus)
      if (signal.aborted) return
      publishWatchCounts(id, dashboard.entries)
      const prior = current.current
      if (prior && dashboard.entries.find(e => e.id === prior.id)?.revision !== prior.revision && (!writing.current || retainDraft.current)) {
        const draft = panel.current?.querySelector<HTMLTextAreaElement>('[data-unsaved=true] textarea, textarea[data-unsaved=true]')
        if (draft?.value) setPreviousDraft(draft.value)
        setDiscard(null)
      }
      setReadError('')
      setData(dashboard)
      setSetupLoaded(next === 'setup')
      if (focus && next === 'setup') {
        const watched = dashboard.entries.find(item => item.threadId === focus && isActiveWatch(item))
        if (watched) { setSelectedId(watched.id); setView('progress') }
      }
      return dashboard
    } catch (cause) {
      if (!signal.aborted) setReadError(message(cause))
    } finally {
      if (!signal.aborted) { reading.current = null; setLoading(false) }
    }
  }, [intent.roomId])

  useEffect(() => {
    mounted.current = true
    void load(initialView, intent.draft ? undefined : intent.threadId)
    return () => { mounted.current = false; reading.current?.abort() }
  }, [initialView, intent.threadId, intent.draft, load])
  useEffect(() => {
    const clock = setInterval(() => tick(n => n + 1), 1000)
    const refresh = () => { if (view !== 'setup') void load(view, undefined, true) }
    const off = data && view !== 'setup' ? subscribeWatchChanges(room.current, refresh) : undefined
    const timer = setInterval(refresh, 30000)
    document.addEventListener('visibilitychange', refresh)
    return () => { off?.(); clearInterval(clock); clearInterval(timer); document.removeEventListener('visibilitychange', refresh) }
  }, [view, load, data])

  const switchTo = (next: View, focus?: string) => {
    setPreviousDraft(''); setSaved(undefined)
    setReceipt(undefined); setError(''); setSelectedId(undefined); setThreadId(focus)
    setDraft(undefined); setSetupLoaded(false); setView(next)
    void load(next, focus)
  }
  const open = async (entry: WatchEntry) => {
    setBusy(true); setError('')
    try { await onOpenThread(entry.threadId, entry.turnId); onClose() }
    catch (cause) { setError(message(cause)) }
    finally { setBusy(false) }
  }
  const submit = async (commands: WatchCommand[], takeOver?: WatchEntry) => {
    if (writing.current || !room.current || !commands.length || readError) return
    writing.current = true
    reading.current?.abort(); reading.current = null
    setBusy(true); setError('')
    const start = commands[0].action === 'start' ? commands[0] : undefined
    setReceipt(undefined); setSaved(undefined)
    try {
      const results = await Promise.allSettled(commands.map(cmd => postWatch(room.current, cmd)))
      if (!mounted.current) return
      const failed = results.find(result => result.status === 'rejected')
      retainDraft.current = !!failed
      const failures = results.filter(r => r.status === 'rejected').length
      if (failed) setError(results.length > 1 ? t('watch.partial', { done: results.length - failures, failed: failures }) : message(failed.reason))
      else {
        setPreviousDraft('')
        const action = commands[0].action
        if (action === 'adjust' || action === 'supplement') setSaved(action)
      }
      if (failed && start) { await load('setup', threadId); return }
      if (start) {
        setSelectedId(undefined); setThreadId(undefined); setDraft(undefined); setView('progress')
      }
      const latest = await load('progress')
      if (start && latest) setReceipt(startedBatch(latest.entries, data?.entries ?? [], start))
      if (takeOver && !failed && mounted.current) await open(takeOver)
    } finally { retainDraft.current = false; writing.current = false; setBusy(false) }
  }
  const entries = [...(data?.entries ?? [])].sort((a, b) => Date.parse(b.started) - Date.parse(a.started))
  const candidates = (data?.candidates ?? []).filter(c => !entries.some(e => e.threadId === c.threadId && isActiveWatch(e)))
  const added = receipt ? entries.filter(e => e.batchId === receipt && isActiveWatch(e)) : []
  const select = (id: string) => { setReceipt(undefined); setSelectedId(id); setView('progress'); setError('') }
  return <RoomModal title={`${t('sidebarKun')} · ${t('watch.title')}`} size="wide" busy={busy} onClose={() => leave(onClose)}>
    {discard && <RoomModal title={t('watch.unsaved')} onClose={() => setDiscard(null)}>
      <div className="session-watch"><div className="sw-row">
        <button type="button" autoFocus onClick={() => setDiscard(null)}>{t('watch.keep')}</button>
        <button type="button" onClick={() => { setDiscard(null); discard() }}>{t('watch.discard')}</button>
      </div></div>
    </RoomModal>}
    <div ref={panel} className="session-watch" data-detail={!!selectedId && view === 'progress'} aria-busy={busy || loading}>
      <nav className="sw-row" aria-label={t('watch.title')}>
        {(['progress', 'handoff', 'setup'] as const).map(key => <button key={key} type="button" aria-pressed={view === key}
          disabled={busy || loading || (view === key && !(key === 'progress' && selectedId))}
          onClick={() => leave(() => switchTo(key))}>{key === 'setup' && <Plus size={15} aria-hidden="true" />}{t(`watch.${key}`)}</button>)}
        <button type="button" disabled={loading || busy} onClick={() => void load(view, threadId)}><RefreshCw size={14} aria-hidden="true" />{t('roomsRefresh')}</button>
      </nav>
      {(error || readError) && <p role="alert">{[error, readError].filter(Boolean).join(' · ')}</p>}
      {saved && <p role="status">{t(saved === 'adjust' ? 'watch.updated' : 'watch.supplemented')}</p>}
      {previousDraft && <details className="sw-note"><summary>{t('watch.savedDraft')}</summary><p className="sw-text">{previousDraft}</p></details>}
      {loading && <p role="status">{t('roomsLoading')}</p>}
      {data && (view !== 'setup' || setupLoaded) && <fieldset disabled={busy || loading || !!readError} className="sw-content">
        {view === 'progress' && !selectedId && added.length > 0 && <div className="sw-row sw-between sw-note sw-receipt">
          <span>{t('watch.added', { titles: added.map(e => e.title).join(' · ') })}</span>
          <button type="button" onClick={() => void submit(added.flatMap(e => watchDecision(e, 'stop') ?? []))}>
            {t('watch.undo', { count: added.length })}</button>
        </div>}
        {view === 'setup' ? <SessionWatchSetup candidates={candidates} limit={Math.max(0, 12 - entries.filter(isActiveWatch).length)}
          draft={draft} threadId={threadId} onStart={cmd => void submit([cmd])}
          onCancel={() => leave(onClose)} /> : !entries.length ? <section className="sw-empty">
            <h3>{t('watch.heading')}</h3><p>{t('watch.intro')}</p>
            <button type="button" className="sw-primary" onClick={() => switchTo('setup')}>{t('watch.setup')}</button>
          </section> : view === 'handoff' ? <SessionWatchHandoff entries={entries} select={select} onView={open} />
          : <SessionWatchProgress entries={entries} select={select} selectedId={selectedId} leave={leave} onView={entry => leave(() => void open(entry))}
            onBack={() => leave(() => { setSelectedId(undefined); setError(''); setPreviousDraft(''); setSaved(undefined) })} onAdjust={cmd => void submit([cmd])}
            onRenew={id => switchTo('setup', id)} pauseAll={() => void submit(entries.flatMap(e => watchDecision(e, 'pause') ?? []))}
            decide={(entry, kind, value) => {
              const cmd = watchDecision(entry, kind, value)
              if (!cmd) { setError(t('watch.changed')); void load('progress'); return }
              void submit([cmd], kind === 'stop' ? entry : undefined)
            }} />}
      </fieldset>}
    </div>
  </RoomModal>
}
