import { useEffect, useState, type ReactElement } from 'react'
import { Brain, Check, ChevronRight, X } from 'lucide-react'
import { KubaiSquarePen as Pencil } from '../icons/kubai-main-icons'
import { useTranslation } from 'react-i18next'
import type { MemoryType } from '../../../../../kun/src/contracts/memory'
import type { AgentMemoryListEntry } from './AgentMemoryEntry'
import { agentPath } from './agent-client'
import { emitAgentMemoryUpdated } from './useRoomCompanionState'
import { roomRequestId, roomsRequest } from './rooms-client'
import { isLiveRun } from './room-turn-steps'
import { useRoomRunSteps } from './useRoomRunSteps'

const MEMORY_TYPE_KEYS: Record<MemoryType, string> = {
  preference: 'memoryKind_preference',
  decision: 'memoryKind_decision',
  fact: 'memoryKind_fact',
  episode: 'memoryKind_episode',
  relationship: 'memoryKind_relationship',
  insight: 'memoryKind_insight'
}

type LoadedMemory = {
  memoryId: string
  revision: number
  loading: boolean
  error?: string
  entry?: AgentMemoryListEntry
}

export function RoomTurnMemoryPill({
  roomId,
  runId,
  agentId: fallbackAgentId,
  onOpenMemory
}: {
  roomId: string
  runId: string
  agentId?: string
  onOpenMemory?: () => void
}): ReactElement | null {
  const { t } = useTranslation('common')
  const { data } = useRoomRunSteps(roomId, runId)
  const [open, setOpen] = useState(false)
  const [records, setRecords] = useState<Record<string, LoadedMemory>>({})
  const [editingId, setEditingId] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')

  const receipt = data?.memoryReceipt
  const agentId = data?.participantAgentId ?? fallbackAgentId
  const entries = receipt?.entries ?? []
  const entriesKey = entries.map((item) => `${item.memoryId}:${item.revision}`).join(',')

  useEffect(() => {
    setOpen(false)
    setRecords({})
    setEditingId(null)
    setDraft('')
    setSaveError('')
  }, [roomId, runId])

  useEffect(() => {
    if (!open || !agentId || !entriesKey) return
    let cancelled = false
    const targets = entries.slice(0, 8)
    for (const item of targets) {
      setRecords((current) => {
        if (current[item.memoryId]) return current
        return { ...current, [item.memoryId]: { memoryId: item.memoryId, revision: item.revision, loading: true } }
      })
      void roomsRequest<AgentMemoryListEntry>(`${agentPath(agentId)}/memories/${encodeURIComponent(item.memoryId)}`)
        .then((entry) => {
          if (cancelled) return
          setRecords((current) => ({
            ...current,
            [item.memoryId]: { memoryId: item.memoryId, revision: item.revision, loading: false, entry }
          }))
        })
        .catch(() => {
          if (cancelled) return
          setRecords((current) => ({
            ...current,
            [item.memoryId]: { memoryId: item.memoryId, revision: item.revision, loading: false, error: t('memoryCurrentUnavailable') }
          }))
        })
    }
    return () => { cancelled = true }
  }, [agentId, entriesKey, open, t])

  if (!data || isLiveRun(data) || !receipt || !entries.length) return null

  const saveEdit = async (item: LoadedMemory) => {
    const entry = item.entry
    const next = draft.trim()
    if (!agentId || !entry || !next || saving) return
    setSaving(true)
    setSaveError('')
    try {
      await roomsRequest(`${agentPath(agentId)}/memories/${encodeURIComponent(entry.memory.id)}`, 'PATCH', {
        content: next,
        clientRequestId: roomRequestId(),
        expectedFingerprint: entry.fingerprint
      })
      const refreshed = await roomsRequest<AgentMemoryListEntry>(`${agentPath(agentId)}/memories/${encodeURIComponent(entry.memory.id)}`)
      setRecords((current) => ({
        ...current,
        [entry.memory.id]: { memoryId: entry.memory.id, revision: refreshed.memory.revision ?? item.revision, loading: false, entry: refreshed }
      }))
      emitAgentMemoryUpdated(agentId)
      setEditingId(null)
      setDraft('')
    } catch (cause) {
      setSaveError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="room-turn-memory-wrap">
      <button
        type="button"
        className={`room-turn-memory-pill${open ? ' is-open' : ''}`}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <Brain size={13} aria-hidden="true" />
        <span>{t('directTurnMemoryUsed', { count: entries.length })}</span>
        <ChevronRight size={13} className="room-turn-memory-chevron" aria-hidden="true" />
      </button>

      {open ? (
        <section className="room-turn-memory-card" aria-label={t('memoryUsedTitle')}>
          <header className="room-turn-memory-header">
            <span>{t('memoryUsedTitle')}</span>
            {onOpenMemory ? (
              <button type="button" className="room-turn-memory-journal" onClick={onOpenMemory}>
                {t('directOpenMemoryJournal')}
              </button>
            ) : null}
          </header>
          <ul className="room-turn-memory-list">
            {entries.slice(0, 8).map((item) => {
              const state = records[item.memoryId]
              const entry = state?.entry
              const editing = editingId === item.memoryId
              return (
                <li key={item.memoryId} className="room-turn-memory-item">
                  {state?.loading ? (
                    <span className="room-turn-memory-muted">{t('roomsLoading')}</span>
                  ) : entry ? (
                    <>
                      <div className="room-turn-memory-item-head">
                        <span className="room-turn-memory-kind">{t(MEMORY_TYPE_KEYS[entry.memory.type] ?? 'memoryKind_fact')}</span>
                        {!editing && !entry.memory.deletedAt ? (
                          <button
                            type="button"
                            className="room-turn-memory-edit"
                            onClick={() => {
                              setEditingId(item.memoryId)
                              setDraft(entry.memory.content)
                              setSaveError('')
                            }}
                          >
                            <Pencil size={11} aria-hidden="true" />
                            <span>{t('agentsCorrect')}</span>
                          </button>
                        ) : null}
                      </div>
                      {editing ? (
                        <div className="room-turn-memory-editor">
                          <textarea
                            rows={2}
                            maxLength={4000}
                            value={draft}
                            disabled={saving}
                            aria-label={t('agentsMemoryContent')}
                            onChange={(event) => setDraft(event.target.value)}
                          />
                          <div className="room-turn-memory-editor-actions">
                            <button type="button" disabled={saving || !draft.trim()} onClick={() => void saveEdit(state)}>
                              <Check size={12} aria-hidden="true" />
                              <span>{t('agentsSave')}</span>
                            </button>
                            <button type="button" disabled={saving} onClick={() => { setEditingId(null); setDraft(''); setSaveError('') }}>
                              <X size={12} aria-hidden="true" />
                              <span>{t('roomsCancel')}</span>
                            </button>
                          </div>
                        </div>
                      ) : (
                        <p className="room-turn-memory-body">{entry.memory.content}</p>
                      )}
                    </>
                  ) : (
                    <span className="room-turn-memory-muted">{state?.error || t('memoryCurrentUnavailable')}</span>
                  )}
                </li>
              )
            })}
          </ul>
          {saveError ? <p role="alert" className="rooms-run-error">{saveError}</p> : null}
        </section>
      ) : null}
    </div>
  )
}
