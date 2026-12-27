import { createContext, useMemo, useRef, useSyncExternalStore } from 'react'
import { History } from 'lucide-react'
import type { Card } from './canvas-model'
import './canvas-attention.css'

export const labels = { waiting: ['需要你', 'Needs input'], failed: ['异常', 'Failed'], running: ['运行中', 'Running'], completed: ['已完成', 'Done'] }
export type Phase = keyof typeof labels
export type Activity = { phase: Phase; startedAt?: number; turnId?: string; unread: boolean }
type Report = (id: string, phase?: Phase, startedAt?: number, turnId?: string) => void
export const AttentionContext = createContext<Report>(() => {})

// A restored historical completion isn't new. Keep the last observed turn
// through tab switches, but never resurrect its status before revalidation.
export function createAttention() {
  let states = new Map<string, Activity>()
  const last = new Map<string, Activity>()
  const listeners = new Set<() => void>()
  function publish(id: string, activity?: Activity) {
    states = new Map(states)
    if (activity) {
      states.set(id, activity)
      last.set(id, activity)
    } else states.delete(id)
    listeners.forEach(listener => listener())
  }
  return {
    snapshot: () => states,
    subscribe(cb: () => void) {
      listeners.add(cb)
      return () => { listeners.delete(cb) }
    },
    report(id: string, phase?: Phase, startedAt?: number, turnId?: string) {
      const current = states.get(id)
      if (!phase) { if (current) publish(id); return }
      if (current?.phase === phase && current.startedAt === startedAt && current.turnId === turnId) return
      const prior = current ?? last.get(id)
      const unread = phase === 'completed' && !!prior && (prior.unread || prior.phase === 'running' || prior.phase === 'waiting' ||
        !!(turnId && prior.turnId && turnId !== prior.turnId))
      publish(id, { phase, startedAt, turnId, unread })
    },
    read(id: string) {
      const value = states.get(id)
      if (value?.unread) publish(id, { ...value, unread: false })
    },
    forget(id: string) {
      last.delete(id)
      if (states.has(id)) publish(id)
    }
  }
}
export type Feed = ReturnType<typeof createAttention>
export function useAttention() { return useMemo(createAttention, []) }

const clock = new Set<() => void>()
let timer: number | undefined
function subscribeClock(tick: () => void) {
  clock.add(tick)
  timer ??= window.setInterval(() => clock.forEach(cb => cb()), 1000)
  return () => {
    clock.delete(tick)
    if (!clock.size) { window.clearInterval(timer); timer = undefined }
  }
}
export function elapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${seconds >= 3600 ? `${Math.floor(seconds / 3600)}:` : ''}${pad(Math.floor(seconds / 60) % 60)}:${pad(seconds % 60)}`
}
export function RunTime({ start }: { start: number }) {
  const seconds = useSyncExternalStore(subscribeClock, () => Math.floor((Date.now() - start) / 1000))
  return <time className="ic-runtime">{elapsed(seconds * 1000)}</time>
}

export function CanvasAttention({ cards, feed, zh, focus, hidden, previousCard, revisit }: {
  hidden: boolean; cards: Card[]; feed: Feed; zh: boolean; focus: (id: string) => void
  previousCard?: Card; revisit?: () => void
}) {
  const states = useSyncExternalStore(feed.subscribe, feed.snapshot)
  const previous = useRef(new Map<string, string>())
  if (hidden || (!states.size && !previousCard)) return null
  return <nav className="ic-attention" aria-label={zh ? '按会话状态定位' : 'Focus by session status'}>
    {(['waiting', 'failed', 'unread', 'running', 'completed'] as const).map(phase => {
      const matches = cards.filter(card => {
        const entry = states.get(card.id)
        return entry?.unread ? phase === 'unread' : entry?.phase === phase
      })
      const label = phase === 'unread' ? (zh ? '完成未读' : 'Unread results') : labels[phase][zh ? 0 : 1]
      return matches.length > 0 && <button key={phase} data-phase={phase} onClick={() => {
        const index = matches.findIndex(card => card.id === previous.current.get(phase))
        const id = matches[(index + 1) % matches.length].id
        previous.current.set(phase, id)
        feed.read(id)
        focus(id)
      }}><i />{matches.length} {label}</button>
    })}
    {previousCard && <button className="ic-recent" onClick={revisit} title={previousCard.name || previousCard.title}>
      <History size={14} />{zh ? '刚才在看' : 'Last viewed'}</button>}
  </nav>
}

// Subscribe to one entry only: changing another task never refreshes this title.
export function TaskBadge({ feed, id, zh }: { feed: Feed; id: string; zh: boolean }) {
  const state = useSyncExternalStore(feed.subscribe, () => feed.snapshot().get(id))
  if (state?.unread) return <small className="ic-unread">{zh ? '未读' : 'Unread'}</small>
  return state?.startedAt ? <RunTime start={state.startedAt} /> : null
}
