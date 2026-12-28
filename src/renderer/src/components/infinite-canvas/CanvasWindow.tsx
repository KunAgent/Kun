import type { DetailLevel } from './canvas-stream'
import { lazy, Suspense, useCallback, useLayoutEffect, useRef, useState, type ReactElement } from 'react'
import { ArrowLeft, ChevronDown, ChevronUp, Link2, Play, X } from 'lucide-react'
import { KubaiFocus as Expand, KubaiSquarePen as Pencil } from '../icons/kubai-main-icons'
import { WorkbenchSurfaceErrorBoundary } from '../WorkbenchSurfaceErrorBoundary'
import { CanvasAgent } from './CanvasAgent'
import { CanvasBrowser } from './CanvasBrowser'
import { CanvasFile } from './CanvasFile'
import { CanvasTerminal } from './CanvasTerminal'
import { cardName, icons, NameEditor } from './canvas-controls'
import { consumeReferences, inkId, leaf, visibleBox, removeReference, strokeOrigin, updateCard, type Board, type Card, type Change, type Size, type Tool } from './canvas-model'
import { Ink, ReferenceBar } from './canvas-references'
import { receiptText, releaseCanvas, useConnections } from './canvas-connections'
import { selectedText, type Selection } from './canvas-evidence'

import { TaskBadge, type Feed, type Phase } from './canvas-attention'
import type { WorkerLink } from './canvas-groups'

const CanvasTeam = lazy(() => import('./CanvasTeam').then(module => ({ default: module.CanvasTeam })))

type Props = {
  spaceId?: string; feed: Feed; recent: boolean
  team: (managerId: string, workers?: WorkerLink[]) => void
  split: (url: string) => void
  locate: (id: string) => void
  detail: DetailLevel
  card: Card; board: Board; change: Change; zh: boolean; active: boolean; restored: boolean
  present: boolean; selected: boolean; frame?: Size; fixed: boolean; hidden: boolean; tool: Tool
  focus: () => void; close: () => void
  reference: (selection: Selection) => void; onOpenThread: (id: string) => Promise<void>
}

