import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowDown } from 'lucide-react'
import { KubaiLockKeyhole as Lock, KubaiRefresh as RefreshCw } from '../icons/kubai-main-icons'
import { useTranslation } from 'react-i18next'
import { RoomMemoryReceipt } from './RoomMemoryReceipt'
import { RoomMessageBody } from './RoomMessageBody'
import { RoomRunContextPanel, RoomRunFooterMetrics, RoomRunUsagePanel } from './RoomRunInspectorPanels'
import { buildRoomRunConversation, buildRoomRunTranscript } from './room-run-conversation'
import { loadRunItemContent, truncatedContentField } from './room-run-content'
import { presentRoomRunItems } from './room-run-presentation'
import { useRoomRun } from './useRoomRun'
import { formatDuration } from '../chat/message-timeline-tools'
import { TimelineFilePreviewWorkspaceProvider } from '../chat/timeline-file-preview-workspace'
import { ConversationTurn } from '../chat/MessageTimeline'
import { groupTurns, stableTurnKey } from '../chat/message-timeline-turns'
import { chatBlockFromItem } from '../../agent/kun-mapper-events'
import type { ChatBlock } from '../../agent/types'
import './rooms-runs.css'

const RUNNING_STATUSES = new Set(['queued', 'running', 'recovery_required'])
type InspectorTab = 'process' | 'context' | 'usage'

