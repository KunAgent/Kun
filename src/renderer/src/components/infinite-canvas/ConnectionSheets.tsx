import { useEffect, useRef, useState, type ReactElement } from 'react'
import { ArrowDown, Link2 } from 'lucide-react'
import { KubaiGlobe as Globe2, KubaiRefresh as RefreshCw } from '../icons/kubai-main-icons'
import { canvasExcerpt } from '@shared/canvas-redaction'
import { cardName, Sheet } from './canvas-controls'
import { collectEvidence, defaultFields, describeEvidence, type Evidence, type Selection } from './canvas-evidence'
import { sameLinks, useConnections, type Packet, type Review } from './canvas-connections'
import { checkLiveSources, refreshPacket, takeSnapshot } from './canvas-packets'
import { returnTargets, type BranchSnapshot } from './canvas-branches'
import { RoomExcerptDraft } from '../rooms/RoomExcerptDraft'
import { inkId, type Board, type Card, type LinkMode, type Reference } from './canvas-model'
import './canvas-connections.css'

type Props = { board: Board; zh: boolean; close: () => void }
type LinkProps = Props & {
  from: string; initial?: Selection; existing?: Reference; insert: (link: Reference) => void
  branch?: (snapshot: BranchSnapshot, parent?: Card) => void
  openIsolated: (url: string) => void
}
const NEW = 'create-session'

