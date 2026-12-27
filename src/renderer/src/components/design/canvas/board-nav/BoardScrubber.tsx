import { useRef, useState, type KeyboardEvent, type PointerEvent, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { BoardNeighbors, BoardPreview } from './BoardPreview'
import { decisionKeys, type Board } from './board-navigation'

type Props = {
  workspaceRoot: string
  boards: Board[]
  active: number
  pin: number
  onPick: (index: number) => void
  onStart: () => void
}

export function BoardScrubber({ workspaceRoot, boards, active, pin, onPick, onStart }: Props): ReactElement {
  const { t } = useTranslation('common')
  const [peek, setPeek] = useState(-1)
  const [offset, setOffset] = useState(0)
  const pointer = useRef<number | null>(null)
  const count = boards.length
  const hover = boards[peek]
  const current = hover ? peek : boards[active] ? active : -1
  const clamp = (index: number): number => Math.max(0, Math.min(count - 1, index))
  function indexAt(event: PointerEvent<HTMLDivElement>): number {
    const box = event.currentTarget.getBoundingClientRect()
    return clamp(Math.floor((event.clientX - box.left) * count / Math.max(1, box.width)))
  }
  function preview(el: HTMLDivElement, index: number): void {
    const box = el.getBoundingClientRect()
    const panel = el.closest('.bn-surface')!.getBoundingClientRect()
    const center = box.left + (index + 0.5) * box.width / count
    const limit = Math.max(0, panel.width / 2 - 124)
    setOffset(Math.max(-limit, Math.min(limit, center - panel.left - panel.width / 2)))
    setPeek(index)
  }
  function reset(): void { pointer.current = null; setPeek(-1) }
  function keyDown(e: KeyboardEvent<HTMLDivElement>): void {
    const step = ['ArrowRight', 'ArrowUp'].includes(e.key) ? 1 : ['ArrowLeft', 'ArrowDown'].includes(e.key) ? -1 : 0
    if (step || e.key === 'Home' || e.key === 'End') {
      onStart()
      preview(e.currentTarget, step ? clamp(current + step) : e.key === 'Home' ? 0 : count - 1)
    } else if (e.key === 'Enter' || e.key === ' ') {
      reset()
      onPick(clamp(current))
    } else if (e.key === 'Escape' && hover) reset()
    else return
    e.preventDefault()
    e.stopPropagation()
  }
  // Bound tick count on very large boards. The pointer/keyboard still address every item.
  const ticks = Math.min(count, 50)
  const tick = (index: number): number => index < 0 ? -1 : Math.floor((index + 0.5) * ticks / count)
  return <>
    {pin < 0 && <BoardNeighbors boards={boards} index={current} workspaceRoot={workspaceRoot} />}
    <div className="bn-marks" role="slider" tabIndex={0} style={{ width: Math.max(72, ticks * 19) }}
      aria-label={t('canvasNavScrub')} title={t('canvasNavScrub')}
      aria-valuemin={0} aria-valuemax={count} aria-valuenow={current + 1}
      aria-valuetext={current < 0 ? t('canvasNavAll') : `${current + 1} / ${count} · ${boards[current].title}`}
      onKeyDown={keyDown} onBlur={() => { if (pointer.current === null) reset() }}
      onPointerDown={e => {
        if (e.button !== 0 || pointer.current !== null) return
        e.preventDefault()
        onStart()
        e.currentTarget.focus({ preventScroll: true })
        pointer.current = e.pointerId
        e.currentTarget.setPointerCapture(e.pointerId)
        preview(e.currentTarget, indexAt(e))
      }}
      onPointerMove={e => {
        if (e.pointerId === pointer.current || (pointer.current === null && e.pointerType === 'mouse' && !e.buttons)) {
          preview(e.currentTarget, indexAt(e))
        }
      }}
      onPointerLeave={() => { if (pointer.current === null) reset() }}
      onPointerCancel={reset} onLostPointerCapture={reset}
      onPointerUp={e => {
        if (e.pointerId !== pointer.current) return
        const { top, bottom } = e.currentTarget.getBoundingClientRect()
        reset()
        if (e.clientY >= top - 80 && e.clientY <= bottom + 44) onPick(indexAt(e))
      }}>
      {Array.from({ length: ticks }, (_, i) => {
        const distance = hover ? Math.abs(i - tick(peek)) : Infinity
        const height = Math.max([29, 22, 17][distance] ?? 12, tick(active) === i ? 25 : tick(pin) === i ? 20 : 0)
        return <i key={i} style={{ height }} data-lit={distance === 0 || tick(active) === i} data-pin={tick(pin) === i} />
      })}
    </div>
    {hover && <div className="bn-peek bn-ink" style={{ marginLeft: offset }} aria-hidden="true">
      <BoardPreview key={hover.shape.id} board={hover} workspaceRoot={workspaceRoot} mode="peek" />
      <div><b>{String(peek + 1).padStart(2, '0')}</b><span><i data-status={hover.status} />{t(decisionKeys[hover.status])}</span></div>
      <strong>{hover.title}</strong>
    </div>}
  </>
}
