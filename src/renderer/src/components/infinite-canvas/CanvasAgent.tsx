import { useStreamPriority, type DetailLevel } from './canvas-stream'
import { AttentionContext, labels } from './canvas-attention'
import { memo, useContext, useMemo, useEffect, useLayoutEffect, useRef, useState, type ReactElement } from 'react'
import { ExternalLink, Square } from 'lucide-react'
import { KubaiArrowUp as ArrowUp, KubaiPlus as Plus, KubaiRefresh as RefreshCw } from '../icons/kubai-main-icons'
import { useTranslation } from 'react-i18next'
import type { ChatBlock, NormalizedThread } from '../../agent/types'
import { formatRuntimeError } from '../../lib/format-runtime-error'
import { useChatStore } from '../../store/chat-store'
import { createClientTurnRequestId } from '../../store/chat-store-thread-actions-support'
import { splitThink } from '../chat/message-timeline-turns'
import { useWorkerTranscript, workerTurnRunning } from '../workers/use-worker-transcript'
import {
  canvasMode, canvasThread, createCanvasThread, listCanvasThreads, runCanvasCommand, unavailable
} from './canvas-agent-session'
import { useConnections, sameLinks, receiptText, releaseCanvas, type Packet } from './canvas-connections'
import { reserveBrowser, sentExcerpts, withAttachments } from './canvas-packets'
import type { Reference } from './canvas-model'
import { activityReceipt, activityText, failureReason, internalText, localFile, noticeBlock, pendingRequests } from './canvas-activity'
import { ActivityBar, answerKey, CanvasActivity, CanvasAnswer, type AgentView } from './CanvasActivity'
import { genUiRefFromBlock } from '../../app-surfaces/app-surface-tool-meta'
import { CanvasWidget } from './CanvasWidget'
import { ToolApproval } from './CanvasConsent'
import './canvas-agent.css'

type CanvasAgentProps = {
  branch?: boolean
  hidden?: boolean
  pinned?: boolean
  focused?: boolean
  detailLevel?: DetailLevel
  title?: string
  focusWindow?: () => void
  root: string
  id: string
  active: boolean
  threadId?: string
  draft: string
  links?: Reference[]
  attachments?: ReactElement
  onSent?: (packet: Packet) => void
  onDraft: (draft: string) => void
  onThread: (threadId: string, title: string) => void
  onOpen: (threadId: string) => void
  onTeam?: (managerId: string) => void
}

type Card = CanvasAgentProps & { zh: boolean }

export function CanvasAgent(props: CanvasAgentProps): ReactElement {
  const { i18n } = useTranslation('common')
  const ready = useChatStore(state => state.runtimeConnection === 'ready')
  const zh = i18n.language?.startsWith('zh')
  return (
    <div className="canvas-agent" inert={!props.active} aria-hidden={!props.active}
      onKeyDown={event => event.stopPropagation()} onKeyUp={event => event.stopPropagation()}>
      {props.active && (ready && props.root.trim()
        ? <Session key={JSON.stringify([props.root, props.id, props.threadId])} {...props} zh={zh} />
        : <div className="canvas-agent-empty" role="alert">{zh ? '请检查目录及运行时连接。' : 'Check the folder and runtime connection.'}</div>)}
    </div>
  )
}

// The parent owns persistence. Late callbacks must never write through a reused
// card id, an inactive canvas, or a stale copy of a cross-card draft.
function useCurrentCard(props: Card) {
  const ref = useRef<Card | null>(null)
  useLayoutEffect(() => {
    ref.current = props
    return () => { ref.current = null }
  }, [props])
  return ref
}

