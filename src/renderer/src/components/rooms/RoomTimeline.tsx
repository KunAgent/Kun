import { useVirtualizer } from '@tanstack/react-virtual'
import { useCallback, memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowDown } from 'lucide-react'
import type { Room, RoomContentReference, RoomMessage, RoomTask } from '@shared/rooms-api'
import { readBrowserStorageItem, writeBrowserStorageItem } from '../../lib/browser-storage'
import { mergeRoomMessages, roomPath, roomRequestId, roomsRequest } from './rooms-client'
import { RoomMessageRow } from './RoomMessageRow'
import { roomDayLabel, roomMessageLayout } from './room-message-layout'
import { privateTurnPositions, type RoomTurnPosition } from './room-turn-steps'
import { roomButtonClass } from './RoomSettings'
import { RoomTimelineSearch } from './RoomTimelineSearch'
import { captureTimelinePosition, restoreTimelinePosition, type RoomTimelinePosition } from './room-timeline-position'
import { isKunDirect } from './kun-direct'
import { useKunTimeline } from './useKunTimeline'
import './rooms-timeline.css'
import './rooms-timeline-navigation.css'

export function RoomTimeline({ room, messages, tasks, cursor, moreBusy, loadEarlier, onPin, onTask,
  jumpMessageId, onJumped, searchOpen = false, onSearchClose, onMember, onRun, openRunId, onHandoff, onReply,
  onReplyThread, onOpenContent, onOpenMemory, afterMessages, renderChoice, hideEmpty = false, pendingId, kunActivity
}: {
  room: Room; messages: RoomMessage[]; tasks: RoomTask[]; cursor: string | null; moreBusy: boolean
  loadEarlier: () => Promise<void>; onPin: (message: RoomMessage) => void | Promise<boolean>; onTask: (id: string) => void
  jumpMessageId: string | null; onJumped: () => void; searchOpen?: boolean; onSearchClose?: () => void
  onMember?: (id: string, rootRequestId?: string) => void; onRun?: (id: string) => void; openRunId?: string; onHandoff?: (id: string) => void
  onReply?: (message: RoomMessage) => void; onReplyThread?: (message: RoomMessage) => void
  onOpenContent?: (reference: RoomContentReference, messageId?: string) => void; onOpenMemory?: () => void
  pendingId?: string; kunActivity?: { runId?: string; label: string; startedAt?: string }
  afterMessages?: ReactNode; renderChoice?: (message: RoomMessage) => ReactNode; hideEmpty?: boolean
}) {
  const { t, i18n } = useTranslation('common')
  const scrollRef = useRef<HTMLDivElement>(null), rowsRef = useRef<HTMLDivElement>(null)
  const atBottom = useRef(true), initialized = useRef(false), readPending = useRef(0)
  const kun = isKunDirect(room)
  const [initialSeq] = useState(() => Number(readBrowserStorageItem(`kun.rooms.read.${room.id}`) ?? 0))
  const readSeq = useRef(initialSeq)
  const seenSeq = useRef(readSeq.current)
  const [baseline, setBaseline] = useState(readSeq.current), [readReady, setReadReady] = useState(false)
  const [firstUnreadId, setFirstUnreadId] = useState<string>()
  const [awayFromBottom, setAwayFromBottom] = useState(false), [error, setError] = useState('')
  const [contextMessages, setContextMessages] = useState<RoomMessage[]>([])
  const [selectedId, setSelectedId] = useState<string>(), [pendingJump, setPendingJump] = useState<string>()
  const [contextBusy, setContextBusy] = useState(false), [flashId, setFlashId] = useState<string>()
  const lookup = useRef<AbortController | null>(null)
  const prepend = useRef<{ height: number; top: number; firstId?: string } | null>(null)
  const savedPosition = useRef<RoomTimelinePosition | null>(null)
  const searchPosition = useRef<RoomTimelinePosition | null>(null)
  const searchWasOpen = useRef(false)
  const restorePending = useRef<RoomTimelinePosition | null>(null)
  const { schedule, onScroll, previous, anchor, reserved } = useKunTimeline(kun, room.id, scrollRef, rowsRef, atBottom,
    setAwayFromBottom, searchOpen || contextBusy || Boolean(pendingJump) || !readReady, () => Boolean(prepend.current), pendingId)
  const rows = useMemo(() => kun && !contextMessages.length ? messages : mergeRoomMessages(contextMessages, messages), [kun, contextMessages, messages])
  const messageById = useMemo(() => new Map(rows.map((message) => [message.id, message])), [rows])
  const privateChat = room.conversationKind === 'user_agent'
  const turns = useMemo(() => privateChat ? privateTurnPositions(rows) : undefined, [privateChat, rows])
  // Requests the Agent already answered in words; their task cards need not repeat the outcome.
  const answeredKey = rows.flatMap((message) => message.authorKind === 'member' && !message.presentationKind &&
    message.status === 'final' && message.rootRequestId ? [message.rootRequestId] : []).join('\n')
  const answeredRequests = useMemo(() => new Set(answeredKey.split('\n')), [answeredKey])
  const virtual = rows.length > 40
  const virtualizer = useVirtualizer({ count: rows.length, getScrollElement: () => scrollRef.current,
    estimateSize: () => 160, overscan: 6, getItemKey: (index) => rows[index].id })
  const rendered = virtual ? virtualizer.getVirtualItems() : rows.map((row, index) => ({ key: row.id, index, start: 0, end: 0 }))
  const totalSize = virtualizer.getTotalSize()
  const latestSeq = messages.filter((message) => message.status !== 'streaming').at(-1)?.messageSeq ?? 0
  const newCount = awayFromBottom ? messages.filter((message) => message.messageSeq > seenSeq.current && message.status !== 'streaming' && (!kun || message.authorKind !== 'user')).length : 0
  const unreadIndex = rows.findIndex((message) => message.id === firstUnreadId || (baseline > 0 && message.messageSeq > baseline))

  const loadContext = useCallback(async (id: string) => {
    lookup.current?.abort()
    const controller = new AbortController(); lookup.current = controller
    setContextBusy(true); setError(''); atBottom.current = false; setAwayFromBottom(true)
    try {
      const page = await roomsRequest<{ messages: RoomMessage[] }>(
        `${roomPath(room.id)}/messages/${encodeURIComponent(id)}/context`, 'GET', undefined, controller.signal)
      if (controller.signal.aborted) return
      if (!page.messages?.some((message) => message.id === id)) throw new Error(t('roomsMessageUnavailable', { defaultValue: 'Message is no longer available' }))
      setContextMessages((current) => mergeRoomMessages(current, page.messages))
      setSelectedId(id); setPendingJump(id)
    } catch (cause) { if (!controller.signal.aborted) setError(String(cause)) }
    finally { if (!controller.signal.aborted) setContextBusy(false) }
  }, [room.id, t])
  // Automatic jumps (first unread, restored position) only scroll; explicit ones also flash the target row.
  const jump = useCallback((id: string, surrounding = false, highlight = true) => {
    lookup.current?.abort(); setContextBusy(false)
    atBottom.current = false; setAwayFromBottom(true); setSelectedId(id)
    if (highlight) setFlashId(id)
    if (surrounding || !messageById.has(id)) void loadContext(id)
    else setPendingJump(id)
  }, [loadContext, messageById])

  useEffect(() => {
    if (!flashId) return
    const timer = setTimeout(() => setFlashId(undefined), 2000)
    return () => clearTimeout(timer)
  }, [flashId])
  useEffect(() => {
    const controller = new AbortController()
    try { savedPosition.current = JSON.parse(readBrowserStorageItem(`kun.rooms.anchor.${room.id}`) ?? 'null') } catch { /* legacy scroll below */ }
    void roomsRequest<{ seq?: number; firstUnreadMessageId?: string }>(`${roomPath(room.id)}/read`, 'GET', undefined, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return
        const seq = Math.max(readSeq.current, result.seq ?? 0)
        readSeq.current = seq; seenSeq.current = seq; setBaseline(seq)
        setFirstUnreadId(result.firstUnreadMessageId)
      }).catch(() => undefined).finally(() => { if (!controller.signal.aborted) setReadReady(true) })
    return () => { controller.abort(); lookup.current?.abort() }
  }, [room.id])
  const markRead = useCallback(() => {
    if (!readReady || searchOpen || contextBusy || pendingJump || !document.hasFocus() || !atBottom.current) return
    const el = scrollRef.current
    if (kun && el && el.scrollHeight - el.clientHeight - el.scrollTop > 2) return
    if (latestSeq <= readSeq.current || latestSeq <= readPending.current) return
    readPending.current = latestSeq
    void roomsRequest<{ seq?: number; result?: { seq: number } }>(`${roomPath(room.id)}/read`, 'POST',
      { seq: latestSeq, clientRequestId: roomRequestId() }).then((result) => {
      const confirmed = result.seq ?? result.result?.seq
      if (!Number.isSafeInteger(confirmed)) return
      readSeq.current = Math.max(readSeq.current, confirmed!)
      seenSeq.current = Math.max(seenSeq.current, confirmed!)
      writeBrowserStorageItem(`kun.rooms.read.${room.id}`, String(readSeq.current))
    }).catch(() => undefined).finally(() => { readPending.current = 0 })
  }, [kun, readReady, searchOpen, contextBusy, pendingJump, latestSeq, room.id])
  useEffect(() => {
    if (!kun) return
    window.addEventListener('focus', markRead)
    return () => window.removeEventListener('focus', markRead)
  }, [kun, markRead])
  useEffect(() => {
    const scroller = scrollRef.current
    if (!scroller) return
    if (searchOpen && !searchWasOpen.current) {
      searchPosition.current = captureTimelinePosition(scroller, atBottom.current)
    } else if (!searchOpen && searchWasOpen.current && searchPosition.current) {
      const saved = searchPosition.current
      searchPosition.current = null
      lookup.current?.abort(); setContextBusy(false); setPendingJump(undefined)
      atBottom.current = saved.atBottom
      setAwayFromBottom(!saved.atBottom)
      restorePending.current = saved
      if (restoreTimelinePosition(scroller, saved)) restorePending.current = null
      else if (saved.messageId) jump(saved.messageId, false, false)
    }
    searchWasOpen.current = searchOpen
  }, [searchOpen, jump])
  useEffect(() => {
    if (kun || typeof ResizeObserver === 'undefined' || !rowsRef.current) return
    const observer = new ResizeObserver(() => {
      if (atBottom.current && !searchOpen && !prepend.current && scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight
    })
    observer.observe(rowsRef.current)
    return () => observer.disconnect()
  }, [searchOpen, kun])
  useLayoutEffect(() => {
    const scroller = scrollRef.current
    if (!scroller || !readReady) return
    if (!initialized.current) {
      initialized.current = true
      const saved = savedPosition.current
      if (saved) {
        atBottom.current = saved.atBottom
        setAwayFromBottom(!saved.atBottom)
        if (!restoreTimelinePosition(scroller, saved) && saved.messageId) {
          restorePending.current = saved
          jump(saved.messageId, false, false)
        }
      } else if (firstUnreadId) jump(firstUnreadId, false, false)
      else {
        const top = readBrowserStorageItem(`kun.rooms.scroll.${room.id}`)
        scroller.scrollTop = top === null ? scroller.scrollHeight : Number(top) || 0
        atBottom.current = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < (kun ? 3 : 80)
        setAwayFromBottom(!atBottom.current)
      }
      previous.current = scroller.scrollTop
    }
    if (pendingJump) {
      const index = rows.findIndex((message) => message.id === pendingJump)
      if (index >= 0) {
        if (virtual) virtualizer.scrollToIndex(index, { align: 'center' })
        else document.getElementById('room-message-' + pendingJump)?.scrollIntoView({ block: 'center' })
        if (restorePending.current && restoreTimelinePosition(scroller, restorePending.current)) restorePending.current = null
        // A chat that fits on one screen never leaves the bottom; don't show latest/unread pills for it.
        if (scroller.scrollHeight <= scroller.clientHeight + 1) { atBottom.current = true; setAwayFromBottom(false) }
        setPendingJump(undefined)
      }
    } else if (prepend.current && prepend.current.firstId !== messages[0]?.id) {
      scroller.scrollTop = prepend.current.top + scroller.scrollHeight - prepend.current.height
      prepend.current = null
      previous.current = scroller.scrollTop
    } else if (kun) schedule()
    else if (atBottom.current && !searchOpen && !contextBusy) scroller.scrollTop = scroller.scrollHeight
    if (restorePending.current && restoreTimelinePosition(scroller, restorePending.current)) restorePending.current = null
    markRead()
  }, [kun, previous, schedule, readReady, firstUnreadId, pendingJump, rows, messages, room.id, markRead, awayFromBottom, totalSize, virtual, virtualizer, jump, searchOpen, contextBusy])
  useEffect(() => {
    if (!jumpMessageId) return
    jump(jumpMessageId); onJumped()
  }, [jumpMessageId, jump, onJumped])
  const reply = (message: RoomMessage) => window.dispatchEvent(new CustomEvent('kun-room-reply', {
    detail: { roomId: room.id, messageId: message.id, body: message.body, rootRequestId: message.rootRequestId } }))
  const lastPublished = useRef(latestSeq)
  useLayoutEffect(() => { lastPublished.current = latestSeq }, [latestSeq])
  const handlers = { onRun, onReply, onReplyThread, reply, jump, onTask, onMember, onPin, onOpenContent, onOpenMemory, onHandoff }
  const actions = useRef(handlers)
  actions.current = handlers
  const stableActions = useMemo(() => ({ task: (id: string) => actions.current.onTask(id),
    pin: (message: RoomMessage) => actions.current.onPin(message),
    content: (ref: RoomContentReference, id?: string) => actions.current.onOpenContent?.(ref, id),
    memory: () => actions.current.onOpenMemory?.(),
    handoff: (id: string) => actions.current.onHandoff?.(id),
    member: (id: string, rootRequestId?: string) => actions.current.onMember?.(id, rootRequestId),
    run: (id: string) => actions.current.onRun?.(id),
    reply: (message: RoomMessage) => (actions.current.onReply ?? actions.current.reply)(message),
    thread: (message: RoomMessage) => actions.current.onReplyThread?.(message),
    viewReply: (id: string) => actions.current.jump(id)
  }), [])
  const renderMessage = (message: RoomMessage, continuation: boolean, turn?: RoomTurnPosition) => message.presentationKind === 'choice' && renderChoice
    ? renderChoice(message) : <StableMessageRow room={room} message={message} continuation={continuation} turn={turn}
      answeredRequests={message.presentationKind === 'workbench_task' ? answeredRequests : undefined}
      member={room.members.find((member) => member.id === message.authorMemberId)} task={tasks.find((task) => task.id === message.taskId)}
      referencedMessage={message.replyToMessageId ? messageById.get(message.replyToMessageId) : undefined}
      kunTurn={kun && Boolean(turn)} kunActivity={turn?.first && turn.runId === kunActivity?.runId ? kunActivity : undefined}
      fresh={kun && !awayFromBottom && message.authorKind === 'member' && message.messageSeq > lastPublished.current && message.status === 'final'}
      onOpenContent={onOpenContent ? stableActions.content : undefined} onOpenMemory={onOpenMemory ? stableActions.memory : undefined}
      onHandoff={onHandoff ? stableActions.handoff : undefined} onRun={onRun ? stableActions.run : undefined} openRunId={openRunId}
      onReply={stableActions.reply} onThread={onReplyThread ? stableActions.thread : undefined} onPin={stableActions.pin}
      onTask={stableActions.task} onViewReply={stableActions.viewReply} onMember={onMember ? stableActions.member : undefined} />
  return <div className="rooms-timeline-layout">
    <div className="rooms-timeline">
      {error ? <p role="alert" className="rooms-message-error">{error}</p> : null}
      {contextBusy ? <p role="status" className="rooms-run-note">{t('roomsLoading')}</p> : null}
      {firstUnreadId && awayFromBottom ? <button type="button" className="rooms-first-unread" onClick={() => jump(firstUnreadId)}>
        {t('roomsFirstUnread', { defaultValue: 'Jump to first unread' })}</button> : null}
      <div ref={scrollRef} className="rooms-timeline-scroll" onScroll={(event) => {
        const element = event.currentTarget
        if (kun) {
          onScroll(element)
          if (atBottom.current && !searchOpen && document.hasFocus()) seenSeq.current = latestSeq
          markRead()
          return
        }
        atBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < 80
        setAwayFromBottom(!atBottom.current)
        if (atBottom.current && !searchOpen) seenSeq.current = latestSeq
        writeBrowserStorageItem(`kun.rooms.scroll.${room.id}`, String(element.scrollTop))
        writeBrowserStorageItem(`kun.rooms.anchor.${room.id}`, JSON.stringify(captureTimelinePosition(element, atBottom.current)))
        markRead()
      }} onFocus={markRead}>
        {cursor ? <div className="rooms-timeline-older"><button className={roomButtonClass} disabled={moreBusy} onClick={() => {
          if (scrollRef.current) prepend.current = { height: scrollRef.current.scrollHeight, top: scrollRef.current.scrollTop, firstId: messages[0]?.id }
          void loadEarlier().catch((cause) => { prepend.current = null; setError(String(cause)) })
        }}>{t(moreBusy ? 'roomsLoading' : 'roomsOlder')}</button></div> : null}
        {!rows.length && !hideEmpty ? <p className="rooms-timeline-empty">{t('roomsNoMessages')}</p> : null}
        <div ref={rowsRef} className="rooms-timeline-column"><div style={virtual ? { paddingTop: rendered[0]?.start ?? 0,
          paddingBottom: Math.max(0, totalSize - (rendered.at(-1)?.end ?? 0)) } : undefined}>
          {rendered.map((row) => {
            const message = rows[row.index], layout = roomMessageLayout(rows[row.index - 1], message)
            // A private turn keeps one header for all its messages and starts a new one for the next run.
            const turn = turns?.get(message.id)
            const continuation = turn ? !turn.first && !layout.newDay : layout.continuation
            return <div key={row.key} data-index={row.index} data-timeline-id={message.id}
              data-kun-turn-start={kun && message.authorKind === 'user' && message.clientRequestId === (pendingId ?? reserved.current) && Boolean(message.clientRequestId) || undefined}
              ref={virtual ? virtualizer.measureElement : undefined}
              className={`rooms-timeline-row${flashId === message.id ? ' is-message-target' : ''}`}>
              {layout.newDay ? <div className="rooms-timeline-day" role="separator">
                {roomDayLabel(message.createdAt, i18n.language)}</div> : null}
              {row.index === unreadIndex && (!kun || (message.authorKind !== 'user' && message.messageSeq > seenSeq.current && awayFromBottom)) ? <div role="separator" className="rooms-unread-boundary">
                {t('roomsUnreadBoundary', { defaultValue: 'Unread messages' })}</div> : null}
              {renderMessage(message, continuation, turn)}
            </div>
          })}
        </div>{afterMessages}</div>
      </div>
      {awayFromBottom ? <button type="button" className="rooms-timeline-latest" aria-label={t('roomsLatestMessages')} onClick={() => {
        lookup.current?.abort(); setContextBusy(false); setPendingJump(undefined); restorePending.current = null
        atBottom.current = true; seenSeq.current = latestSeq; setAwayFromBottom(false)
        anchor.current = null
        if (scrollRef.current) {
          scrollRef.current.scrollTop = scrollRef.current.scrollHeight
          previous.current = scrollRef.current.scrollTop
        }
      }}><ArrowDown size={14} aria-hidden="true" />{newCount
        ? t('roomsNewMessages', { count: newCount, defaultValue: '{{count}} new messages' }) : t('roomsLatestMessages')}</button> : null}
    </div>
    {searchOpen ? <RoomTimelineSearch roomId={room.id} selectedId={selectedId} onSelect={(message) => jump(message.id, true)}
      onClose={() => { lookup.current?.abort(); setContextBusy(false); setPendingJump(undefined); onSearchClose?.() }} /> : null}
  </div>
}

const StableMessageRow = memo(function StableMessageRow(props: Parameters<typeof RoomMessageRow>[0]) {
  return <RoomMessageRow {...props} />
}, (a, b) => a.message === b.message && a.room === b.room && a.member === b.member && a.task === b.task &&
  a.referencedMessage === b.referencedMessage && a.continuation === b.continuation && a.answeredRequests === b.answeredRequests && a.onPin === b.onPin && a.onTask === b.onTask &&
  a.kunTurn === b.kunTurn && a.kunActivity?.label === b.kunActivity?.label && a.kunActivity?.startedAt === b.kunActivity?.startedAt &&
  a.turn?.runId === b.turn?.runId && a.turn?.first === b.turn?.first && a.turn?.last === b.turn?.last && a.turn?.since === b.turn?.since &&
  a.onMember === b.onMember && a.onOpenContent === b.onOpenContent && a.onHandoff === b.onHandoff &&
  a.onReply === b.onReply && a.onThread === b.onThread && a.onRun === b.onRun && a.openRunId === b.openRunId && a.onViewReply === b.onViewReply && a.onOpenMemory === b.onOpenMemory)
