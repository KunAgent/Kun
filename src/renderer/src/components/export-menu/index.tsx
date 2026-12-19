import {
  useCallback, useId, useLayoutEffect, useRef, useState,
  type ComponentPropsWithoutRef, type KeyboardEvent, type PointerEvent, type ReactNode
} from 'react'
import { ChevronLeft, ChevronRight, FileArchive, Image, PenTool } from 'lucide-react'
import { approachingPanel, positionMenu, type Placement, type Point } from './placement'
import './menu.css'

const glyphs = {
  html: '‹›', pdf: '≡', doc: 'W', docx: 'W', md: 'M',
  png: <Image size={12} />, svg: <PenTool size={12} />, zip: <FileArchive size={12} />
}

export const formatHints = {
  html: 'exportHintHtml', docx: 'exportHintDocx', doc: 'exportHintDoc', png: 'exportHintPng', pdf: 'exportHintPdf'
} as const

type ItemProps = ComponentPropsWithoutRef<'button'> & {
  format?: keyof typeof glyphs
  icon?: ReactNode
  hint?: ReactNode
}

export function ExportMenuItem({ format, icon, hint, children, ...props }: ItemProps) {
  return (
    <button type="button" role="menuitem" className="kun-export-row" {...props}>
      {format ? <span aria-hidden="true" className="kun-export-file" data-format={format}>{glyphs[format]}</span> : icon}
      <span className="kun-export-title">{children}</span>
      {hint != null && <span className="kun-export-hint">{hint}</span>}
    </button>
  )
}

export function ExportMenuLabel({ children }: { children: ReactNode }) {
  return <div className="kun-export-label">{children}</div>
}

export function ExportMenuSeparator() {
  return <div role="separator" className="kun-export-separator" />
}

type Group = {
  id: string
  label: string
  icon: ReactNode
  hint?: ReactNode
  disabled?: boolean
  content: ReactNode
}

type MenuProps = {
  label: string
  width?: number
  placement?: Exclude<Placement, 'side'>
  onDismiss: () => void
  children?: ReactNode
  groups?: readonly Group[]
  initialGroup?: string
  afterGroups?: ReactNode
  panelWidth?: number
  hidden?: boolean
}

function items(menu: HTMLElement): HTMLElement[] {
  return Array.from(menu.querySelectorAll<HTMLElement>('button[role^="menuitem"]:not(:disabled)'))
    .filter(item => item.closest('[role="menu"]') === menu)
}