function Session(props: Card): ReactElement {
  const { root, threadId, zh } = props
  const card = useCurrentCard(props)
  const [thread, setThread] = useState<NormalizedThread>()
  const [choices, setChoices] = useState<NormalizedThread[]>()
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [creating, setCreating] = useState(false)
  const creatingRef = useRef(false)

  useEffect(() => {
    let current = true
    setError('')
    setChoices(undefined)
    async function load(): Promise<void> {
      if (threadId) {
        try {
          const bound = await canvasThread(root, threadId)
          if (!current) return
          if (bound) { setThread(bound); return }
          setError(unavailable(zh))
        } catch (cause) {
          if (!current) return
          // A deleted binding usually yields HTTP 404. Offer another session.
          setError(formatRuntimeError(cause))
        }
      }
      const list = await listCanvasThreads(root)
      if (current) setChoices(list)
    }
    void load().catch(cause => { if (current) setError(formatRuntimeError(cause)) })
    return () => { current = false }
  }, [root, threadId, attempt, zh])

  function bind(target: NormalizedThread): void {
    card.current?.onThread(target.id, target.title)
  }

  async function create(): Promise<void> {
    if (creatingRef.current || !card.current) return
    creatingRef.current = true
    setCreating(true)
    setError('')
    try {
      const created = await createCanvasThread(root, () => !!card.current, zh)
      if (created) bind(created)
    } catch (cause) {
      if (card.current) setError(formatRuntimeError(cause))
    } finally {
      creatingRef.current = false
      if (card.current) setCreating(false)
    }
  }

  if (thread) return <Conversation {...props} thread={thread} />
  if (props.branch && !threadId) return <div className="canvas-agent-log">
    <strong>{zh ? '独立追问 · 尚未发送' : 'Separate question · not sent'}</strong>
    {props.attachments}
    <textarea aria-label={zh ? '追问草稿' : 'Question draft'} rows={4} style={{ width: '100%', padding: 12 }}
      value={props.draft} onChange={e => props.onDraft(e.target.value)} />
    <button className="canvas-agent-new" disabled={creating} onClick={() => void create()}>
      <Plus />{zh ? '新建独立会话并检查草稿' : 'Create separate session and review draft'}</button>
    {error && <div role="alert">{error}</div>}
    {error && choices?.map(row => <button key={row.id} className="canvas-agent-choice" disabled={creating}
      onClick={() => bind(row)}>{zh ? '改用已有会话：' : 'Use existing session: '}{row.title}</button>)}
  </div>
  const refresh = zh ? '刷新会话' : 'Refresh sessions'
  return <>
    <div className="canvas-agent-bar">
      <span>{zh ? '当前目录的 Code 会话' : 'Code sessions in this folder'}</span>
      <button type="button" title={refresh} aria-label={refresh} disabled={creating}
        onClick={() => setAttempt(n => n + 1)}><RefreshCw /></button>
    </div>
    {error && <div role="alert">{error}</div>}
    <div className="canvas-agent-log">
      {(!threadId || choices || error) && <button type="button" className="canvas-agent-new" disabled={creating}
        onClick={() => void create()}><Plus />{creating ? (zh ? '创建中…' : 'Creating…') : (zh ? '新建会话' : 'New session')}</button>}
      {choices?.map(row => <button key={row.id} type="button" className="canvas-agent-choice" title={row.title}
        disabled={creating} onClick={() => bind(row)}><span>{row.title}</span><small>{row.updatedAt.slice(0, 10)}</small></button>)}
      {!choices && !error && <div className="canvas-agent-empty">{zh ? '加载中…' : 'Loading…'}</div>}
      {choices?.length === 0 && <div className="canvas-agent-empty">{zh ? '暂无会话' : 'No sessions yet'}</div>}
    </div>
    <Composer {...props} />
  </>
}

function messageText(block: ChatBlock, zh: boolean): string | undefined {
  if (noticeBlock(block)) return
  switch (block.kind) {
    case 'user': return block.text
    case 'assistant': return assistantText(block.text)
    case 'system': return block.runtimeError ? failureReason(block.text) || (zh ? '运行错误' : 'Runtime error') : activityText(block.text)
    case 'tool': return block.meta?.toolCallSuppressed ? undefined : activityReceipt(block, zh)
    case 'approval': return activityText(block.errorMessage ?? block.summary)
    case 'user_input': return block.status !== 'pending' ? activityText(block.errorMessage ?? block.questions.map(item => item.question).join('\n')) : undefined
    case 'review': return activityText(block.reviewText || block.title)
  }
}

// The approval sheet must show the exact edit. If it needs redaction, the
// user must review it in Code rather than authorize a partial preview here.
function safeApprovalText(args: unknown): boolean {
  if (typeof args === 'string') return activityText(args) === args
  if (!args || typeof args !== 'object') return true
  return Object.values(args).every(safeApprovalText)
}

function assistantText(raw: string) {
  const { content } = splitThink(raw)
  return internalText(content) ? '' : content
}

