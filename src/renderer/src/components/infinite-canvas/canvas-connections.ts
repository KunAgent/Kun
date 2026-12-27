import { createContext, useContext, useLayoutEffect, useRef, useState } from 'react'
import type { CanvasBrowserState } from '@shared/canvas-browser'
import type { Sources } from './canvas-evidence'
import type { Board, Reference } from './canvas-model'

export type Packet = {
  original: Reference[]; items: Reference[]; text: string; packet: string
  excerpts: { source: string; captured?: string; content: string }[]
}
export type Review = { receiver: string; thread: string; draft: string; original: Reference[]; send: (packet: Packet) => void }
type Connections = {
  sources: Sources; states: CanvasBrowserState[]; review?: (request: Review) => void
  locate?: (id: string) => void; edit?: (ref: Reference) => void
}
export const ConnectionContext = createContext<Connections>({ sources: new Map(), states: [] })
export const useConnections = () => useContext(ConnectionContext)

export function releaseCanvas({ instance, request }: Pick<CanvasBrowserState, 'instance' | 'request'>): void {
  void window.kunGui?.canvasBrowser?.({ op: 'revoke', instance, request }).catch(() => undefined)
}
export function sameLinks(a: Reference[], b: Reference[]): boolean {
  return a.length === b.length && a.every((link, i) => link === b[i])
}

export function useCanvasConnections(board: Board, active: boolean) {
  const [sources] = useState<Sources>(() => new Map())
  const [states, setStates] = useState<CanvasBrowserState[]>([])
  const latest = useRef(board)
  useLayoutEffect(() => { latest.current = board }, [board])
  useLayoutEffect(() => window.kunGui?.onCanvasBrowserState?.(event => {
    if (!latest.current.cards.some(c => c.id === event.card && c.instance === event.instance) && event.phase !== 'ended') return
    setStates(previous => {
      const prior = previous.find(s => s.request === event.request)
      if ((!prior && event.phase === 'ended') || prior?.phase === 'ended') return previous
      const rest = previous.filter(s => s.request !== event.request)
      return [event, ...rest.filter(s => s.phase !== 'ended'), ...rest.filter(s => s.phase === 'ended').slice(0, 19)]
    })
  }), [])
  useLayoutEffect(() => {
    for (const state of states) {
      if (state.phase === 'ended') continue
      if (!active || !board.cards.some(c => c.id === state.receiver && c.threadId === state.threadId) ||
          !board.cards.some(c => c.id === state.card && c.instance === state.instance)) releaseCanvas(state)
    }
  }, [states, active, board.cards])
  useLayoutEffect(() => {
    if (!active) return
    const revoke = () => {
      for (const { instance } of latest.current.cards) {
        if (instance) void window.kunGui?.canvasBrowser?.({ op: 'revoke', instance }).catch(() => undefined)
      }
    }
    window.addEventListener('pagehide', revoke)
    return () => { window.removeEventListener('pagehide', revoke); revoke() }
  }, [active])
  return { states, sources }
}

export function receiptText(state: CanvasBrowserState, zh: boolean): string {
  switch (state.phase) {
    case 'pending': return zh ? '等待绑定' : 'Connecting'
    case 'reading': return state.code === 'dispatched' ? (zh ? '已派发 · 待复验' : 'Dispatched · verify') : (zh ? '正在查看' : 'Inspecting')
    case 'confirm': return zh ? '等待确认' : 'Needs approval'
    case 'acting': return zh ? '正在操作' : 'Acting'
    case 'ended': {
      switch (state.code) {
        case 'completed': return zh ? '本轮权限已释放' : 'Turn access released'
        case 'denied': return zh ? '已拒绝' : 'Denied'
        case 'manual_control': return zh ? '已接管' : 'Taken over'
        case 'result_unknown': return zh ? '结果未知 · 请勿重试' : 'Outcome unknown · do not retry'
        default: return zh ? '已断开 · 需重新连接' : 'Disconnected · reconnect'
      }
    }
  }
}
