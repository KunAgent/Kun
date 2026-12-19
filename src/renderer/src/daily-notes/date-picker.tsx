import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react'
import { isNoteDay } from '@shared/daily-notes'
import { lunarLabel, monthCells, monthLabel, monthOf, noteDate, shiftDay, shiftMonth, weekdayLabels } from './calendar'
import type { DailyNotesCopy } from './copy'
import type { DaySummary } from './tasks'

type Props = {
  locale: string
  copy: DailyNotesCopy
  title: string
  dateParts?: { label: string; weekday: string }
  compact?: boolean
  selected: string
  today: string
  days: readonly string[]
  noteDays: ReadonlySet<string>
  summaries: Readonly<Record<string, DaySummary>>
  disabled: boolean
  onInspectMonth: (month: string) => void
  onPick: (day: string) => void
}

/** Page title that opens a Notion-style month popover for choosing the note day. */
export function DatePicker({
  locale, copy, title, dateParts, compact = false, selected, today, days, noteDays, summaries, disabled, onInspectMonth, onPick
}: Props) {
  const anchorSelected = isNoteDay(selected) ? selected : today
  const [open, setOpen] = useState(false)
  const [month, setMonth] = useState(() => monthOf(anchorSelected))
  const [cursor, setCursor] = useState(anchorSelected)
  const focusDate = useRef(false)
  const popoverId = useId()
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const yesterday = shiftDay(today, -1)

  useLayoutEffect(() => {
    if (!open || !focusDate.current) return
    focusDate.current = false
    root.current?.querySelector<HTMLButtonElement>(`[data-day="${cursor}"]`)?.focus()
  }, [open, cursor])

  useEffect(() => {
    if (open) onInspectMonth(month)
  }, [open, month, onInspectMonth])

  useEffect(() => {
    if (!open) return
    const outside = (event: MouseEvent): void => {
      if (!root.current?.contains(event.target as Node)) setOpen(false)
    }
    const escape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
      trigger.current?.focus()
    }
    document.addEventListener('mousedown', outside)
    document.addEventListener('keydown', escape, true)
    return () => {
      document.removeEventListener('mousedown', outside)
      document.removeEventListener('keydown', escape, true)
    }
  }, [open])

  const pick = (day: string): void => {
    setOpen(false)
    trigger.current?.focus()
    if (day !== selected) onPick(day)
  }
  const toggle = (): void => {
    if (!open) {
      setMonth(monthOf(anchorSelected))
      setCursor(anchorSelected)
      focusDate.current = true
    }
    setOpen(!open)
  }

  const changeMonth = (delta: number): void => {
    const next = shiftMonth(month, delta)
    const lastDay = shiftDay(shiftMonth(next, 1) + '-01', -1)
    const sameDate = next + cursor.slice(7)
    setMonth(next)
    setCursor(sameDate > lastDay ? lastDay : sameDate)
  }
  const navigate = (event: ReactKeyboardEvent<HTMLButtonElement>, day: string): void => {
    if (event.altKey || event.ctrlKey || event.metaKey) return
    const weekday = noteDate(day).getDay()
    const offsets: Record<string, number> = {
      ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7, Home: -weekday, End: 6 - weekday
    }
    if (event.key === 'PageUp' || event.key === 'PageDown') {
      focusDate.current = true
      changeMonth(event.key === 'PageUp' ? -1 : 1)
    } else if (Object.hasOwn(offsets, event.key)) {
      const next = shiftDay(day, offsets[event.key])
      focusDate.current = next !== day
      setMonth(monthOf(next))
      setCursor(next)
    } else return
    event.preventDefault()
    event.stopPropagation()
  }

  const recentSaved = days.filter(day => isNoteDay(day) && day !== today && day !== yesterday).slice(0, 2)
  const shortDay = (day: string): string => {
    const sameYear = day.slice(0, 4) === today.slice(0, 4)
    return noteDate(day).toLocaleDateString(locale, sameYear ? { month: 'short', day: 'numeric' } : { dateStyle: 'short' })
  }

  const parts = dateParts ?? (compact ? (isNoteDay(selected) ? {
    label: noteDate(selected).toLocaleDateString(locale, selected.slice(0, 4) === today.slice(0, 4)
      ? { month: 'short', day: 'numeric' }
      : { dateStyle: 'medium' }),
    weekday: noteDate(selected).toLocaleDateString(locale, { weekday: 'short' })
  } : { label: title, weekday: '' }) : undefined)
  const DateLabel = compact ? 'div' : 'h1'
  return (
    <div className={'note-date-picker' + (compact ? ' is-compact' : '')} ref={root}
      onBlur={(event) => {
        if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) setOpen(false)
      }}>
      <DateLabel>
        <button type="button" ref={trigger} className="note-title-button" disabled={disabled}
          aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? popoverId : undefined} aria-label={copy.chooseDate + ': ' + title}
          data-selected-day={selected} onClick={toggle}>
          {parts ? <>
            <span className="ct-date-day">{parts.label}</span>
            <span className="ct-date-week">{parts.weekday}</span>
          </> : <span>{title}</span>}
          <ChevronDown size={compact ? 14 : 20} aria-hidden />
        </button>
      </DateLabel>
      {open && <div id={popoverId} className="note-popover" role="dialog" aria-label={copy.chooseDate} data-month={month}>
        <div className="note-popover-head">
          <span aria-live="polite">{monthLabel(locale, month)}</span>
          <button type="button" className="note-icon-button" aria-label={copy.previousMonth} title={copy.previousMonth}
            onClick={() => changeMonth(-1)}><ChevronLeft size={16} /></button>
          <button type="button" className="note-icon-button" aria-label={copy.nextMonth} title={copy.nextMonth}
            onClick={() => changeMonth(1)}><ChevronRight size={16} /></button>
        </div>
        <div className="note-mini-grid">
          {weekdayLabels(locale).map((label, index) => <span key={index} className="note-weekday-label" aria-hidden>{label}</span>)}
          {monthCells(month).map(({ day, inMonth }) => {
            const lunar = lunarLabel(locale, day)
            const summary = summaries[day]
            const hasNote = summary ? summary.hasContent : noteDays.has(day)
            const allDone = Boolean(summary && summary.total > 0 && summary.done === summary.total)
            return <button key={day} type="button" data-day={day}
              tabIndex={day === cursor ? 0 : -1} onKeyDown={(event) => navigate(event, day)}
              className={'note-mini-day' + (inMonth ? '' : ' is-outside') + (day === today ? ' is-today' : '') + (day === selected ? ' is-selected' : '')}
              aria-label={noteDate(day).toLocaleDateString(locale, { dateStyle: 'full' })}
              aria-current={day === today ? 'date' : undefined} aria-pressed={day === selected}
              title={lunar || undefined} onClick={() => pick(day)}>
              <span className="note-mini-num">{Number(day.slice(8))}</span>
              {hasNote && <i className={allDone ? 'is-done' : undefined} aria-hidden />}
            </button>
          })}
        </div>
        <div className="note-popover-foot">
          <button type="button" data-quick-day={today} className={selected === today ? 'is-active' : undefined}
            onClick={() => pick(today)}>{copy.today}</button>
          <button type="button" data-quick-day={yesterday} className={selected === yesterday ? 'is-active' : undefined}
            onClick={() => pick(yesterday)}>{copy.yesterday}</button>
          {recentSaved.map(day => <button key={day} type="button" data-quick-day={day}
            className={selected === day ? 'is-active' : undefined}
            onClick={() => pick(day)}>{shortDay(day)}</button>)}
        </div>
      </div>}
    </div>
  )
}