type TranscriptProps = Pick<ReturnType<typeof useConnections>, 'states' | 'locate'> & {
  hidden: boolean; paused: boolean; pinned: boolean; log: React.RefObject<HTMLDivElement | null>; follow: React.RefObject<boolean>
  detail: ReturnType<typeof useWorkerTranscript>['detail']; live?: string; running: boolean; zh: boolean
  id: string; threadId: string; openInCode: () => void
}

// Provider snapshots can recreate every object even when only the live tail
// changed. Compare plain text rows by value; rich blocks require fresh metadata.
const TranscriptRow = memo(function TranscriptRow({ block, zh, origin, locate }: {
  block: ChatBlock; zh: boolean; origin?: TranscriptProps['states'][number]; locate?: TranscriptProps['locate']
}) {
  const text = messageText(block, zh)
  const sent = block.kind === 'user' && text ? sentExcerpts(text) : undefined
  return !!text && <div className="canvas-agent-message" data-kind={block.kind}
    data-error={(block.kind === 'tool' && block.status === 'error') || (block.kind === 'system' && !!block.code)}>
    <span data-message-id={block.id}>{sent?.draft ?? text}</span>
    {sent && <details className="ic-sent-excerpts">
      <summary>{zh ? `已发送附件 · ${sent.excerpts.length}` : `Sent attachments · ${sent.excerpts.length}`}</summary>
      {sent.excerpts.map((item, index) => <section key={index}>
        <small>{item.source === 'selected browser' ? (zh ? '本轮浏览器' : 'Selected browser') : (zh ? '快照' : 'Snapshot')}
          {item.captured && ` · ${item.captured}`}</small>
        <div data-message-id={`${block.id}:excerpt:${index}`}>{item.content}</div>
      </section>)}
    </details>}
    {origin && <button className="ic-view-receipt" title={origin.origin} onClick={() => locate?.(origin.card)}>
      {zh ? '定位' : 'Locate'}</button>}
  </div>

}, (prev, next) => {
  if (prev.zh !== next.zh || prev.origin !== next.origin || prev.locate !== next.locate) return false
  const a = prev.block, b = next.block
  return a === b || (a.kind === 'assistant' && b.kind === 'assistant' && a.text === b.text && a.id === b.id)
})

// Keep the log, composer and subscription mounted. Cold cards need no rows;
// give a warm card time to come back through the viewport before evicting it.
const Transcript = memo(function Transcript({ log, follow, hidden, paused, pinned, detail: snapshot, live: tail, running, zh, states, locate,
  id, threadId, openInCode }: TranscriptProps) {
  const position = useRef(0)
  const [cold, setCold] = useState(paused && !pinned)
  const deferred = paused && cold && !pinned
  const detail = deferred ? null : snapshot
  const live = deferred ? undefined : tail
  useEffect(() => {
    if (!paused || pinned) { setCold(false); return }
    if (cold) return
    const timer = window.setTimeout(() => {
      const el = log.current
      if (!el || !follow.current || el.querySelector('details[open], .ic-live-card [aria-expanded=true], :focus')) return
      const selection = window.getSelection()
      if (selection && !selection.isCollapsed && selection.containsNode(el, true)) return
      setCold(true)
    }, 2400)
    return () => window.clearTimeout(timer)
  }, [paused, pinned, cold, follow, log])
  useLayoutEffect(() => {
    if (!paused && !hidden && log.current && follow.current) log.current.scrollTop = log.current.scrollHeight
  }, [paused, hidden, detail, follow, log])
  useLayoutEffect(() => {
    if (!paused && !hidden && log.current && !follow.current) log.current.scrollTop = position.current
  }, [paused, hidden, follow, log])
  const history = useMemo(() => detail?.blocks.map(block => {
    const widget = block.kind === 'tool' && block.status === 'success' && !!block.meta?.genUi && genUiRefFromBlock(block)
    if (widget) return <CanvasWidget key={JSON.stringify([block.id, threadId, widget.widgetId])}
      threadId={threadId} widget={widget} zh={zh} />
    const origin = block.kind === 'tool' && block.turnId && block.meta?.toolName === 'browser_use'
      ? states.find(s => s.receiver === id && s.threadId === threadId && s.turnId === block.turnId) : undefined
    return <TranscriptRow key={block.id} block={block} zh={zh} origin={origin} locate={origin ? locate : undefined} />
  }), [detail?.blocks, zh, states, id, threadId, locate])
  return (
    <div className="canvas-agent-log" hidden={hidden} ref={log} aria-label={zh ? '会话消息' : 'Session messages'} role="log" onScroll={({ currentTarget: el }) => {
      if (paused || hidden) return
      position.current = el.scrollTop
      follow.current = el.scrollHeight - el.clientHeight - el.scrollTop < 32
    }}>
      {detail?.hasMoreHistory && <button type="button" onClick={openInCode}>
        {zh ? '在 Code 中查看完整历史' : 'Full history in Code'}</button>}
      {history}
      {live && <div className="canvas-agent-message" data-kind="assistant">{live}</div>}
      {detail && !detail.blocks.length && !live && !running && <div className="canvas-agent-empty">
        {zh ? '发送第一条消息' : 'Send the first message'}</div>}
    </div>
  )
}, (prev, next) => prev.hidden === next.hidden && prev.paused === next.paused && prev.pinned === next.pinned &&
  (next.hidden || (next.paused && !next.pinned)))

