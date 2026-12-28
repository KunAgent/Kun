import { memo, useMemo, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactElement, type RefObject } from 'react'
import { Check, ChevronDown, ChevronLeft, ChevronRight, Columns2, Focus, LayoutGrid, Maximize2, Pin, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useCanvasInspectorStore } from '../../../../design/canvas/canvas-inspector-store'
import { useCanvasSelectionStore } from '../../../../design/canvas/canvas-selection-store'
import { useCanvasShapeStore } from '../../../../design/canvas/canvas-shape-store'
import { useUnavailableBoardFiles } from '../../../../design/canvas/board-files'
import { useCanvasWorkspaceRoot } from '../../../../design/canvas/canvas-workspace-context'
import { useCanvasViewportStore } from '../../../../design/canvas/canvas-viewport-store'
import { CanvasViewControls } from '../CanvasViewControls'
import { BoardPreview } from './BoardPreview'
import { BoardScrubber } from './BoardScrubber'
import { adjacentBoard, reviewStatuses, decisionKeys, flyToBoards, type Board, type BoardGroup } from './board-navigation'
import './board-navigation.css'
import { BoardComparison } from './BoardComparison'
import { BoardGallery } from './BoardGallery'
import { BoardActions, BoardTimeline, Decision, type RevisionAction } from './BoardActions'
import { materialize, resolveSlot, sameRevision, setDecision, slot, type Slot } from './board-revisions'
import './board-actions.css'

type Props = {
  onModify?: (prompt: string) => void
  groups: BoardGroup[]
  wideTools: boolean
  stacked: boolean
  topSpace: number
  bottomInset: number
  viewport: RefObject<HTMLDivElement | null>
}

type Pair = { pin: Slot; candidate: Slot }
type Panel = 'groups' | 'boards' | 'gallery' | 'timeline' | null