export function RoomRunInspector({
  roomId,
  runId,
  active = true,
  onOpenRun
}: {
  roomId: string
  runId: string
  active?: boolean
  onOpenRun?: (runId: string) => void
}) {
  const { t } = useTranslation('common')
  const state = useRoomRun(roomId, runId, active)
  const [tab, setTab] = useState<InspectorTab>('process')
  const [copied, setCopied] = useState(false)
  const [copyError, setCopyError] = useState('')
  const scroll = useRef<HTMLDivElement>(null)
  const anchor = useRef<{
    height: number
    top: number
    firstId?: string
  } | null>(null)
  const atBottom = useRef(true)
  const [away, setAway] = useState(false)
  const [loadedFields, setLoadedFields] = useState<Record<string, { field: string; text: string }>>({})
  const [loadingItemId, setLoadingItemId] = useState('')
  const [itemLoadError, setItemLoadError] = useState('')
  const itemRequest = useRef<AbortController | null>(null)

  useEffect(() => () => itemRequest.current?.abort(), [])
  useLayoutEffect(() => {
    setTab('process')
    setLoadedFields({})
    setLoadingItemId('')
    setItemLoadError('')
  }, [runId])

  useLayoutEffect(() => {
    if (!scroll.current || tab !== 'process') return
    if (anchor.current && anchor.current.firstId !== state.items[0]?.id) {
      scroll.current.scrollTop =
        anchor.current.top + scroll.current.scrollHeight - anchor.current.height
      anchor.current = null
    } else if (atBottom.current) {
      scroll.current.scrollTop = scroll.current.scrollHeight
    }
  }, [state.items, tab])

  const detail = state.detail
  const run = detail?.run
  const processing = run ? RUNNING_STATUSES.has(run.status) : false
  const displayItems = useMemo(() => {
    const patched = Object.keys(loadedFields).length
      ? state.items.map((item) => {
          const patch = loadedFields[item.id]
          return patch ? ({ ...item, [patch.field]: patch.text } as typeof item) : item
        })
      : state.items
    return presentRoomRunItems(patched)
  }, [state.items, loadedFields])
  const stepCount = useMemo(
    () => displayItems.filter((item) => item.kind === 'tool_call').length,
    [displayItems]
  )
  const conversation = buildRoomRunConversation(displayItems)
  const transcript = buildRoomRunTranscript(conversation, run?.input)
  const blocks = useMemo(() => {
    const mapped: ChatBlock[] = []
    for (const item of displayItems) {
      const block = chatBlockFromItem(item)
      if (block) mapped.push(block)
    }
    return mapped
  }, [displayItems])
  const turns = useMemo(() => groupTurns(blocks), [blocks])
  const hasUserBubble = turns.some((turn) => turn.user)
  const truncatedItems = useMemo(
    () =>
      displayItems.flatMap((item) => {
        const field = truncatedContentField(item)
        return field ? [{ id: item.id, kind: item.kind, toolName: item.toolName }] : []
      }),
    [displayItems]
  )
  const workspaceName = detail?.workspaceRoot?.replaceAll('\\', '/').split('/').filter(Boolean).at(-1)
  const startedDate = run?.startedAt ? new Date(run.startedAt) : null
  const startedClock = startedDate && !Number.isNaN(startedDate.getTime())
    ? startedDate.toLocaleTimeString([], { hourCycle: 'h23', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    : ''

  const loadFullItem = async (itemId: string) => {
    itemRequest.current?.abort()
    const controller = new AbortController()
    itemRequest.current = controller
    setLoadingItemId(itemId)
    setItemLoadError('')
    try {
      const loaded = await loadRunItemContent(roomId, runId, itemId, controller.signal)
      if (controller.signal.aborted) return
      setLoadedFields((current) => ({ ...current, [itemId]: loaded }))
    } catch (cause) {
      if (!controller.signal.aborted) setItemLoadError(String(cause))
    } finally {
      if (!controller.signal.aborted) setLoadingItemId('')
    }
  }

  const copyTranscript = async () => {
    setCopyError('')
    try {
      await navigator.clipboard.writeText(transcript)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1600)
    } catch {
      setCopyError(t('roomsRunCopyFailed'))
    }
  }

  return (
    <TimelineFilePreviewWorkspaceProvider workspaceRoot={detail?.workspaceRoot ?? ''} threadId={run?.threadId}>
    <section
      className="rooms-run-inspector"
      aria-label={t('roomsAgentSession')}
      data-run-id={runId}
    >
      {run && detail ? (
        <header className="rooms-run-header">
          <div className="rooms-run-header-top">
            <div className="rooms-run-title">
              <span className="rooms-run-agent">{run.memberLabel}</span>
              <span className={`rooms-run-status-pill is-${run.status}`}>
                <span className={`rooms-run-status-dot${processing ? ' is-running' : ''}`} aria-hidden="true" />
                <span>{t(`roomsRunStatus_${run.status}`, { defaultValue: run.status })}</span>
              </span>
            </div>
            <div className="rooms-run-actions" aria-label={t('roomsRunTranscriptActions')}>
              <button type="button" onClick={() => void copyTranscript()}>
                {copied ? t('roomsRunCopied') : t('roomsRunCopyTranscript')}
              </button>
            </div>
          </div>
          <div className="rooms-run-meta">
            {run.model ? <span className="rooms-run-model">{run.model}</span> : null}
            {workspaceName ? <span title={detail.workspaceRoot}>{workspaceName}</span> : null}
            {startedClock ? <span>{t('roomsRunStartedAt', { time: startedClock })}</span> : null}
            {run.elapsedMs !== undefined ? (
              <span className="rooms-run-elapsed">{formatDuration(run.elapsedMs)}</span>
            ) : null}
          </div>
          <div className="rooms-run-tabs" role="tablist" aria-label={t('roomsAgentSession')}>
            <button type="button" role="tab" aria-selected={tab === 'process'}
              className={tab === 'process' ? 'is-active' : undefined} onClick={() => setTab('process')}>
              <span>{t('roomsRunTabProcess')}</span>
              {stepCount > 0 ? <span className="rooms-run-tab-count">{stepCount}</span> : null}
            </button>
            <button type="button" role="tab" aria-selected={tab === 'context'}
              className={tab === 'context' ? 'is-active' : undefined} onClick={() => setTab('context')}>
              <span>{t('roomsRunTabContext')}</span>
            </button>
            <button type="button" role="tab" aria-selected={tab === 'usage'}
              className={tab === 'usage' ? 'is-active' : undefined} onClick={() => setTab('usage')}>
              <span>{t('roomsRunTabUsage')}</span>
            </button>
          </div>
        </header>
      ) : null}

      <div
        ref={scroll}
        className="rooms-run-scroll"
        onScroll={(event) => {
          atBottom.current =
            event.currentTarget.scrollHeight -
              event.currentTarget.scrollTop -
              event.currentTarget.clientHeight <
            80
          setAway(!atBottom.current)
        }}
      >
        {state.loading ? (
          <p className="rooms-run-note">{t('roomsLoading')}</p>
        ) : null}
        {run && detail && tab === 'context' ? (
          <RoomRunContextPanel detail={detail} />
        ) : null}
        {run && detail && tab === 'usage' ? (
          <RoomRunUsagePanel run={run} />
        ) : null}
        {run && detail && tab === 'process' ? (
          <>
            {run.error || run.reason ? (
              <p
                className={run.error ? 'rooms-run-error' : 'rooms-run-note'}
                role={run.error ? 'alert' : undefined}
              >
                {run.error || run.reason}
              </p>
            ) : null}

            {run.mergedIntoRunId ? (
              <p className="rooms-run-note">
                {t('directSteered')}
                {onOpenRun ? (
                  <>
                    {' · '}
                    <button
                      type="button"
                      className="rooms-run-secondary"
                      onClick={() => onOpenRun(run.mergedIntoRunId!)}
                    >
                      {t('roomsViewAgentSession')}
                    </button>
                  </>
                ) : null}
              </p>
            ) : null}

            {detail.availability.status !== 'available' ? (
              <p className="rooms-run-unavailable">
                {t(`roomsRunAvailability_${detail.availability.status}`)}
                {detail.availability.reason ? ` · ${detail.availability.reason}` : ''}
              </p>
            ) : null}

            <RoomMemoryReceipt context={detail.context} agentId={run.participantAgentId} />

            {run.input && !hasUserBubble ? (
              <div className="rooms-run-user-bubble">
                <RoomMessageBody body={run.input} attachmentIds={run.attachmentIds} />
              </div>
            ) : null}

            {state.hasEarlier ? (
              <button
                type="button"
                className="rooms-run-secondary"
                disabled={state.moreBusy}
                onClick={() => {
                  if (scroll.current)
                    anchor.current = {
                      height: scroll.current.scrollHeight,
                      top: scroll.current.scrollTop,
                      firstId: state.items[0]?.id
                    }
                  void state.loadEarlier()
                }}
              >
                {t(
                  state.moreBusy
                    ? 'roomsLoading'
                    : state.hasGap
                      ? 'roomsRunLoadGap'
                      : 'roomsRunEarlier'
                )}
              </button>
            ) : null}

            {state.itemsAvailability &&
            state.itemsAvailability.status !== 'available' &&
            state.itemsAvailability.status !== detail.availability.status ? (
              <p className="rooms-run-unavailable">
                {t(`roomsRunAvailability_${state.itemsAvailability.status}`)}
                {state.itemsAvailability.reason
                  ? ` · ${state.itemsAvailability.reason}`
                  : ''}
              </p>
            ) : null}

            <div className="rooms-run-turns">
              {turns.map((turn, index) => (
                <ConversationTurn
                  key={stableTurnKey(turn, index)}
                  turn={turn}
                  isProcessing={processing && index === turns.length - 1}
                  liveReasoning=""
                  live=""
                  durationMs={index === turns.length - 1 ? run.elapsedMs : undefined}
                  threadId={run.threadId}
                  filePreviewWorkspaceRoot={detail.workspaceRoot ?? ''}
                  viewportRef={scroll}
                  compactCards
                  allowMainThreadActions={false}
                  allowRecoveryContinue={false}
                />
              ))}
            </div>

            {truncatedItems.length ? (
              <div className="rooms-run-truncated">
                <p className="rooms-run-note">{t('roomsRunTruncatedNote')}</p>
                {truncatedItems.map((entry) => (
                  <button
                    key={entry.id}
                    type="button"
                    className="rooms-run-secondary"
                    disabled={Boolean(loadingItemId)}
                    onClick={() => void loadFullItem(entry.id)}
                  >
                    {t(loadingItemId === entry.id ? 'roomsLoading' : 'roomsRunFullContent')}
                    {' · '}
                    {entry.toolName ?? t(`roomsRunItem_${entry.kind}`, { defaultValue: entry.kind })}
                  </button>
                ))}
              </div>
            ) : null}
            {itemLoadError ? (
              <p role="alert" className="rooms-run-error">
                {itemLoadError}
              </p>
            ) : null}

            {!state.items.length &&
            !state.error &&
            state.itemsAvailability?.status === 'available' ? (
              <p className="rooms-run-note">{t('roomsRunNoItems')}</p>
            ) : null}
          </>
        ) : null}

        {state.error || state.streamError || copyError ? (
          <p role="alert" className="rooms-run-error">
            {state.error || state.streamError || copyError}
          </p>
        ) : null}
        {state.error || state.streamError ? (
          <button type="button" className="rooms-run-secondary" onClick={state.refresh}>
            <RefreshCw size={13} />
            {t('roomsRefresh')}
          </button>
        ) : null}
      </div>

      {away && tab === 'process' && state.items.length ? (
        <button
          type="button"
          className="rooms-run-latest rooms-run-secondary"
          onClick={() => {
            if (scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight
            atBottom.current = true
            setAway(false)
          }}
        >
          <ArrowDown size={13} />
          {t('roomsRunScrollToBottom')}
        </button>
      ) : null}

      <footer className="rooms-run-readonly-footer">
        {run ? <RoomRunFooterMetrics run={run} stepCount={stepCount} /> : null}
        <div className="rooms-run-readonly-note">
          <Lock size={12} strokeWidth={1.9} />
          <span>{t('roomsRunReadOnlyFooter')}</span>
        </div>
      </footer>
    </section>
    </TimelineFilePreviewWorkspaceProvider>
  )
}