function progress(blocks: ChatBlock[], turnId: string | undefined, zh: boolean, pending?: ChatBlock, live?: string) {
  let text = pending ? (zh ? '需要你 · 放大查看待办' : 'Needs you · Zoom in to review') : live
  let tool = ''
  for (let i = blocks.length - 1; i >= 0 && (!text || !tool); --i) {
    const block = blocks[i]
    if (turnId && block.turnId && turnId !== block.turnId) continue
    if (block.kind === 'user') break
    if (!text && block.kind === 'assistant') text = messageText(block, zh)
    if (!tool && block.kind === 'tool') tool = messageText(block, zh) || ''
  }
  return { text: text && activityText(text).trim().slice(0, 180), tool }
}

function Conversation(props: Card & { thread: NormalizedThread }): ReactElement {
  const { root, thread, draft, zh } = props
  const { review, states, locate } = useConnections()
  const receipt = states.find(state => state.receiver === props.id && state.threadId === thread.id)
  const card = useCurrentCard(props)
  const [editing, setEditing] = useState(false)
  const [view, setView] = useState<AgentView>('chat')
  const compact = !!props.focusWindow && !!props.detailLevel && props.detailLevel !== 'full' && !editing
  const { log, outside, delay } = useStreamPriority(props.id, !!props.hidden, compact, !!props.focused || editing)
  const { detail, loading, error, refresh, refreshLive } = useWorkerTranscript(thread.id, undefined, delay)
  const follow = useRef(true)
  const locked = useRef(false)
  const retry = useRef<{ text: string; requestId: string } | undefined>(undefined)
  const [action, setAction] = useState<'send' | 'stop'>()
  const [failure, setFailure] = useState('')
  const running = !!detail && workerTurnRunning(detail)
  const turnId = running ? detail?.activeTurn?.id ?? detail?.latestTurnId : undefined
  const requests = running && detail ? pendingRequests(detail.blocks, turnId) : []
  const pending = requests[0]
  const waiting = !!pending
  const report = useContext(AttentionContext)
  const phase = waiting ? 'waiting' : running ? 'running'
    : detail?.latestTurnStatus === 'failed' ? 'failed'
    : detail?.latestTurnStatus === 'completed' ? 'completed' : undefined
  const reportedTurn = turnId ?? detail?.latestTurnId
  const start = detail?.latestTurnStartedAtMs
  const startedAt = turnId && (!detail?.latestTurnId || turnId === detail.latestTurnId) &&
    typeof start === 'number' && Number.isFinite(start) && start > 0 ? start : undefined
  useEffect(() => {
    report(props.id, phase, startedAt, reportedTurn)
  }, [report, props.id, phase, startedAt, reportedTurn])
  useEffect(() => () => report(props.id), [report, props.id])
  const summary = compact && detail && !outside
  const paused = outside || !!summary
  const raw = outside || (summary ? props.detailLevel === 'far' : view !== 'chat') ? undefined : detail?.liveProjection?.assistant?.text
  const live = useMemo(() => raw && assistantText(raw), [raw])
  const preview = useMemo(() => summary && props.detailLevel === 'near' && detail
    ? progress(detail.blocks, turnId ?? detail.latestTurnId, zh, pending, live) : undefined,
    [summary, props.detailLevel, detail, turnId, zh, pending, live])
  const mode = canvasMode(thread)
  const open = zh ? '在 Code 中打开' : 'Open in Code'
  const status = action === 'send' ? (zh ? '发送中…' : 'Sending…') : action === 'stop' ? (zh ? '停止中…' : 'Stopping…')
    : waiting ? (zh ? '等待确认' : 'Needs input') : running ? (zh ? '运行中' : 'Running')
    : loading ? (zh ? '加载中…' : 'Loading…') : detail?.latestTurnStatus === 'failed' ? (zh ? '运行失败' : 'Failed')
    : phase === 'completed' ? (zh ? '已完成' : 'Done') : (zh ? '空闲' : 'Idle')

  useEffect(() => {
    const el = log.current?.closest('.canvas-agent')
    if (!el) return
    const track = (e: Event) => setEditing(e.type === 'focusin' && !!(e.target as Element).closest('textarea, input, [contenteditable=true], .ic-live-card'))
    el.addEventListener('focusin', track)
    el.addEventListener('focusout', track)
    return () => {
      el.removeEventListener('focusin', track)
      el.removeEventListener('focusout', track)
    }
  }, [log])

  function openInCode(): void {
    if (!card.current) return
    // Only explicit Open may touch the inventory. A newly created or older
    // session may not be in the sidebar's loaded page when Code selects it.
    useChatStore.setState(state => state.threads.some(row => row.id === thread.id)
      ? state : { threads: [thread, ...state.threads] })
    card.current?.onOpen(thread.id)
  }

  async function submit(stop = false, packet?: Packet): Promise<void> {
    const text = packet ? withAttachments(draft.trim(), packet) : draft.trim()
    const current = () => !!card.current && (stop || (card.current.draft === draft &&
      sameLinks(packet?.original ?? props.links ?? [], card.current.links ?? [])))
    if (locked.current || !current() || !detail || (stop ? !turnId : running || !draft.trim() || error)) return
    if (!stop && props.links?.length && !packet) {
      review?.({ receiver: props.id, thread: thread.id, draft, original: props.links, send: approved => void submit(false, approved) })
      return
    }
    locked.current = true
    setAction(stop ? 'stop' : 'send')
    setFailure('')
    let reservation: Awaited<ReturnType<typeof reserveBrowser>>
    try {
      if (packet) reservation = await reserveBrowser(packet, root, props.id, thread.id, zh)
      if (!current()) return
      if (stop && receipt && receipt.phase !== 'ended') releaseCanvas(receipt)
      const command = stop && turnId ? { turnId } : !reservation && retry.current?.text === text ? retry.current
        : { text, requestId: reservation?.request ?? createClientTurnRequestId() }
      if ('text' in command && !reservation) retry.current = command
      const result = await runCanvasCommand(root, thread.id, command, current, zh)
      if (card.current) refreshLive()
      if (!result) return
      retry.current = undefined
      if (result.status === 'failed' || result.status === 'aborted') {
        if (card.current) setFailure(zh ? '运行未成功，已保留草稿。' : 'Turn did not succeed. Draft kept.')
        return
      }
      // From admission onwards the runtime owns release, including turn failure.
      reservation = undefined
      follow.current = true
      if (packet) props.onSent?.(packet)
      if (card.current?.draft === draft) card.current.onDraft('')
    } catch (cause) {
      if (card.current) setFailure(formatRuntimeError(cause))
    } finally {
      if (reservation) releaseCanvas(reservation)
      locked.current = false
      if (card.current) setAction(undefined)
    }
  }

  const request = requests.length === 1 && !error ? pending : undefined
  const approval = !paused && request?.kind === 'approval' && turnId && receipt?.turnId === turnId && receipt.phase !== 'ended' &&
    request.turnId === turnId && (request.toolName === 'browser_use' || request.toolName === 'edit') &&
    activityText(request.summary) === request.summary &&
    (request.toolName !== 'edit' || (typeof request.action?.arguments?.path === 'string' &&
      localFile(request.action.arguments.path, root) && safeApprovalText(request.action.arguments))) && request
  const identity = request?.kind === 'user_input' ? answerKey(request, detail?.activeTurn?.id) : undefined
  const inCode = <button type="button" className="canvas-agent-wait" onClick={openInCode}>
    {zh ? '在 Code 中处理待确认事项' : 'Respond in Code'} <ExternalLink /></button>
  return <>
    {summary && <button type="button" className="ic-summary" data-phase={phase}
      onPointerDown={e => e.preventDefault()} onClick={props.focusWindow}>
      <span><i />{phase ? labels[phase][zh ? 0 : 1] : status}</span>
      <strong>{activityText(props.title || thread.title) || 'Agent'}</strong>
      {(error || failure) && <small>{zh ? '操作未完成，请放大查看' : 'Action incomplete · Zoom in to review'}</small>}
      {preview?.text && <small>{preview.text}</small>}
      {preview?.tool && <code>{preview.tool}</code>}
    </button>}
    <div className="canvas-agent-bar">
      <span role="status" data-running={running} data-error={detail?.latestTurnStatus === 'failed'}><i />{status}</span>
      <small>{mode === 'agent' ? 'Agent' : mode === 'plan' ? 'Plan' : 'Auto'} · {thread.model}</small>
      {props.onTeam && <button type="button" onClick={() => props.onTeam?.(thread.id)}>{zh ? '团队' : 'Team'}</button>}
      <button type="button" title={open} aria-label={open} onClick={openInCode}><ExternalLink /></button>
    </div>
    <ActivityBar view={view} select={setView} zh={zh} needs={requests.length} blocks={paused ? undefined : detail?.blocks} />
    <Transcript hidden={view !== 'chat'} paused={paused} pinned={!!props.pinned} log={log} follow={follow} detail={detail} live={live} running={running} zh={zh}
      states={states} locate={locate} id={props.id} threadId={thread.id} openInCode={openInCode} />
    {!paused && view !== 'chat' && detail && <CanvasActivity key={view} view={view} detail={detail} root={root} zh={zh} open={openInCode} />}
    {receipt && <div className="ic-receipt" data-phase={receipt.phase} data-code={receipt.code}>
      <button onClick={() => locate?.(receipt.card)} title={receipt.origin}>{receiptText(receipt, zh)} · {receipt.origin}</button>
      {receipt.phase !== 'ended' && <button onClick={() => releaseCanvas(receipt)}>{zh ? '断开' : 'Disconnect'}</button>}
    </div>}
    {approval ? <ToolApproval key={approval.approvalId} block={approval} root={root}
      session={activityText(thread.title)} zh={zh} refresh={refreshLive} fallback={inCode} />
      : identity && request?.kind === 'user_input' ? <CanvasAnswer key={identity} identity={identity} block={request}
        root={root} threadId={thread.id} paused={paused || !!action} zh={zh} fallback={inCode} refresh={refreshLive} />
      : waiting && inCode}
    {(failure || error) && <div role="alert"><span>{activityText(failure || error || '')}</span> {error &&
      <button type="button" onClick={refresh}>{zh ? '重试' : 'Retry'}</button>}</div>}
    <Composer {...props} busy={!!action} send={detail && !running && !error ? () => void submit() : undefined}
      stop={turnId ? () => void submit(true) : undefined} />
  </>
}