function BoardNavigatorInner({ groups: sourceGroups, wideTools, stacked, topSpace, bottomInset, viewport, onModify }: Props): ReactElement {
  const { t } = useTranslation('common')
  const workspaceRoot = useCanvasWorkspaceRoot()
  const nav = useRef<HTMLDivElement>(null)
  const stop = useRef<(() => void) | null>(null)
  const [panel, setPanel] = useState<Panel>(null)
  const [groupId, setGroupId] = useState('all')
  const [pair, setPair] = useState<Pair | null>(null)
  const [minimal, setMinimal] = useState(false)
  const [error, setError] = useState('')
  const selection = useCanvasSelectionStore(s => s.selectedIds)
  const selectedId = selection.size === 1 ? [...selection][0] : undefined
  const paths = sourceGroups[0].boards.flatMap(b => {
    const id = b.shape.id
    const compare = pair && (pair.pin.id === id || pair.candidate.id === id)
    if ((compare || (panel === 'timeline' && selectedId === id)) && b.artifact) {
      return b.artifact.versions.map(v => v.relativePath)
    }
    return b.path && (panel === 'gallery' || panel === 'boards' || id === selectedId) ? [b.path] : []
  })
  const unavailable = useUnavailableBoardFiles(workspaceRoot, paths)
  const groups = useMemo(() => {
    if (!unavailable.size) return sourceGroups
    const checked = new Map(sourceGroups[0].boards.map(b => [b.shape.id, {
      ...b, unavailablePaths: unavailable,
      ...(b.path && unavailable.has(b.path) ? { missing: true, status: 'active' as const } : {})
    }]))
    return sourceGroups.map(g => ({ ...g, boards: g.boards.map(b => checked.get(b.shape.id)!) }))
  }, [sourceGroups, unavailable])
  const all = groups[0].boards
  const chosen = groups.find(g => g.id === groupId) ?? groups[0]
  const group = !pair && selectedId && !chosen.boards.some(b => b.shape.id === selectedId) &&
    groups[0].boards.some(b => b.shape.id === selectedId) ? groups[0] : chosen
  const { boards } = group
  const count = boards.length
  const indexOf = (id?: string): number => boards.findIndex(b => b.shape.id === id)
  const left = pair && resolveSlot(pair.pin, boards, all)
  const right = pair && resolveSlot(pair.candidate, boards, all)
  const comparing = !!left && !!right && !sameRevision(left, right)
  const pin = comparing ? indexOf(left.shape.id) : -1
  const active = indexOf(comparing ? right.shape.id : selectedId)
  const current = comparing ? right : boards[active]
  const gallery = panel === 'gallery'
  const name = (g: BoardGroup): string => g.title || t(g.id === 'all' ? 'canvasNavAll'
    : g.id === 'loose' ? 'canvasNavLoose' : 'canvasSectionUntitled')
  const prev = adjacentBoard(active, -1, count, pin)
  const next = adjacentBoard(active, 1, count, pin)
  const compareLabel = t(comparing ? 'canvasNavExit' : 'canvasNavCompare')
  const focusNav = (): void => nav.current?.focus({ preventScroll: true })

  useLayoutEffect(() => {
    const host = viewport.current
    const interrupt = (e: Event): void => {
      if (e.target instanceof Node && !nav.current?.contains(e.target)) stop.current?.()
    }
    host?.addEventListener('pointerdown', interrupt, true)
    host?.addEventListener('wheel', interrupt, true)
    return () => {
      host?.removeEventListener('pointerdown', interrupt, true)
      host?.removeEventListener('wheel', interrupt, true)
      stop.current?.()
    }
  }, [viewport])
  useEffect(() => {
    if (!error) return
    const timer = window.setTimeout(() => setError(''), 3600)
    return () => window.clearTimeout(timer)
  }, [error])
  useEffect(() => {
    if (panel === 'timeline' && !current?.artifact?.versions.length) setPanel(null)
  }, [panel, current])
  useEffect(() => {
    if (pair && !comparing) setPair(null)
    if (groupId !== group.id) setGroupId(group.id)
  }, [pair, comparing, group.id, groupId])
  useEffect(() => {
    if (!panel || gallery) return
    const dismiss = (e: Event): void => {
      if (e.target instanceof Node && !nav.current?.contains(e.target)) setPanel(null)
    }
    window.addEventListener('pointerdown', dismiss, true)
    window.addEventListener('focusin', dismiss, true)
    return () => {
      window.removeEventListener('pointerdown', dismiss, true)
      window.removeEventListener('focusin', dismiss, true)
    }
  }, [panel, gallery])

  function show(target: BoardGroup, board?: Board): void {
    setPanel(null)
    setPair(null)
    setGroupId(target.id)
    stop.current?.()
    focusNav()
    useCanvasSelectionStore.getState().select(board ? [board.shape.id] : [])
    const items = board ? [board] : target.id === 'all' ? null : target.boards
    stop.current = flyToBoards(useCanvasShapeStore.getState().document, items, wideTools, stacked)
  }
  function begin(a: Board, b: Board): void {
    if (sameRevision(a, b)) return
    stop.current?.()
    setPanel(null)
    if (indexOf(a.shape.id) < 0 || indexOf(b.shape.id) < 0) setGroupId('all')
    setPair({ pin: slot(a), candidate: slot(b) })
    focusNav()
  }
  function pick(index: number): void {
    const board = boards[index]
    if (!board) return
    if (comparing && !sameRevision(left, board)) begin(left, board)
    else show(group, board)
  }
  function compare(): void {
    if (comparing) {
      // Dismissing a projected revision is not an implicit restore.
      if (current.projected) { setPair(null); setPanel(null); focusNav() }
      else show(group, current)
      return
    }
    if (all.length < 2) return
    const base = Math.max(0, active)
    const a = boards[base]
    begin(a, count > 1 ? boards[(base + 1) % count] : all.find(b => b !== a)!)
  }
  async function actOn(board: Board, action: RevisionAction): Promise<void> {
    const target = await materialize(board, action === 'restore', action === 'accept' ? 'accepted' : undefined)
    if (!target) {
      setError(t('canvasNavUnavailable'))
      return
    }
    show(indexOf(target.shape.id) < 0 ? groups[0] : group, target)
    if (action === 'modify') onModify?.(t('canvasNavSeed', { title: target.title }))
  }
  function closePanel(): void { setPanel(null); focusNav() }
  function focusMode(): void { setMinimal(!minimal); closePanel() }
  function navigate(key: string): boolean {
    if (key === 'Escape') {
      if (panel) { setPanel(null); focusNav() }
      else if (comparing) compare()
      else if (minimal) focusMode()
      else if (current) show(group)
      else return false
    } else if (key === 'ArrowLeft' || key === 'ArrowRight') pick(key === 'ArrowLeft' ? prev : next)
    else if (key.toLowerCase() === 'c' && (all.length > 1 || comparing)) compare()
    else return false
    return true
  }
  // No window-wide arrow override: a real selection keeps the editor's nudge keys.
  useEffect(() => {
    const host = viewport.current
    if (!host) return
    function onKey(e: globalThis.KeyboardEvent): void {
      if (e.target !== host || e.isComposing || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.defaultPrevented) return
      const state = useCanvasSelectionStore.getState()
      if (state.editingId || state.marqueeRect || useCanvasInspectorStore.getState().focusedShapeId ||
        useCanvasViewportStore.getState().activeTool !== 'select') return
      // C can pin a single selected board. All other selected-layer shortcuts belong to the editor.
      if (state.selectedIds.size && !(e.key.toLowerCase() === 'c' && current && state.selectedIds.size === 1 &&
        state.selectedIds.has(current.shape.id))) return
      if (navigate(e.key)) { e.preventDefault(); e.stopPropagation() }
    }
    host.addEventListener('keydown', onKey)
    return () => host.removeEventListener('keydown', onKey)
  })
  function keyDown(e: KeyboardEvent): void {
    if (useCanvasInspectorStore.getState().focusedShapeId) return
    if (gallery || e.target instanceof HTMLSelectElement || e.nativeEvent.isComposing ||
      (panel === 'timeline' && e.key !== 'Escape')) { e.stopPropagation(); return }
    if (!e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && navigate(e.key)) {
      e.preventDefault(); e.stopPropagation()
    } else if (comparing || panel || [' ', 'Delete', 'Backspace'].includes(e.key)) e.stopPropagation()
  }
  function toggle(kind: Panel): void { setPanel(panel === kind ? null : kind) }

  return <div className="bn-surface" ref={nav} tabIndex={-1} onKeyDown={keyDown}
    style={{ bottom: comparing || gallery ? 0 : bottomInset }} data-comparing={comparing} data-gallery={gallery}
    data-minimal={minimal} data-stacked={stacked && !comparing && !minimal}
    onPointerDown={e => {
      if (!gallery && !(e.target as Element).closest('.bn-top,.bn-list,.bn-count,.bn-history')) setPanel(null)
    }}>
    {error && <div className="bn-error bn-ink" role="alert">{error}</div>}
    {gallery ? <BoardGallery groups={groups} currentId={selectedId} workspaceRoot={workspaceRoot}
      onClose={closePanel} onOpen={(b, g) => show(g, b)} onCompare={begin} onDecide={setDecision} /> : <>
    {comparing && <BoardComparison a={left} b={current} workspaceRoot={workspaceRoot} all={all}
      onVersion={(side, b) => side === 'A' ? begin(b, current) : begin(left, b)}
      onClose={compare} onAccept={b => actOn(b, 'accept')} onInspect={b => actOn(b, 'inspect')}
      onDecide={async (b, status) => {
        if (status === 'accepted') actOn(b, 'accept')
        else {
          const target = await materialize(b, false, status)
          if (!target) setError(t('canvasNavUnavailable'))
        }
      }} />}
    {!comparing && !minimal && current && !panel && <BoardActions key={current.shape.id} board={current}
      onModify={onModify ? b => actOn(b, 'modify') : undefined} onHistory={() => setPanel('timeline')}
      onCompare={all.length > 1 ? compare : undefined} wideTools={wideTools} stacked={stacked}
      onError={() => setError(t('canvasNavCopyFailed'))} />}
    {current && panel === 'timeline' && <BoardTimeline key={current.shape.id} board={current} all={all}
      workspaceRoot={workspaceRoot} canModify={!!onModify} onClose={closePanel} onAction={actOn} onCompare={begin} />}
    <nav className="bn-top bn-ink" aria-label={t('canvasNavGroups')}
      style={panel === 'groups' || comparing || stacked || minimal ? undefined : { maxWidth: topSpace }}>
      <div className="bn-top-row">
      {comparing ? <button type="button" className="bn-path" onClick={compare} aria-label={compareLabel}>
        <Pin size={14} /><b>{t('canvasNavPinned')} {String(pin + 1).padStart(2, '0')}</b>
        <span>{t('canvasNavSwitch')}</span><X size={16} />
      </button> : <button type="button" className="bn-path" onClick={() => toggle('groups')}
        aria-label={`${t('canvasNavGroups')} · ${name(group)}`} aria-expanded={panel === 'groups'}>
        <span>{t('canvasNavReview')} /</span><b>{name(group)}</b>
        {current && <><i data-status={current.status} /><strong>{String(active + 1).padStart(2, '0')}</strong></>}
        <ChevronDown size={15} />
      </button>}
      {!comparing && <>
        <button type="button" className="bn-grid" title={t('canvasNavLibrary')} aria-label={t('canvasNavLibrary')}
          onClick={() => { stop.current?.(); setPanel('gallery') }}><LayoutGrid size={15} /></button>
        <button type="button" className="bn-focus" title={t(minimal ? 'canvasNavLeaveFocus' : 'canvasNavFocus')}
          aria-label={t(minimal ? 'canvasNavLeaveFocus' : 'canvasNavFocus')} aria-pressed={minimal} onClick={focusMode}>
          {minimal ? <X size={15} /> : <Focus size={16} />}
        </button>
      </>}
      </div>
      {panel === 'groups' && <div className="bn-groups">
        {groups.map(g => {
          const cover = g.boards.find(b => b.status === 'accepted') ?? g.boards[0]
          return <button type="button" key={g.id} aria-current={group === g} onClick={() => show(g)}>
            <BoardPreview workspaceRoot={workspaceRoot} board={cover} mode="list" />
            <span className="bn-info"><strong>{name(g)}</strong><small>
              {t('canvasSectionCount', { count: g.boards.length })}
              {reviewStatuses.map(status => {
                const n = g.boards.filter(b => b.status === status).length
                return n ? <span key={status}><i data-status={status} />{t(decisionKeys[status])} {n}</span> : null
              })}
            </small></span>
            {group === g && <Check size={16} />}
          </button>
        })}
      </div>}
    </nav>
    {panel === 'boards' && <div className="bn-list bn-ink" aria-label={name(group)}>
      {boards.map((board, index) => <div key={board.shape.id} data-current={index === active}>
        <button type="button" onClick={() => pick(index)} title={board.title} aria-current={index === active}>
          <BoardPreview workspaceRoot={workspaceRoot} board={board} mode="list" />
          <b>{String(index + 1).padStart(2, '0')}</b><strong>{board.title}</strong>
          {pin === index && <Pin size={14} />}
        </button>
        <Decision board={board} />
      </div>)}
    </div>}
    <div className="bn-rail bn-ink" role="group" aria-label={t('canvasNavReview')}>
      <button type="button" onClick={() => pick(prev)} disabled={!boards[prev] || prev === active}
        title={t('canvasNavPrev')} aria-label={t('canvasNavPrev')}><ChevronLeft size={19} /></button>
      <BoardScrubber key={group.id} workspaceRoot={workspaceRoot} boards={boards} active={active} pin={pin}
        onPick={pick} onStart={() => setPanel(null)} />
      <button type="button" className="bn-count" onClick={() => toggle('boards')} aria-expanded={panel === 'boards'}
        title={t('canvasNavBrowse')} aria-label={t('canvasNavBrowse')}>
        {current ? `${active + 1} / ${count}` : t('canvasSectionCount', { count })}
      </button>
      <button type="button" onClick={() => pick(next)} disabled={!boards[next] || next === active}
        title={t('canvasNavNext')} aria-label={t('canvasNavNext')}><ChevronRight size={19} /></button>
      <span className="bn-divider" />
      <button type="button" onClick={compare} disabled={!comparing && all.length < 2} aria-pressed={comparing}
        title={`${compareLabel} · C`} aria-label={compareLabel}><Columns2 size={17} /></button>
      <button type="button" onClick={() => show(groups[0])} title={t('canvasZoomFit')} aria-label={t('canvasZoomFit')}>
        <Maximize2 size={16} />
      </button>
      {!comparing && <CanvasViewControls mode="zoom" showPrototypePlay minimapAvailable />}
    </div>
    </>}
    <span className="sr-only" aria-live="polite">{current ? `${current.title} · ${active + 1} / ${count}` : name(group)}</span>
  </div>
}

export const BoardNavigator = memo(BoardNavigatorInner)