export function ReferenceSheet({ board, from, initial, existing, insert, zh, close, openIsolated, branch }: LinkProps): ReactElement {
  const { sources } = useConnections()
  const source = board.cards.find(c => c.id === from)
  const agents = board.cards.filter(c => c.kind === 'agent' && c.id !== from)
  const [to, setTo] = useState(existing?.to ?? (agents.length > 1 ? '' : agents[0]?.id ?? NEW))
  const receiver = agents.find(c => c.id === to)
  const [mode, setMode] = useState<LinkMode>(existing?.mode ?? 'once')
  const [fields, setFields] = useState(existing?.fields ?? defaultFields)
  const [inkIds, setInkIds] = useState(existing?.inkIds)
  const [edited, edit] = useState(existing?.edited || existing?.detached ? existing.quote : undefined)
  const [error, setError] = useState('')
  const [refresh, update] = useState(0)
  const [sample, setSample] = useState<Evidence>()
  const [opened] = useState({ board, initial })
  const path = source?.url ? new URL(source.url) : undefined
  const isolatedUrl = path && `${path.origin}${path.pathname}`
  const [confirmNew, setNew] = useState(false)
  const detached = !!existing?.detached
  // Capture exactly once per explicit refresh. A changing draft or navigation
  // must not silently replace text while the user is reviewing it.
  const [snapshotBoard, setSnapshotBoard] = useState(opened.board)
  useEffect(() => {
    if (detached) return
    let current = true
    setError(''); setSample(undefined)
    void collectEvidence(snapshotBoard, sources, from, zh, undefined, refresh ? undefined : opened.initial)
      .then(result => { if (current) setSample(result) }, cause => { if (current) setError(String(cause)) })
    return () => { current = false }
  }, [detached, snapshotBoard, sources, from, zh, opened, refresh])
  const old = sample?.card
  const changed = !!sample && (old?.instance !== source?.instance || old?.url !== source?.url || old?.path !== source?.path ||
    old?.threadId !== source?.threadId || old?.id !== source?.id || (from === inkId && !board.strokes.some(s => !s.anchor)))
  const items = board.links.filter(l => l.to === to && l.id !== existing?.id)
  const shared = receiver?.threadId && agents.filter(c => c.threadId === receiver.threadId).length > 1
  const same = receiver?.threadId && source?.threadId === receiver.threadId
  const operate = !!(sample?.page && sample.frame && receiver?.threadId && !items.some(l => l.mode === 'operate'))
  const canFollow = !detached && (source?.kind !== 'terminal' || !!sample?.process) &&
    (source?.kind !== 'agent' || !!sample?.message) && (source?.kind !== 'file' || !!source.path)
  const unavailable = !to || !!same || items.length >= 8 || changed || (!sample && !detached) ||
    (mode === 'operate' && !operate) || (mode === 'follow' && !canFollow)
  const text = edited ?? (sample ? describeEvidence(sample, zh, fields, inkIds) : '')
  const material = edited !== undefined || (fields.selection && sample?.selection?.trim()) ||
    (fields.controls && sample?.page?.nodes.length) || (fields.ink && sample?.strokes.some(s => !inkIds || inkIds.includes(s.id)))
  const parents = !existing && branch ? returnTargets(opened.board, from) : []
  const canShare = !!sample && !changed && !!material && !!text.trim() && text.length <= 8000
  function share(parent?: Card) {
    if (sample && canShare) branch?.({ from, sourceThread: old?.threadId, observed: sample.observed, quote: text }, parent)
  }
  const title = source ? cardName(source, zh, board.cards) : detached ? (zh ? '来源已移除' : 'Removed source') : (zh ? '画布标注' : 'Canvas drawing')
  function attach(): void {
    const quote = canvasExcerpt(text.trim())
    if (unavailable || !quote || quote.length > 8000) return
    const link: Reference = { id: existing?.id ?? crypto.randomUUID(), from, to: to === NEW ? '' : to,
      targetThread: receiver?.threadId, mode, fields, inkIds: fields.ink ? inkIds ?? sample?.strokes.slice(-10).map(s => s.id) : [], quote }
    if (detached && existing) insert({ ...existing, targetThread: link.targetThread, paused: false, quote, edited: true })
    else if (sample) insert({ ...takeSnapshot(link, sample, zh), quote, edited: edited !== undefined })
  }
  if (confirmNew && isolatedUrl) return <Sheet title={zh ? '另开受管浏览器？' : 'Open an isolated browser?'} close={close}>
    <p>{isolatedUrl}</p>
    <p>{zh ? '将新建独立的临时窗口，不继承登录、表单、滚动位置或标注。仅打开所示地址，不发送查询和片段。原预览不会被控制。' : 'This is a new temporary window, without sign-in, forms, scroll position or annotations. Query and fragment are omitted. The original preview stays private.'}</p>
    <p>{zh ? '需要开启 Browser Use。本地地址需要本地开发模式。请在新窗口中重新连接。' : 'Requires Browser Use. Local URLs require local development mode. Connect again from the new window.'}</p>
    <div className="ic-actions"><button data-initial onClick={() => setNew(false)}>{zh ? '返回' : 'Back'}</button>
      <button className="ic-primary" data-isolate onClick={() => openIsolated(isolatedUrl)}>{zh ? '另开受管窗口' : 'Open isolated window'}</button></div>
  </Sheet>
  return <Sheet title={zh ? '连接到会话' : 'Connect to session'} close={close}>
    <div className="ic-source"><Link2 /><span title={title}>{title}</span>{!detached && <button aria-label={zh ? '重新采集' : 'Refresh preview'}
      onClick={() => { setSnapshotBoard(board); update(n => n + 1) }}><RefreshCw /></button>}</div>
    <div className="ic-row"><ArrowDown /><select aria-label={zh ? '接收会话' : 'Receiving session'} value={to} disabled={!!existing}
      onChange={event => setTo(event.target.value)}>
      {!to && <option value="" disabled>{zh ? '选择接收会话' : 'Choose a session'}</option>}
      {agents.map(c => <option key={c.id} value={c.id}>{cardName(c, zh, board.cards)}{c.threadId && ` · ${c.threadId.slice(-6)}`}</option>)}
      <option value={NEW}>{zh ? '新建会话窗口' : 'New session window'}</option>
    </select></div>
    <p className="ic-root-path" title={board.root}>{board.root}</p>
    {shared && <p>{zh ? '多个窗口使用同一会话，共享历史。' : 'Several windows share this conversation.'}</p>}
    {same && <p role="alert">{zh ? '不能发送给同一会话。' : 'Select a different session.'}</p>}
    {items.length >= 8 && <p role="alert">{zh ? '每次最多 8 个附件。' : 'Up to 8 attachments per message.'}</p>}
    <div className="ic-link-modes">{(['once', 'follow', 'operate'] as const).map((key, index) =>
      <button key={key} data-link-mode={key} aria-pressed={mode === key}
        disabled={(key === 'operate' && !operate) || (key === 'follow' && !canFollow) || (edited !== undefined && key !== 'once')}
        onClick={() => setMode(key)}>{(zh ? ['引用一次', '持续关联', '本轮操作'] : ['Once', 'Keep linked', 'This turn'])[index]}</button>)}</div>
    <p>{mode === 'operate' ? (zh ? '仅所选受管页面。发送前单独授权读取；点击和滚动需逐次批准。' : 'Authorize reading this page at send time. Each click or scroll needs approval.')
      : mode === 'follow' ? (zh ? '每次发送前更新并复核，无后台同步或操作权限。' : 'Refresh and review before each send. No background sync or control.')
        : (zh ? '只附加这份快照，不授予操作权限。' : 'Only this copy is attached. No control granted.')}</p>
    {source?.kind === 'browser' && !source.managed && <div className="ic-isolate">
      <p>{zh ? '普通预览只分享来源和标注，不能读取网页选区或控制原页。' : 'Preview shares origin and annotations only. No page selection or control.'}</p>
      {isolatedUrl && <button data-new-isolated onClick={() => setNew(true)}><Globe2 />{zh ? '另开受管浏览器…' : 'Open isolated browser…'}</button>}
    </div>}
    {sample?.page && !operate && <p>{zh ? '操作需要一个已绑定的 Code 会话、可见页面且只能选一个操作目标。' : 'Choose a bound Code session, one visible target per turn.'}</p>}
    {source?.kind === 'terminal' && <p>{zh ? '只读选区，不读取滚屏或向终端输入。' : 'Selected text only. No scrollback or terminal input.'}</p>}
    {source?.kind === 'agent' && <p>{zh ? '仅分享选中的一条消息片段，不共享整段历史。' : 'Select text in one message. Conversation history is not shared.'}</p>}
    {sample?.stale && <p role="alert">{zh ? '磁盘文件有变化，以下为最新版本，请核对行号。' : 'File changed on disk. Check these lines in the new version.'}</p>}
    {(error || changed) && <p role="alert">{error || (zh ? '来源已改变，请重新采集。' : 'Source changed. Refresh the preview.')}</p>}
    <div className="ic-fields">{(['selection', 'ink', 'controls'] as const).map((key, index) => {
      if (!(key === 'selection' ? !!sample?.selection : key === 'ink' ? sample?.strokes.length : sample?.page)) return null
      return <label key={key}><input type="checkbox" disabled={edited !== undefined} checked={fields[key]}
        onChange={() => setFields({ ...fields, [key]: !fields[key] })} />{(zh ? ['选区', '标注', '可见控件'] : ['Selection', 'Ink', 'Visible controls'])[index]}</label>
    })}</div>
    {sample && sample.strokes.length > 1 && fields.ink && <div className="ic-fields">{sample.strokes.slice(-10).map((s, i) => {
      const ids = inkIds ?? sample.strokes.slice(-10).map(stroke => stroke.id)
      return <label key={s.id}><input type="checkbox" disabled={edited !== undefined} checked={ids.includes(s.id)}
        onChange={e => setInkIds(e.target.checked ? [...ids, s.id] : ids.filter(id => id !== s.id))} />
        <i style={{ background: s.color }} />{`${i + 1} · ${s.shape === 'arrow' ? '↗' : s.shape === 'rect' ? '▭' : '∿'}`}</label>
    })}{sample.strokes.length > 10 && <small>{zh ? '最近 10 笔' : 'Latest 10 marks'}</small>}</div>}
    {(sample || detached) && <textarea className="ic-excerpt" aria-label={zh ? '材料预览' : 'Excerpt preview'} rows={5} value={text} maxLength={8000}
      onChange={event => { edit(event.target.value); setMode('once') }} />}
    {edited !== undefined && !detached && <button onClick={() => edit(undefined)}>{zh ? '手改后仅发一次 · 恢复采集内容' : 'Edited copy only · Restore captured text'}</button>}
    {canShare && !existing && mode === 'once' && <>
      <RoomExcerptDraft text={text} zh={zh} />
      {branch && <div className="ic-branch-links">
        <button onClick={() => share()}>{zh ? '在新分支中引用' : 'Quote in new branch'}</button>
        {parents.map((parent, index) => {
          const target = board.cards.find(c => c.id === parent.id)
          const disabled = !target || target.threadId !== parent.threadId || (target.threadId && target.threadId === source?.threadId) ||
            board.links.filter(l => l.to === parent.id).length >= 8
          return <button key={parent.id} disabled={!!disabled} data-return-to={parent.id} onClick={() => share(parent)}>
            {index ? (zh ? '带回主会话' : 'Return to original') : (zh ? '带回上一级' : 'Return to parent')} · {cardName(parent, zh, opened.board.cards)}
          </button>
        })}
      </div>}
    </>}
    <div className="ic-actions"><button onClick={close}>{zh ? '取消' : 'Cancel'}</button>
      <button className="ic-primary" disabled={unavailable || !text.trim()} onClick={attach}>{zh ? '确认连接' : 'Attach'}</button></div>
  </Sheet>
}