function Composer({ draft, zh, onDraft, busy, send, stop, attachments }: Card & {
  busy?: boolean; send?: () => void; stop?: () => void
}): ReactElement {
  const placeholder = zh ? '给 Agent 发消息' : 'Message Agent'
  const label = stop ? (zh ? '停止' : 'Stop') : (zh ? '发送' : 'Send')
  const hasText = !!draft.trim()
  return <>{attachments}<div className="canvas-agent-composer">
    <textarea rows={2} value={draft} placeholder={placeholder} aria-label={placeholder}
      onChange={event => onDraft(event.currentTarget.value)} onKeyDown={event => {
        if (event.defaultPrevented || !send || event.key !== 'Enter' || event.shiftKey || event.altKey ||
          event.nativeEvent.isComposing || event.keyCode === 229) return
        event.preventDefault()
        if (hasText && !event.repeat && !busy) send?.()
      }} />
    <div className="canvas-agent-actions">
      <span>{hasText && (zh ? '未发送' : 'Unsent')}</span>
      <button type="button" className={stop ? 'canvas-agent-stop' : 'canvas-agent-submit'}
        aria-label={label} title={label} disabled={busy || (!stop && (!send || !hasText))}
        onClick={stop ?? send}>{stop ? <Square fill="currentColor" /> : <ArrowUp />}<span>{label}</span></button>
    </div>
  </div></>
}