export function ExportMenu({
  label, width = 224, placement = 'bottom-end', onDismiss, children,
  groups, initialGroup, afterGroups, panelWidth = 212, hidden = false
}: MenuProps) {
  const id = useId()
  const root = useRef<HTMLDivElement>(null)
  const [active, setActive] = useState(initialGroup)
  const current = groups?.find(group => group.id === active && !group.disabled)?.id
  const anchor = useRef<Point | null>(null)
  const previousX = useRef(0)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const enterPanel = useRef(false)
  const reset = useCallback(() => {
    clearTimeout(timer.current)
    anchor.current = null
  }, [])
  const flyoutWidth = groups?.length ? panelWidth : undefined

  useLayoutEffect(() => {
    const menu = root.current
    const trigger = menu?.previousElementSibling
    if (hidden || !menu || !(trigger instanceof HTMLElement)) return
    const stop = positionMenu(trigger, menu, placement, flyoutWidth)
    const first = items(menu)[0] ?? menu
    first.focus({ preventScroll: true })
    return () => { stop(); reset() }
  }, [hidden, placement, flyoutWidth, reset])

  useLayoutEffect(() => {
    const menu = root.current
    if (hidden || !current || !menu) return
    const row = menu.querySelector<HTMLElement>('[aria-expanded="true"][data-group]')!
    const panel = menu.querySelector<HTMLElement>('[role="menu"]:not([hidden])')!
    const stop = positionMenu(row, panel, 'side')
    if (enterPanel.current) {
      enterPanel.current = false
      items(panel)[0]?.focus({ preventScroll: true })
    }
    return stop
  }, [current, hidden])

  function select(group?: string): void {
    reset()
    setActive(group)
  }

  function track(event: PointerEvent<HTMLDivElement>): void {
    if (!groups || event.pointerType === 'touch') return
    const target = event.target as HTMLElement
    if (target.closest('[role="menu"]') !== event.currentTarget) return reset()
    clearTimeout(timer.current)
    const row = target.closest<HTMLButtonElement>('button[role^="menuitem"]')
    if (!row || row.disabled) return
    const next = row.dataset.group
    const point = { x: event.clientX, y: event.clientY }
    const panel = current && event.currentTarget.querySelector<HTMLElement>('[role="menu"]:not([hidden])')
    if (next !== current && panel && anchor.current &&
        approachingPanel(anchor.current, previousX.current, point, panel.getBoundingClientRect())) {
      timer.current = setTimeout(() => select(next), 180)
    } else {
      if (next !== current) select(next)
      anchor.current = point
    }
    previousX.current = point.x
  }

  function keyDown(event: KeyboardEvent<HTMLDivElement>): void {
    // Keep menu navigation out of canvas shortcuts and the editor.
    event.stopPropagation()
    reset()
    const menu = event.currentTarget
    const target = event.target as HTMLElement
    const scope = target.closest<HTMLElement>('[role="menu"]') ?? menu
    const inside = scope !== menu
    const list = items(scope)
    const index = list.indexOf(target)
    const key = event.key
    const right = menu.dataset.side === 'right'
    if (inside && (key === 'Escape' || key === (right ? 'ArrowLeft' : 'ArrowRight'))) {
      menu.querySelector<HTMLElement>('[data-group][aria-expanded="true"]')?.focus()
      select()
    } else if (key === 'Escape' || key === 'Tab') {
      if (menu.previousElementSibling instanceof HTMLElement) menu.previousElementSibling.focus()
      onDismiss()
      if (key === 'Tab') return
    } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(key) && list.length) {
      const next = key === 'Home' ? 0 : key === 'End' ? list.length - 1
        : (index + (key === 'ArrowDown' ? 1 : -1) + list.length) % list.length
      if (!inside) select()
      list[next].focus()
    } else if (target.dataset.group && (key === (right ? 'ArrowRight' : 'ArrowLeft') || key === 'Enter' || key === ' ')) {
      if (target.dataset.group !== current) {
        enterPanel.current = true
        select(target.dataset.group)
      } else {
        const panel = menu.querySelector<HTMLElement>('[role="menu"]:not([hidden])')!
        items(panel)[0]?.focus()
      }
    } else return
    event.preventDefault()
  }

  return (
    <div ref={root} role="menu" popover="manual" tabIndex={-1} aria-label={label} hidden={hidden}
      className="kun-export-menu ds-no-drag" style={{ width }} onKeyDown={keyDown}
      onPointerMove={track} onPointerLeave={reset} onPointerDown={event => event.stopPropagation()}
      onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}>
      {children}
      {groups?.map(group => (
        <ExportMenuItem key={group.id} data-group={group.id} disabled={group.disabled}
          aria-haspopup="menu" aria-expanded={current === group.id} aria-controls={`${id}-${group.id}`}
          onClick={() => select(group.id)} icon={group.icon}
          hint={<>{group.hint}<ChevronLeft size={14} /><ChevronRight size={14} /></>}>
          {group.label}
        </ExportMenuItem>
      ))}
      {afterGroups}
      {groups?.map(group => (
        <div key={group.id} id={`${id}-${group.id}`} role="menu" aria-label={group.label}
          className="kun-export-menu" popover="manual" style={{ width: panelWidth }}
          hidden={current !== group.id} onPointerEnter={reset}>
          {group.content}
        </div>
      ))}
    </div>
  )
}