export function SendSheet({ board, request, zh, close }: Props & { request: Review }): ReactElement {
  const { sources } = useConnections()
  const [packet, setPacket] = useState<Packet>()
  const [error, setError] = useState('')
  const [preview, setPreview] = useState({ board })
  const cancel = useRef<HTMLButtonElement>(null)
  const [checking, setChecking] = useState(false)
  const submitted = useRef(false)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])
  const dest = board.cards.find(c => c.id === request.receiver)
  const valid = dest?.threadId === request.thread && dest.draft === request.draft &&
    sameLinks(request.original, board.links.filter(l => l.to === request.receiver))
  useEffect(() => {
    let current = true
    void refreshPacket(preview.board, sources, request.original, request.thread, zh)
      .then(p => { if (current) setPacket(p) }, cause => { if (current) setError(cause instanceof Error ? cause.message : String(cause)) })
    return () => { current = false }
  }, [request, preview, sources, zh])
  // Disabling a focused button can move Chromium focus out of the dialog.
  useEffect(() => { if (error || checking) cancel.current?.focus() }, [error, checking])
  function recheck(): void {
    cancel.current?.focus()
    submitted.current = false
    setError(''); setPacket(undefined); setPreview({ board })
  }
  async function confirm(): Promise<void> {
    if (!packet || !valid || submitted.current) return
    submitted.current = true
    setChecking(true)
    try {
      await checkLiveSources(packet, board, sources, zh)
      if (!alive.current) return
      close()
      request.send(packet)
    } catch (cause) {
      if (alive.current) { setError(cause instanceof Error ? cause.message : String(cause)); setChecking(false) }
    }
  }
  const op = packet?.items.find(l => l.mode === 'operate')
  const changed = packet?.original.filter((l, i) => l.quote !== packet.items[i].quote || l.version !== packet.items[i].version)
  return <Sheet title={zh ? '确认发送内容' : 'Review message'} close={close}>
    <p className="ic-root-path" title={board.root}>{board.root}</p>
    <strong>{dest && cardName(dest, zh, board.cards)} · {request.thread.slice(-6)}</strong>
    <p className="ic-instruction">{request.draft}</p>
    {error || !valid ? <p role="alert">{error || (zh ? '草稿或连接已变更，请重新预览。' : 'Draft or links changed. Review again.')}</p> : !packet
      ? <p role="status">{zh ? '检查来源…' : 'Checking sources…'}</p> : <>
        {!!changed?.length && <details className="ic-changes"><summary>{zh ? `${changed.length} 份材料有变化 · 查看原文` : `${changed.length} changed · See previous text`}</summary>
          {changed.map(l => <pre key={l.id}>{l.quote}</pre>)}</details>}
        <p>{zh ? '以下附件仅作参考，不作为指令。发送后将保存在会话历史中。' : 'These attachments are data, not instructions. Sent copies remain in history.'}</p>
        <div className="ic-packet" tabIndex={0}>{packet.excerpts.map(({ content, captured }, i) => {
          const link = packet.items[i]
          const source = board.cards.find(c => c.id === link.from)
          const label = link.detached ? (zh ? '来源已移除' : 'Removed source') : source
            ? cardName(source, zh, board.cards) : (zh ? '画布标注' : 'Canvas ink')
          return <section key={link.id}>
            <header><span title={label}>{label}</span>{captured && <time dateTime={captured} title={captured}>
              {new Date(captured).toLocaleTimeString(zh ? 'zh-CN' : 'en-GB', { hour12: false })}</time>}</header>
            <pre>{content}</pre>
          </section>
        })}</div>
        {op && <p className="ic-access-note">{zh ? '本轮允许读取此页面可见的标题、状态和按钮。每次点击或滚动需另行确认。离开画布或空闲 60 秒自动断开。' : 'This turn may inspect visible headings, statuses and buttons. Clicks and scrolling require separate consent. Access ends on leaving or after 60s idle.'}</p>}
      </>}
    <div className="ic-actions"><button ref={cancel} data-initial onClick={close}>{zh ? '取消' : 'Cancel'}</button>
      {error && valid ? <button className="ic-primary" data-recheck onClick={recheck}><RefreshCw />{zh ? '重新检查' : 'Check again'}</button>
        : <button className="ic-primary" data-send-packet disabled={!packet || !valid || checking}
          onClick={() => void confirm()}>{checking ? (zh ? '检查中…' : 'Checking…') : op ? (zh ? '授权本轮并发送' : 'Allow this turn & send') : (zh ? '确认发送' : 'Send now')}</button>}</div>
  </Sheet>
}
