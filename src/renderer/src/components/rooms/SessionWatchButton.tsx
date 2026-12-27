import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { CircleCheck, CircleHelp, ListChecks, Loader2, Pause, X } from 'lucide-react'
import type { WatchEntry } from '@shared/rooms-api'
import { useChatStore } from '../../store/chat-store'
import { bodyZoom } from '../../lib/body-zoom'
import { roomRequestId } from './rooms-client'
import { roomPopoverPlacement } from './RoomPopover'
import {
  defaultManagedUntil, isActiveWatch, needsDecision, openSessionWatch, postWatch, publishWatchCounts,
  readWatch, resolveWatchRoom, useWatchStore, watchAvailable, watchDecision, watchLabel, watchStatus
} from './session-watch'
import './session-watch-button.css'

type Notice = { message: string; entryId?: string; undo?: boolean; options?: boolean; error?: boolean }

export function SessionWatchButton({ threadId, compact }: { threadId: string; compact?: boolean }) {
  const { t } = useTranslation('common')
  const enabled = useChatStore(s => s.route === 'chat' && s.activeThreadId === threadId)
  const turnId = useChatStore(s => s.currentTurnId || s.threads.find(th => th.id === threadId)?.latestTurnId)
  const counts = useWatchStore(s => s.counts)
  const intent = useWatchStore(s => s.intent)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<Notice>()
  const pending = useRef<AbortController | null>(null)
  const anchor = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const entries = counts?.entries?.filter(e => e.threadId === threadId).sort((a, b) => Date.parse(b.started) - Date.parse(a.started)) ?? []
  const latest = entries[0]
  const entry = entries.find(isActiveWatch) ?? (latest && latest.turnId === turnId && latest.status !== 'stopped' ? latest : undefined)
  const receipt = entries.find(e => e.id === notice?.entryId)
  const status = entry && watchStatus(entry)
  const accepted = status === 'completed' && entry?.stage === 'accepted' && entry.target !== 'notify'
  const Icon = busy ? Loader2 : accepted ? CircleCheck : entry && needsDecision(entry) ? CircleHelp : status === 'paused' ? Pause : ListChecks
  const label = busy ? t('watchUI.starting') : entry ? watchLabel(entry) : t('watch.title')
  const total = entry?.criteria?.length ?? 0
  const progress = total && entry?.stage ? ` · ${entry.criteria?.filter(c => c.status === 'passed').length}/${total}` : ''
  const canShow = enabled && watchAvailable()
  useLayoutEffect(() => {
    setBusy(false)
    return () => { pending.current?.abort(); pending.current = null }
  }, [threadId, canShow])
  useEffect(() => { if (intent || !canShow) setNotice(undefined) }, [intent, canShow])
  useLayoutEffect(() => {
    if (!notice || !canShow) return
    const dismiss = () => setNotice(undefined)
    const outside = (e: PointerEvent) => {
      if (!panel.current?.contains(e.target as Node) && !anchor.current?.contains(e.target as Node)) dismiss()
    }
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') { dismiss(); anchor.current?.focus() } }
    const place = () => {
      if (!panel.current || !anchor.current) return
      const { left, top, width, maxHeight } = roomPopoverPlacement({ anchor: anchor.current.getBoundingClientRect(),
        viewportWidth: window.innerWidth, viewportHeight: window.innerHeight, width: 340, height: panel.current.scrollHeight,
        side: 'bottom', align: 'end', zoom: bodyZoom() })
      Object.assign(panel.current.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, maxHeight: `${maxHeight}px` })
    }
    place()
    const timer = window.setTimeout(() => {
      if (!panel.current?.contains(document.activeElement) && !panel.current?.matches(':hover')) dismiss()
    }, 10000)
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    window.addEventListener('resize', place)
    return () => { window.clearTimeout(timer); window.removeEventListener('resize', place)
      document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape) }
  }, [notice, canShow])
  if (!canShow) return null

  const show = (e?: WatchEntry) => {
    setNotice(undefined)
    openSessionWatch(e ? { roomId: counts?.roomId, entryId: e.id } : { threadId })
  }
  const run = async (undo?: WatchEntry) => {
    if (pending.current) return
    if (!undo && entry) { show(entry); return }
    const controller = new AbortController(), { signal } = controller
    pending.current = controller
    setBusy(true); setNotice(undefined)
    let submitted = false
    const fail = (message: string, options = false) => setNotice({ message, options, error: true })
    try {
      const roomId = await resolveWatchRoom(undo ? counts?.roomId : undefined)
      if (signal.aborted) return
      const before = await readWatch(roomId, signal, !undo, threadId)
      if (signal.aborted) return
      publishWatchCounts(roomId, before.entries)
      const active = before.entries.find(e => e.threadId === threadId && isActiveWatch(e))
      if (undo) {
        const cmd = active && active.id === undo.id && active.batchId === undo.batchId && watchDecision(active, 'stop')
        if (!cmd) { fail(t('watch.changed')); return }
        submitted = true
        await postWatch(roomId, cmd)
        if (signal.aborted) return
        const after = await readWatch(roomId, signal)
        if (!signal.aborted) { publishWatchCounts(roomId, after.entries); setNotice({ message: t('watchUI.undone') }) }
        return
      }
      if (active) { openSessionWatch({ roomId, entryId: active.id }); return }
      const candidate = before.candidates.find(c => c.threadId === threadId)
      if (!candidate) { fail(t('watchUI.unavailable')); return }
      if (turnId && turnId !== candidate.turnId) { fail(t('watchUI.stale')); return }
      if (candidate.observeOnly) {
        fail(candidate.observeReason ? t(`watch.restrictions.${candidate.observeReason}`) : t('watchUI.restricted'), true)
        return
      }
      if (before.entries.filter(isActiveWatch).length >= 12) { fail(t('watch.full')); return }
      const until = defaultManagedUntil()
      submitted = true
      // Reconcile a lost response; never re-submit a potentially successful start.
      const confirmed = await postWatch(roomId, { action: 'start', clientRequestId: roomRequestId(), until,
        autoAnswer: false, autoRevise: false, selections: [{ threadId, turnId: candidate.turnId, target: 'auto' }] })
        .then(() => true, () => false)
      if (signal.aborted) return
      const after = await readWatch(roomId, signal)
      if (signal.aborted) return
      publishWatchCounts(roomId, after.entries)
      const added = after.entries.filter(e => e.threadId === threadId && !before.entries.some(old => old.id === e.id))
      const created = added[0]
      if (added.length !== 1) { fail(t('watchUI.uncertain')); return }
      if (!confirmed || created.turnId !== candidate.turnId || created.until !== until || created.target !== 'auto' || created.requireReview) { openSessionWatch({ roomId, entryId: created.id }); return }
      setNotice({ message: t('watchUI.started'), entryId: created.id, undo: true })
    } catch {
      if (!signal.aborted) fail(t(submitted ? 'watchUI.uncertain' : 'watchUI.blocked'))
    } finally {
      if (pending.current === controller) { pending.current = null; setBusy(false) }
    }
  }
  return <>
    <button type="button" ref={anchor} data-compact={!!compact} data-stage={status === 'running' ? entry?.stage : undefined} data-status={accepted ? 'accepted' : status}
      className="ds-no-drag session-watch-button" data-cursor-spotlight-target disabled={busy}
      aria-label={label + progress} aria-description={!entry ? t('watchUI.start') : undefined} data-tooltip={entry ? `${label} · ${t('watchUI.view')}` : t('watchUI.start')}
      onClick={() => void run()}>
      <Icon size={16} className={busy ? 'motion-safe:animate-spin' : ''} aria-hidden="true" />
      <span>{label}{progress}</span>
    </button>
    {notice && createPortal(<div ref={panel} className="rooms-popover-surface sw-quick" data-open="true">
      <header><strong role={notice.error ? 'alert' : 'status'}>{notice.message}</strong>
        <button type="button" aria-label={t('watchUI.dismiss')} onClick={() => setNotice(undefined)}><X size={15} /></button></header>
      {receipt && <>
        <p>{t('watchUI.until', { time: new Date(receipt.until).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) })}</p>
        {receipt.brief?.goal && <p className="sw-quick-goal"><b>{t('watch.goal')}</b> · {receipt.brief.goal}</p>}
        <ul>{receipt.criteria?.slice(0, 3).map(c => <li key={c.text}>{c.text.length > 120 ? `${c.text.slice(0, 120)}…` : c.text}</li>)}</ul>
        <p>{t('watchUI.limit')}</p>
        <footer><button type="button" onClick={() => show(receipt)}>{t('watchUI.view')}</button>
          {notice.undo && isActiveWatch(receipt) && <button type="button" onClick={() => void run(receipt)}>{t('watchUI.undo')}</button>}</footer>
      </>}
      {notice.error && <button type="button" onClick={() => { setNotice(undefined); openSessionWatch(notice.options ? { threadId } : {}) }}>
        {t(notice.options ? 'watchUI.options' : 'watchUI.manage')}</button>}
    </div>, document.body)}
  </>
}