export function CanvasWindow({ spaceId, feed, recent, team, split, detail, board, card, change, zh, active, restored, present, selected, frame, fixed, hidden,
  tool, focus, close, locate, reference, onOpenThread }: Props): ReactElement {
  const [editing, edit] = useState(false)
  // Restoring a layout after restart is not permission to spawn a shell.
  const [started, start] = useState(!restored)
  const [error, setError] = useState('')
  const terminalSelection = useRef<(() => Selection) | null>(null)
  const body = useRef<HTMLDivElement>(null)
  const title = cardName(card, zh, board.cards)
  const Icon = icons[card.kind]
  const id = card.id
  const root = board.root
  const onPhase = useCallback((phase?: Phase, startedAt?: number, turnId?: string) => {
    feed.report(id, phase, startedAt, turnId)
  }, [feed, id])
  const patch = (values: Partial<Card>) => change(previous => updateCard(previous, id, values))
  const rename = zh ? '重命名窗口' : 'Rename window'
  const zoom = zh ? '聚焦窗口' : 'Focus window'
  const collapsed = !!card.collapsed && !frame && !present
  const toggle = collapsed ? (zh ? '展开分支' : 'Expand branch') : (zh ? '折叠分支' : 'Collapse branch')
  const source = board.cards.find(c => c.id === card.branchOf)
  const back = zh ? '返回来源' : 'Back to source'
  const link = zh ? '引用到会话' : 'Reference in session'
  const remove = zh ? '移除窗口' : 'Remove window'
  const links = board.links.filter(l => l.to === id)
  const ink = board.strokes.filter(s => s.anchor === id && strokeOrigin(s, board.cards))

  const { sources, states } = useConnections()
  const state = states.find(s => s.instance === card.instance && s.phase !== 'ended')
  useLayoutEffect(() => {
    const element = body.current
    if (!element || card.kind === 'team') return
    sources.set(id, { element, select: previous => terminalSelection.current?.() ?? selectedText(element, card.kind, previous) })
    return () => { sources.delete(id) }
  }, [id, sources, card.kind])
  function quote(): void {
    if (card.kind === 'team') return
    reference(sources.get(id)?.select() ?? {})
  }
  function content(): ReactElement {
    switch (card.kind) {
      case 'team':
        return <Suspense fallback={<div className="ic-start">{zh ? '正在加载团队…' : 'Loading team…'}</div>}>
          {card.managerId && <CanvasTeam draftScope={JSON.stringify([spaceId, id])} root={root} active={active} zh={zh} managerId={card.managerId} workerId={card.workerId}
            onPhase={onPhase} onShowWorkers={workers => team(card.managerId!, workers)} />}
        </Suspense>
      case 'terminal':
        return started ? <CanvasTerminal id={id} root={root} active={active && !hidden} selection={terminalSelection}
          onTitle={title => patch({ title })} /> : <div className="ic-start">
            <button onClick={() => start(true)}><Play />{zh ? '启动新终端' : 'Start new terminal'}</button>
            <span>{root}</span>
          </div>
      case 'browser':
        return <CanvasBrowser onSplit={!present && !card.managed ? split : undefined} id={id} root={root} active={active && !hidden} url={card.url} managed={card.managed} onInstance={instance => patch({ instance })}
          onNavigate={(url, title) => patch({ url, title: title || '' })} />
      case 'file':
        return <CanvasFile root={root} active={active && !hidden} path={card.path}
          onFile={path => patch({ path, title: path ? leaf(path) : '' })} />
      case 'agent':
        // Peer focus only makes this section inert. Unmount the conversation
        // on actual folder changes, not when stepping through a presentation.
        return <CanvasAgent onTeam={present ? undefined : team} branch={!!card.branchOf} id={id} root={root} active={active} threadId={card.threadId} draft={card.draft || ''}
          hidden={hidden || collapsed} focused={!!frame} title={card.name || card.title || title}
          pinned={board.links.some(link => link.from === id && !!link.message)}
          detailLevel={ink.length || editing || state ? 'full' : detail} focusWindow={focus}
          links={links} attachments={links.length ? <ReferenceBar board={board} links={links} zh={zh}
            unlink={link => change(b => removeReference(b, link))} /> : undefined}
          onSent={packet => change(b => consumeReferences(b, packet.original, packet.items))}
          onDraft={draft => patch({ draft })} onThread={(threadId, title) => patch({ threadId, title })}
          onOpen={threadId => { void onOpenThread(threadId).catch(cause => setError(String(cause))) }} />
    }
  }
  return <section className="ic-card" data-window={id} data-kind={card.kind} data-recent={recent} data-selected={selected}
    data-spotlight={!!frame} data-fixed={fixed} aria-label={title} aria-hidden={hidden} inert={hidden}
    style={{ zIndex: card.z, width: frame?.width ?? card.width, height: collapsed ? visibleBox(card).height : frame?.height ?? card.height,
      transform: frame ? undefined : `translate(${card.x}px,${card.y}px)`, visibility: hidden ? 'hidden' : undefined }}>
    <div className="ic-title" data-move onDoubleClick={event => {
      if (!(event.target as Element).closest('button,input')) focus()
    }}>
      <Icon />
      {editing ? <NameEditor value={card.name || card.title} placeholder={rename}
        save={name => { patch({ name }); edit(false) }} cancel={() => edit(false)} /> : <strong title={title}>{title}</strong>}
      {recent && <span className="ic-last">{zh ? '刚才在看' : 'Last viewed'}</span>}
      {active && !hidden && (card.kind === 'agent' || card.kind === 'team') && <TaskBadge feed={feed} id={id} zh={zh} />}
      {state && <button className="ic-takeover" data-phase={state.phase} onClick={() => releaseCanvas(state)}>
        {receiptText(state, zh)} · {zh ? '接管' : 'Take over'}</button>}
      {(source || (card.branchOf === inkId && board.strokes.some(s => !s.anchor))) && <button title={back}
        aria-label={back} onClick={() => locate(card.branchOf!)}><ArrowLeft /></button>}
      {card.branchOf && !present && !frame && <button aria-label={toggle} title={toggle} aria-expanded={!collapsed}
        onClick={() => patch({ collapsed: !collapsed })}>{collapsed ? <ChevronDown /> : <ChevronUp />}</button>}
      {!present && <button title={rename} aria-label={rename} onClick={() => edit(true)}><Pencil /></button>}
      {!present && !collapsed && card.kind !== 'team' && <button title={link} aria-label={link} onPointerDown={e => e.preventDefault()} onClick={quote}><Link2 /></button>}
      <button title={zoom} aria-label={zoom} onClick={focus}><Expand /></button>
      {!present && <button className="ic-remove" title={remove} aria-label={remove} onClick={close}><X /></button>}
    </div>
    {error && <button role="alert" onClick={() => setError('')}>{error} ×</button>}
    <div className="ic-content" ref={body} inert={collapsed} style={collapsed ? { display: 'none' } : undefined}>
      <WorkbenchSurfaceErrorBoundary surface={`canvas-${card.kind}`} resetKey={id} onClose={close}>
        {content()}
      </WorkbenchSurfaceErrorBoundary>
    </div>
    {!collapsed && ink.length > 0 && <Ink strokes={ink} />}
    {!present && !frame && !collapsed && <div className="ic-resize" data-resize title={zh ? '调整大小' : 'Resize'} />}
    {tool !== 'select' && <div className="ic-shield" onClick={tool === 'link' ? quote : undefined} />}
  </section>
}
