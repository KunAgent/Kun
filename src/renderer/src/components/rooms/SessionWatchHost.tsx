import { lazy, Suspense, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ListChecks } from 'lucide-react'
import { KUN_DEFAULT_AGENT_ID } from '@shared/rooms-api'
import { roomsRequest } from './rooms-client'
import { openSessionWatch, useWatchStore, watchAvailable } from './session-watch'
import { useWatchCounts } from './useWatchCounts'
import './session-watch.css'

const Panel = lazy(() => import('./SessionWatchPanel'))

// The sidebar may be collapsed, and its chat shortcut may fall back to another
// agent. Subscribe only to the actual Kun binding, without creating a chat.
function useBoundWatchRoom(enabled: boolean, expected?: string) {
  const [bound, setBound] = useState('')
  useEffect(() => {
    setBound('')
    if (!enabled) return
    const controller = new AbortController()
    void roomsRequest<{ roomId?: string; agentId?: string }>('/v1/agents/chat-entry', 'GET', undefined, controller.signal)
      .then(entry => {
        if (!controller.signal.aborted && entry.agentId === KUN_DEFAULT_AGENT_ID && entry.roomId &&
          (!expected || expected === entry.roomId)) setBound(entry.roomId)
      }, () => undefined)
    return () => controller.abort()
  }, [enabled, expected])
  return enabled ? bound : ''
}

export function SessionWatchHost({ onOpenThread, runtimeReady }: {
  onOpenThread: (id: string, turnId?: string) => Promise<void>; runtimeReady: boolean
}) {
  const enabled = runtimeReady && watchAvailable()
  const initialized = useWatchStore(state => state.counts?.roomId)
  const bound = useBoundWatchRoom(enabled)
  useWatchCounts(enabled ? initialized || bound || null : null)
  useEffect(() => {
    if (!enabled) useWatchStore.setState({ counts: null, intent: null })
  }, [enabled])
  const intent = useWatchStore(state => state.intent)
  if (!intent || !enabled) return null
  return <Suspense fallback={null}><Panel key={JSON.stringify(intent)} intent={intent} onOpenThread={onOpenThread}
    onClose={() => useWatchStore.setState({ intent: null })} /></Suspense>
}

export function SessionWatchEntry({ roomId }: { roomId: string }) {
  const { t } = useTranslation('common')
  const bound = useBoundWatchRoom(watchAvailable(), roomId)
  const counts = useWatchStore(state => state.counts?.roomId === roomId ? state.counts : null)
  if (bound !== roomId) return null
  const hint = counts?.needs ? t('roomsHandoffsNeeds', { count: counts.needs })
    : counts?.active ? t('watch.active', { count: counts.active }) : t('watch.entry')
  return <button type="button" className="session-watch-entry" onClick={() => openSessionWatch({ roomId })}
    title={`${t('watch.title')} · ${hint}`} aria-label={`${t('watch.title')} · ${hint}`}>
    <ListChecks size={16} aria-hidden="true" /><span>{t('watch.title')}</span>
    {counts?.needs ? <small aria-hidden="true">{counts.needs}</small> : null}
  </button>
}
