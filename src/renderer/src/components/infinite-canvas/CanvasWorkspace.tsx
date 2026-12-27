import { useCanvasFlight } from './use-canvas-flight'
import { gridStep, transform } from './canvas-camera'
import { CanvasAttention, AttentionContext, useAttention } from './canvas-attention'
import { useCallback, useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { brushes, InkToolbar } from './InkToolbar'
import { defaultInk, type Brush } from './canvas-ink'
import { canStepInk, stepInk } from './canvas-ink-history'
import { CanvasInspector, CanvasToolRail, useInspector } from './CanvasInspector'
import { addReferenceBranch, returnBranchSnapshot, type BranchSnapshot } from './canvas-branches'
import { CanvasMap } from './CanvasMap'
import { CanvasGroup, GroupSheet } from './CanvasGroups'
import { centerGroup, placeTeam, putGroup, revealWindow, tidyGroup, windowsInRect, type WorkerLink } from './canvas-groups'
import { CanvasWindow } from './CanvasWindow'
import { AddContent, CanvasHeader, EmptyCanvas, FindContent, Sheet, Toolbar, cardName, tools } from './canvas-controls'
import {
  addCard, bounds, centerOn, groupFrames, inkId, insertReference, overview, removeCard, strokeOrigin, topZ, updateCard, zoomAround,
  type Board, type Box, type Group, type Card, type Change, type Kind, type Reference, type Tool
} from './canvas-model'
import { applyArrangement, arrangeWindows, focusFrame, matchesArrangement, type Arrangement } from './canvas-layout'
import { Ink, Lines } from './canvas-references'
import { ReferenceSheet, SendSheet } from './ConnectionSheets'
import { CanvasConsent } from './CanvasConsent'
import { ConnectionContext, useCanvasConnections, type Review } from './canvas-connections'
import type { Selection } from './canvas-evidence'
import { useCanvasGestures } from './use-canvas-gestures'

type Props = {
  board: Board; change: Change; active: boolean; status: 'saved' | 'saving' | 'failed'
  spaceId?: string; spaces?: ReactNode; left: number; rail?: () => ReactNode
  expand?: () => void; onOpenThread: (id: string) => Promise<void>
}
type Dialog = { type: 'add' | 'find' } | { type: 'remove'; id: string } | { type: 'reference'; id: string; initial?: Selection; existing?: Reference }
  | { type: 'send'; request: Review } | { type: 'group'; group?: Group; ids: string[] }

export function CanvasWorkspace({ board, change, active, spaceId, spaces, status, rail, left, expand, onOpenThread }: Props): ReactElement {
  const zh = useTranslation('common').i18n.language.startsWith('zh')
  const connections = useCanvasConnections(board, active)
  const [restored] = useState(() => new Set(board.cards.map(c => c.id)))
  const attention = useAttention()
  const [selected, setSelected] = useState<string>()
  const [recent, setRecent] = useState<string>()
  const previous = useRef<string | undefined>(undefined)
  const select = useCallback((id?: string) => {
    if (id && id !== inkId) {
      if (previous.current !== id) { setRecent(previous.current); previous.current = id }
      attention.read(id)
    }
    setSelected(id)
  }, [attention])
  const panel = useInspector(active, left, !!board.cards.length)
  const [present, setPresent] = useState(false)
  const [focused, focus] = useState<string>()
  const [tool, choose] = useState<Tool>('select')
  const [brush, setBrush] = useState<Brush>(defaultInk)
  const [dialog, show] = useState<Dialog>()
  const [layout, setLayout] = useState<Arrangement>()
  const [space, holdSpace] = useState(false)
  const currentTool = space ? 'pan' : tool
  const target = board.cards.find(c => c.id === focused)
  const switchFocus = useCallback((offset: number) => {
    const i = board.cards.findIndex(c => c.id === focused)
    if (i < 0 || board.cards.length < 2) return
    const next = board.cards[(i + offset + board.cards.length) % board.cards.length]!
    focus(next.id); select(next.id)
  }, [board.cards, focused, select])
  const onMarquee = useCallback((rect: Box) => {
    const ids = windowsInRect(board, rect)
    if (ids.length) { choose('select'); show({ type: 'group', ids }) }
  }, [board])
  const { area, level, marquee, stage, handlers, draft, erased, feedback, drag, finish, view: camera, resetCamera } = useCanvasGestures({
    active, board, change, brush, tool: currentTool, present, focused: !!target, select, onMarquee
  })
  // Focus is transient: never overwrite the saved viewport or move its windows.
  const fixed = !!target && (board.strokes.some(s => s.anchor === target.id && strokeOrigin(s, board.cards)) ||
    connections.states.some(s => s.instance === target.instance && s.phase !== 'ended'))
  const frame = target && focusFrame(target, area, fixed)
  const view = frame ?? camera
  const navigate = useCanvasFlight(stage, target, view, frame, active)
  const groups = present ? [] : groupFrames(board)
  const folded = new Set(groups.flatMap(f => f.group.collapsed ? f.group.members : []))
  const previousCard = board.cards.find(c => c.id === recent)
  useEffect(() => {
    if (!active || !focused || dialog) return
    const read = () => {
      if (!document.hidden && document.hasFocus()) attention.read(focused)
    }
    read()
    window.addEventListener('focus', read)
    const unsubscribe = attention.subscribe(read)
    return () => { window.removeEventListener('focus', read); unsubscribe() }
  }, [attention, active, focused, dialog])
  const detail = target || present || tool !== 'select' ? 'full' : level
  const canRestore = layout && matchesArrangement(board.cards, layout)
  const removing = dialog?.type === 'remove' && board.cards.find(c => c.id === dialog.id)
  const drawing = draft ? { ...board, strokes: [...board.strokes, draft] }
    : erased ? { ...board, strokes: board.strokes.filter(s => !erased.has(s)) } : board
  const ink = drawing.strokes.filter(s => !s.anchor)
  const empty = !board.cards.length && !ink.length
  const close = () => show(undefined)
  const back = useCallback(() => { focus(undefined); holdSpace(false); choose('select') }, [])
  function togglePresentation(): void {
    if (drag.current) return
    resetCamera()
    if (present) back()
    choose('select'); holdSpace(false); setPresent(!present)
    stage.current?.focus({ preventScroll: true })
  }
  const showAll = useCallback(() => {
    if (drag.current) return
    back(); resetCamera()
    stage.current?.focus({ preventScroll: true })
  }, [back, drag, resetCamera, stage])
  function focusWindow(id: string): void {
    back(); select(id); focus(id)
    stage.current?.focus({ preventScroll: true })
  }
  function saveGroup(group: Group): void {
    close(); back(); setLayout(undefined)
    change(b => {
      const next = putGroup(b, group)
      return group.members.length ? centerGroup(next, group.id, area) : next
    })
  }
  function team(managerId: string, workers?: WorkerLink[]): void {
    if (!active || present || !managerId || workers?.length === 0) return
    const targets = (workers ?? [undefined]).map(worker => ({ id: crypto.randomUUID(), worker }))
    const existing = board.cards.find(c => c.kind === 'team' && c.managerId === managerId && c.workerId === targets[0].worker?.id)
    navigate(); close(); back(); select(existing?.id ?? targets[0].id); setLayout(undefined)
    change(b => placeTeam(b, managerId, targets, area, zh))
  }
  function split(url: string): void {
    if (!active || present) return
    const id = crypto.randomUUID()
    navigate(); back(); select(id); setLayout(undefined)
    change(b => updateCard(addCard(b, 'browser', id, area), id, { url }))
  }
  function arrange(): void {
    const next = arrangeWindows(board, area)
    back()
    setLayout(next)
    change(b => applyArrangement(b, next, area))
  }
  function restore(): void {
    if (!layout) return
    setLayout(undefined)
    change(b => applyArrangement(b, layout, area, true))
  }
  const fit = useCallback(() => {
    navigate()
    back()
    change(b => ({ ...b, view: overview(b, area) }))
  }, [area, back, change, navigate])
  const scale = useCallback((level: number) => change(b => {
    const next = zoomAround(b.view, { x: area.width / 2, y: area.height / 2 }, level)
    return next.zoom === b.view.zoom ? b : { ...b, view: next }
  }), [area, change])
  const stepDrawing = useCallback((direction: 'undo' | 'redo') => {
    change(b => stepInk(b, direction))
  }, [change])
  const pickTool = useCallback((next: Tool) => {
    if (next === 'pen') setBrush(prev => ({ ...prev, shape: 'pen' }))
    choose(next)
  }, [])
  function locate(id: string): void {
    if (present) { focusWindow(id); return }
    navigate()
    close(); back(); select(id)
    change(b => {
      const box = id === inkId ? bounds([], b.strokes) : b.cards.find(c => c.id === id)
      if (!box) return b
      return { ...updateCard(revealWindow(b, id), id, { z: topZ(b.cards) + 1, collapsed: false }), view: centerOn(box, area) }
    })
  }
  function add(kind: Kind, isolatedUrl?: string): void {
    const id = crypto.randomUUID()
    close(); back(); select(id)
    setLayout(undefined)
    change(b => {
      const next = addCard(b, kind, id, area)
      return isolatedUrl ? updateCard(next, id, { managed: true, url: isolatedUrl }) : next
    })
  }
  function branch(snapshot: BranchSnapshot, parent?: Card): void {
    if (!active || present) return
    const id = crypto.randomUUID()
    navigate(); close(); back(); select(parent?.id ?? id); setLayout(undefined)
    change(b => parent ? revealWindow(returnBranchSnapshot(b, snapshot, parent, id, area), parent.id)
      : addReferenceBranch(b, snapshot, id, area))
  }
  function insert(ref: Reference): void {
    const id = ref.to || crypto.randomUUID()
    close(); back(); select(id)
    change(b => {
      const next = insertReference(ref.to ? b : addCard(b, 'agent', id, area), { ...ref, to: id })
      const dest = next.cards.find(c => c.id === id)
      if (!dest) return next
      const fitView = overview(next, area)
      return { ...updateCard(revealWindow(next, id), id, { z: topZ(next.cards) + 1 }),
        view: fitView.zoom >= 0.65 ? fitView : centerOn(dest, area) }
    })
  }
  useEffect(() => {
    if (!active) { setPresent(false); resetCamera(); show(undefined); holdSpace(false); return }
    const release = () => holdSpace(false)
    const keyup = (e: KeyboardEvent) => { if (e.key === ' ') release() }
    const keydown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || dialog || e.repeat) return
      if (drag.current) {
        if (e.key === 'Escape') { e.preventDefault(); finish(false); release() }
        return
      }
      const el = e.target instanceof Element ? e.target : null
      if (el?.closest('[role="dialog"], [role="menu"], [contenteditable], input, textarea, select, .ic-content')) return
      if (el && el !== document.body && !el.closest('.ic-shell, .ic-rail')) return
      if (e.altKey) return
      if (e.ctrlKey || e.metaKey) {
        const key = e.key.toLowerCase()
        if (tool === 'pen' && (key === 'z' || (e.ctrlKey && key === 'y' && !e.shiftKey))) {
          e.preventDefault()
          stepDrawing(e.shiftKey || key === 'y' ? 'redo' : 'undo')
        }
        return
      }
      const shortcut = tools.find(t => t[4] === e.key.toUpperCase())
      const brushKey = tool === 'pen' && brushes.find(b => b[4] === e.key.toUpperCase())
      if (e.key === 'Escape') {
        if (present && !focused) { setPresent(false); resetCamera() }
        else if (!present && panel.visible && panel.overlay) panel.toggle(false)
        else back()
      } else if (present && e.key === '0') showAll()
      else if (present && !['ArrowLeft', 'ArrowRight'].includes(e.key)) return
      else if (!focused && board.cards.length && e.key.toLowerCase() === 'g' && tool === 'group') {
        back(); show({ type: 'group', ids: selected ? [selected] : [] })
      } else if (e.key.toLowerCase() === 'f' && board.cards.length) { release(); show({ type: 'find' }) }
      else if (e.key === '0') fit()
      else if (focused && board.cards.length > 1 && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        if (el?.closest('.workspace-mode-controls, .ic-side')) return
        switchFocus(e.key === 'ArrowLeft' ? -1 : 1)
      } else if (focused) return
      else if (e.key === ' ' && !el?.closest('button, a')) holdSpace(true)
      else if (brushKey) setBrush(prev => ({ ...prev, shape: brushKey[0] }))
      else if (shortcut && !((shortcut[0] === 'link' || shortcut[0] === 'group') && empty)) pickTool(shortcut[0])
      else if (e.key === '1') scale(1)
      else if (e.key === '+' || e.key === '=') scale(board.view.zoom * 1.2)
      else if (e.key === '-') scale(board.view.zoom / 1.2)
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', keydown)
    window.addEventListener('keyup', keyup, true)
    window.addEventListener('blur', release)
    return () => {
      window.removeEventListener('keydown', keydown)
      window.removeEventListener('keyup', keyup, true)
      window.removeEventListener('blur', release)
    }
  }, [active, back, present, panel, board.cards.length, board.view.zoom, dialog, drag, empty, finish, fit, focused, pickTool, resetCamera, showAll, scale, stepDrawing, switchFocus, selected, tool])

  const hint = currentTool === 'group' ? (zh ? '拖动框选窗口 · 再按 G 从列表选择 · Esc 取消' : 'Drag to group · G again for a list · Esc to cancel')
    : currentTool === 'link' ? (zh ? '选择窗口或画布标注，预览后连接到会话' : 'Choose a window or drawing to connect to a session')
    : currentTool === 'pan' && !space ? (zh ? '拖动画布平移 · Esc 返回选择' : 'Drag to pan · Esc to select') : ''
  const { guides, box } = feedback ?? {}
  const step = gridStep(view.zoom)
  return <ConnectionContext.Provider value={{ ...connections, locate,
    edit: existing => show({ type: 'reference', id: existing.from, existing }),
    review: request => show({ type: 'send', request }) }}>
    <div style={{ display: present ? 'none' : 'contents' }}>{rail?.()}</div>
    <main className={present ? 'ic-shell' : 'ic-shell ds-workbench-card'} data-directory={board.root} data-present={present} data-edge={present || !left} inert={!active}
      style={{ display: active ? 'flex' : 'none' }}>
      <div className="ic-body">
        <div className="ic-column">
          <CanvasHeader present={present} togglePresentation={togglePresentation} showAll={showAll} empty={empty}
            inspector={panel.visible} toggleInspector={() => panel.toggle(!panel.visible)} focused={focused} switchFocus={switchFocus} board={board} status={status} zh={zh} expand={expand} back={target ? back : undefined}
            arrange={arrange} restore={canRestore ? restore : undefined}
            rename={name => change(b => ({ ...b, name }))} add={() => show({ type: 'add' })} find={() => show({ type: 'find' })} />
          {!present && spaces}
          <div className="ic-space ds-no-drag" data-focused={!!target || present}
            data-detail={detail} data-spotlight-active={!!target} data-dense={board.cards.length > 24}
            style={{ backgroundSize: `${step}px ${step}px`, backgroundPosition: `${view.x}px ${view.y}px` }}>
            <CanvasAttention hidden={present || !!target || currentTool !== 'select'} cards={board.cards} feed={attention} zh={zh} focus={focusWindow}
              previousCard={previousCard} revisit={() => { if (recent) locate(recent) }} />
            <div className="ic-stage" data-tool={currentTool} data-eraser={currentTool === 'pen' && brush.shape === 'eraser'} tabIndex={-1} ref={stage}
              onFocusCapture={event => {
                const id = (event.target as Element).closest<HTMLElement>('[data-window]')?.dataset.window
                if (id && currentTool === 'select') select(id)
              }} {...handlers}
              onDoubleClick={event => {
                if (!target && !present && !empty && currentTool === 'select' && event.target === event.currentTarget) fit()
              }}
              onClick={event => {
                if (currentTool === 'link' && ink.length && !(event.target as Element).closest('[data-window]')) {
                  show({ type: 'reference', id: inkId })
                }
              }}>
              <div className="ic-world" style={{ transform: transform(view) }}>
                <div className="ic-plane">
                  {!target && groups.map(f => <CanvasGroup key={f.group.id} frame={f} feed={attention} zh={zh}
                    active={active} enabled={currentTool === 'select'} recent={recent} open={focusWindow}
                    edit={() => show({ type: 'group', group: f.group, ids: f.group.members })}
                    toggle={() => saveGroup({ ...f.group, collapsed: !f.group.collapsed })}
                    center={() => { navigate(); change(b => centerGroup(b, f.group.id, area)) }}
                    tidy={() => { navigate(); setLayout(undefined); change(b => tidyGroup(b, f.group, area)) }} />)}
                  {!target && <Lines board={present ? { ...board, groups: undefined } : board} />}
                  {!target && ink.length > 0 && <Ink strokes={ink} />}
                  <AttentionContext.Provider value={attention.report}>
                    {board.cards.map(card => <CanvasWindow key={card.id} detail={detail} card={card} board={drawing} change={change}
                      present={present} zh={zh} selected={selected === card.id} tool={currentTool} restored={restored.has(card.id)}
                      frame={target === card ? frame : undefined} fixed={fixed && target === card}
                      hidden={target ? target !== card : folded.has(card.id)} active={active}
                      spaceId={spaceId} team={team} split={split} feed={attention} recent={!present && recent === card.id}
                      locate={locate}
                      focus={() => focusWindow(card.id)}
                      close={() => show({ type: 'remove', id: card.id })}
                      reference={initial => show({ type: 'reference', id: card.id, initial })} onOpenThread={onOpenThread} />)}
                  </AttentionContext.Provider>
                </div>
              </div>
            </div>
            {marquee && <div className="ic-marquee" style={{ left: view.x + marquee.x * view.zoom, top: view.y + marquee.y * view.zoom,
              width: marquee.width * view.zoom, height: marquee.height * view.zoom }} />}
            {guides?.x !== undefined && <div className="ic-guide ic-vertical" aria-hidden="true" style={{ left: view.x + guides.x * view.zoom }} />}
            {guides?.y !== undefined && <div className="ic-guide ic-horizontal" aria-hidden="true" style={{ top: view.y + guides.y * view.zoom }} />}
            {!present && empty && currentTool === 'select' && <EmptyCanvas root={board.root} zh={zh} add={add} />}
            {hint && <div className="ic-hint">{hint}</div>}
            {box && <div className="ic-hint ic-metrics">{feedback?.resizing
              ? `${Math.round(box.width)} × ${Math.round(box.height)}`
              : `X ${Math.round(box.x)}  Y ${Math.round(box.y)}`}
              {board.cards.length > 1 && <span>{zh ? '按住 Alt 自由拖动' : 'Hold Alt to ignore guides'}</span>}
            </div>}
            {!target && tool === 'pen' && <InkToolbar zh={zh} brush={brush} setBrush={setBrush} step={stepDrawing}
              canUndo={canStepInk(board, 'undo')} canRedo={canStepInk(board, 'redo')}
              done={() => { back(); stage.current?.focus({ preventScroll: true }) }} />}
            {!present && !target && <Toolbar tool={currentTool} choose={pickTool} zoom={view.zoom} scale={scale} overview={fit} zh={zh} empty={empty} />}
          </div>
          {active && dialog?.type === 'group' && <GroupSheet board={board} group={dialog.group} selected={dialog.ids} zh={zh} close={close} save={saveGroup} />}
          {active && dialog?.type === 'add' && <AddContent root={board.root} add={add} close={close} zh={zh} />}
          {active && dialog?.type === 'find' && <FindContent cards={board.cards} locate={locate} close={close} zh={zh} />}
          {active && dialog?.type === 'reference' && <ReferenceSheet board={board} from={dialog.id} initial={dialog.initial}
            existing={dialog.existing} openIsolated={url => add('browser', url)}
            zh={zh} insert={insert} branch={branch} close={close} />}
          {active && dialog?.type === 'send' && <SendSheet board={board} request={dialog.request} zh={zh} close={close} />}
          {active && !dialog && <CanvasConsent board={board} zh={zh} />}
          {active && removing && <Sheet title={zh ? '移除窗口？' : 'Remove window?'} close={close}>
            <p>{cardName(removing, zh, board.cards)}</p>
            {board.links.some(link => link.from === removing.id && link.quote) && <p role="alert">{zh
              ? '已有引用会保留为独立快照，不再更新或允许操作。' : 'Attached copies remain as snapshots without updates or control.'}</p>}
            <p>{removing.kind === 'terminal' ? (zh ? '此窗口的终端进程将结束。' : 'The terminal process will end.')
              : removing.kind === 'team' ? (zh ? '仅移除团队窗口，不会停止任务。未发送的输入将丢失。' : 'Tasks keep running. Unsent input will be lost.')
              : removing.kind === 'agent' ? (zh ? '会话记录保留，窗口内未发送的草稿将被丢弃。' : 'History is kept. Unsent drafts in this window will be lost.')
                : (zh ? '仅从画布移除，不会删除源文件。' : 'This only removes the window, not the original file.')}</p>
            <div className="ic-actions"><button data-initial onClick={close}>{zh ? '取消' : 'Cancel'}</button>
              <button className="ic-danger" onClick={() => {
                attention.forget(removing.id)
                change(b => removeCard(b, removing.id)); back(); close(); select(undefined); setLayout(undefined)
              }}>{zh ? '移除' : 'Remove'}</button></div>
          </Sheet>}
        </div>
        {active && panel.visible && <div style={{ display: present ? 'none' : 'contents' }}>
          <CanvasInspector board={board} panel={panel} selected={selected} zh={zh} locate={locate}
            focus={focusWindow}
            map={!target && !!board.cards.length && <CanvasMap board={board} area={area} selected={selected} zh={zh}
              change={change} locate={locate} fit={fit} />} />
        </div>}
      </div>
      {active && !present && <CanvasToolRail panel={panel} zh={zh} />}
    </main>
  </ConnectionContext.Provider>
}
