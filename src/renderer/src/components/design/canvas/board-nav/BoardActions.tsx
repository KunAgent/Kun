import { useState, type ReactElement } from 'react'
import { ArrowUpRight, Check, ChevronDown, Columns2, Copy, GitBranch, History, RotateCcw, Sparkles, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useCanvasSelectionStore } from '../../../../design/canvas/canvas-selection-store'
import { useCanvasViewportStore } from '../../../../design/canvas/canvas-viewport-store'
import { shapeGeometry } from '../../../../design/canvas/canvas-types'
import { designArtifactVersionLabel } from '../../../../design/design-types'
import { BoardPreview } from './BoardPreview'
import { decisionKeys, decisions, type Board } from './board-navigation'
import { duplicateBoard, revisions, setDecision } from './board-revisions'

export function Decision({ board }: { board: Board }): ReactElement {
  const { t } = useTranslation('common')
  if (board.missing) return <span className="bn-decision">{t('canvasNavCompareMissing')}</span>
  return <label className="bn-decision" title={t(decisionKeys[board.status])}>
    <i data-status={board.status} /><span>{t(decisionKeys[board.status])}</span>
    {!board.shape.locked && <>
      <ChevronDown size={12} />
      <select value={board.status} aria-label={`${board.title} · ${t('canvasNavStatus')}`}
        onChange={event => {
          const status = decisions.find(value => event.target.value === value)
          if (status) setDecision(board, status)
        }}>
        {board.status === 'direction' && <option value="direction" disabled>{t(decisionKeys.direction)}</option>}
        {decisions.map(value => <option key={value} value={value}>{t(decisionKeys[value])}</option>)}
      </select>
    </>}
  </label>
}

type Actions = {
  board: Board
  onModify?: (board: Board) => void
  onCompare?: () => void
  onHistory: () => void
  onError: () => void
  wideTools: boolean
  stacked: boolean
}

export function BoardActions({ board, onModify, onCompare, onHistory, onError, wideTools, stacked }: Actions): ReactElement | null {
  const { t } = useTranslation('common')
  const [copying, setCopying] = useState(false)
  const editing = useCanvasSelectionStore(s => !!(s.editingId || s.marqueeRect))
  const tool = useCanvasViewportStore(s => s.activeTool)
  const width = useCanvasViewportStore(s => s.containerWidth)
  const height = useCanvasViewportStore(s => s.containerHeight)
  const box = useCanvasViewportStore(s => s.vbox)
  const bounds = shapeGeometry(board.shape).selrect
  const scale = width / box.width
  const x = (bounds.x - box.x) * scale
  const y = (bounds.y - box.y) * scale
  const right = x + bounds.width * scale
  const bottom = y + bounds.height * scale
  if (editing || tool !== 'select' || right < 0 || bottom < 0 || x > width || y > height) return null
  const inset = wideTools ? 120 : 80
  const w = Math.min(346, width - inset - 8)
  const left = Math.min(width - w - 8, Math.max(inset, (x + right - w) / 2))
  const top = Math.max(stacked ? 103 : 60, Math.min(height - 116, bottom + 13))
  const disabled = board.shape.locked || board.missing
  return <div className="bn-actions bn-ink" role="group" aria-label={t('canvasBoardTools')}
    style={{ left, top, width: w }}>
    {onModify && <button type="button" className="bn-modify" disabled={disabled} title={t('canvasNavModify')}
      aria-label={t('canvasNavModify')} onClick={() => onModify(board)}><Sparkles size={15} /><span>{t('canvasNavModify')}</span></button>}
    <button type="button" disabled={disabled || copying} title={t('canvasSelectionDuplicate')} aria-label={t('canvasSelectionDuplicate')}
      onClick={() => {
        setCopying(true)
        void duplicateBoard(board).catch(onError).finally(() => setCopying(false))
      }}><Copy size={15} /></button>
    {onCompare && <button type="button" onClick={onCompare} title={t('canvasNavCompare')} aria-label={t('canvasNavCompare')}><Columns2 size={16} /></button>}
    {!!board.artifact?.versions.length && <button type="button" onClick={onHistory} title={t('canvasNavTimeline')}
      aria-label={t('canvasNavTimeline')}><History size={16} /></button>}
    <Decision board={board} />
  </div>
}

