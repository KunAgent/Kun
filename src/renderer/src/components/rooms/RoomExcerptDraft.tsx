import { useLayoutEffect, useRef, useState, type ReactElement } from 'react'
import type { Room } from '@shared/rooms-api'
import { canvasExcerpt } from '@shared/canvas-redaction'
import { messageQuoteToBlockquote } from '../../lib/message-quote'
import { appendRoomDraft } from './room-draft-bridge'
import { roomsClient } from './rooms-client'

type Target = Pick<Room, 'id' | 'name' | 'revision'>
function available(room: Room): boolean {
  return !!room.id && !room.archivedAt && !room.deletedAt && (room.conversationKind ?? 'group') === 'group'
}

/** Only the text the user reviewed crosses surfaces, never a canvas grant or a thread reference. */
export function RoomExcerptDraft({ text, zh }: { text: string; zh: boolean }): ReactElement {
  const [open, setOpen] = useState(false)
  const [rooms, setRooms] = useState<Target[]>([])
  const [cursor, setCursor] = useState<string>()
  const [selected, select] = useState('')
  const [status, setStatus] = useState<'loading' | 'ready' | 'saving' | 'saved' | 'error'>('ready')
  const pending = useRef<AbortController | null>(null)
  const busy = status === 'loading' || status === 'saving'
  const target = rooms.find(item => item.id === selected)
  function reset() {
    pending.current?.abort()
    pending.current = null
    setOpen(false); setRooms([]); setCursor(undefined); select(''); setStatus('ready')
  }
  // An edited excerpt must not be committed by an older room check.
  useLayoutEffect(() => {
    reset()
    return () => pending.current?.abort()
  }, [text])

  async function load(next?: string) {
    if (busy) return
    pending.current?.abort()
    pending.current = new AbortController()
    const { signal } = pending.current
    setOpen(true); setStatus('loading')
    try {
      const page = await roomsClient.list(false, next, signal, '', { conversationKind: 'group' })
      if (signal.aborted) return
      const targets = page.rooms.filter(available).map(({ id, name, revision }) => ({ id, name, revision }))
      setRooms(current => next ? [...current, ...targets.filter(t => !current.some(r => r.id === t.id))] : targets)
      setCursor(page.nextCursor || undefined)
      setStatus('ready')
    } catch { if (!signal.aborted) setStatus('error') }
  }
  async function save() {
    if (!target || status !== 'ready') return
    pending.current?.abort()
    pending.current = new AbortController()
    const { signal } = pending.current
    setStatus('saving')
    try {
      const { room } = await roomsClient.get(target.id, signal)
      if (signal.aborted) return
      // The quoted material itself must not introduce a live Rooms @mention.
      const excerpt = canvasExcerpt(text.trim()).replace(/\(#kun-room-(?=all\)|member-)/gi, '(#kun-room%2D')
      const ok = available(room) && room.id === target.id && room.revision === target.revision && room.name === target.name &&
        !!excerpt && appendRoomDraft(target.id, { body: messageQuoteToBlockquote(excerpt) })
      setStatus(ok ? 'saved' : 'error')
    } catch { if (!signal.aborted) setStatus('error') }
  }
  const action = 'rounded-md px-2 py-1.5 text-xs text-ds-muted hover:bg-ds-hover disabled:opacity-50'
  const label = zh ? '选择房间' : 'Select a room'
  return <div className="mt-1 min-w-0 text-xs text-ds-muted" data-room-excerpt>
    <button className={action} type="button" aria-expanded={open} onClick={() => open ? reset() : void load()}>
      {open ? (zh ? '收起房间列表' : 'Close room list') : (zh ? '带到 Rooms 草稿…' : 'Add to a Rooms draft…')}
    </button>
    {open && <div className="flex min-w-0 flex-col gap-1.5 p-1">
      {status === 'error' ? <div role="alert">
        {zh ? '未添加，请检查房间和草稿容量。' : 'Not added. Check the room and draft size.'}
        <button className={action} type="button" onClick={() => { select(''); void load() }}>{zh ? '重试' : 'Retry'}</button>
      </div> : status === 'saved' ? <p role="status" className="break-words">
        {zh ? `已添加到「${target?.name}」的本地草稿，未发送。` : `Added to the local draft in ${target?.name}. Not sent.`}
      </p> : <>
        <select aria-label={label} disabled={busy} value={selected} onChange={event => select(event.target.value)}
          className="w-full min-w-0 rounded-md border border-ds-border bg-ds-main p-1.5 text-ds-ink">
          <option value="" disabled>{busy ? (zh ? '正在核对…' : 'Checking…') : rooms.length ? label : (zh ? '没有可用的房间' : 'No available rooms')}</option>
          {rooms.map(room => <option key={room.id} value={room.id}>{room.name} · {room.id.slice(-6)}</option>)}
        </select>
        <div className="flex flex-wrap justify-between gap-1">
          {cursor && <button className={action} type="button" disabled={busy} onClick={() => void load(cursor)}>{zh ? '更多房间' : 'More rooms'}</button>}
          <button className={`${action} bg-ds-hover text-ds-ink`} type="button" disabled={busy || !target} onClick={() => void save()}>
            {zh ? '追加文字到草稿，不发送' : 'Add text to draft only'}
          </button>
        </div>
      </>}
    </div>}
  </div>
}