export type RevisionAction = 'inspect' | 'restore' | 'accept' | 'modify'
type TimelineProps = {
  board: Board
  all: Board[]
  workspaceRoot: string
  canModify: boolean
  onClose: () => void
  onAction: (board: Board, action: RevisionAction) => void
  onCompare: (a: Board, b: Board) => void
}

export function BoardTimeline({ board, all, workspaceRoot, canModify, onClose, onAction, onCompare }: TimelineProps): ReactElement {
  const { t } = useTranslation('common')
  const items = revisions(board, all)
  const [pin, setPin] = useState<string>()
  const pinned = items.find(item => !item.missing && item.version?.id === pin)
  const labels = new Map(items.map((b, i) => [b.version!.id, designArtifactVersionLabel(b.version, items.length - i)]))
  return <section className="bn-history bn-ink" aria-label={t('canvasNavTimeline')} onWheel={e => e.stopPropagation()}>
    <header><History size={16} /><strong>{t('canvasNavTimeline')} · {board.artifact?.title}</strong>
      <button type="button" autoFocus aria-label={t('canvasFocusBack')} onClick={onClose}><X size={16} /></button>
    </header>
    {pinned && <button className="bn-vpin" type="button" onClick={() => setPin(undefined)}>
      {labels.get(pin!)} · {t('canvasNavPickOther')} <X size={13} />
    </button>}
    <div className="bn-revisions">
      {items.map(item => {
        const { id, baseVersionId, createdAt, relativePath, summary } = item.version!
        const base = baseVersionId && labels.get(baseVersionId)
        const here = relativePath === item.artifact?.relativePath
        const locked = item.shape.locked
        function action(kind: RevisionAction, label: string, icon: ReactElement, disabled: boolean) {
          return <button type="button" className={`bn-v-${kind}`} title={label} disabled={disabled || item.missing}
            aria-label={`${label} · ${labels.get(id)}`} onClick={() => onAction(item, kind)}>{icon}</button>
        }
        return <article key={id} aria-current={id === board.version?.id} data-pinned={item === pinned}>
          <button type="button" className="bn-vthumb" title={t('canvasNavCompareInspect')} aria-label={item.title}
            onClick={() => onAction(item, 'inspect')} disabled={item.missing || (locked && item.projected)}>
            <BoardPreview board={item} mode="list" workspaceRoot={workspaceRoot} />
          </button>
          <div className="bn-vdetails">
            <div><b>{labels.get(id)}</b>{base && <span className="bn-base" title={t('canvasNavBasedOn', { base })}><GitBranch size={12} />{base}</span>}
              {here && <small>{t('canvasNavCurrent')}</small>}<i data-status={item.status} title={t(decisionKeys[item.status])} /></div>
            <p title={summary}>{item.missing ? t('canvasNavCompareMissing') : summary || createdAt.slice(0, 10)}</p>
            <div className="bn-vbuttons">
              {canModify && action('modify', t('canvasNavBranch'), <Sparkles size={14} />, locked)}
              {items.length > 1 && <button type="button" title={t('canvasNavCompare')} disabled={item.missing} aria-pressed={item === pinned}
                aria-label={`${t('canvasNavCompare')} · ${labels.get(id)}`} onClick={() => {
                  if (pinned && pinned !== item) onCompare(pinned, item)
                  else setPin(pinned ? undefined : id)
                }}><Columns2 size={14} /></button>}
              {action('accept', t('canvasNavCompareAccept'), <Check size={15} />, locked)}
              {action('restore', t('canvasNavRestore'), <RotateCcw size={14} />, locked || (here && !item.projected))}
              {action('inspect', t('canvasNavCompareInspect'), <ArrowUpRight size={14} />, !!item.projected && locked)}
            </div>
          </div>
        </article>
      })}
    </div>
  </section>
}
