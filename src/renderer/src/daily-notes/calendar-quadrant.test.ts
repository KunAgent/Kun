/** @vitest-environment jsdom */
import { act, createElement, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CalendarView } from './calendar-view'
import { dailyNotesCopy } from './copy'
import { QuadrantView } from './quadrant-view'
import { parseTasks } from './tasks'

const copy = dailyNotesCopy('en')
let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function query<T extends HTMLElement>(selector: string): T {
  const element = container.querySelector<T>(selector)
  if (!element) throw new Error(`No element matches ${selector}`)
  return element
}

function mouse(target: HTMLElement, type: 'click' | 'dblclick', detail: number): void {
  act(() => { target.dispatchEvent(new MouseEvent(type, { bubbles: true, detail })) })
}

function renderCalendar(overrides: Partial<ComponentProps<typeof CalendarView>> = {}) {
  const props = {
    locale: 'en', copy, month: '2026-12', selected: '2026-12-13', today: '2026-12-12',
    dayTitle: 'December 13', noteDays: new Set<string>(), summaries: {}, tasks: [],
    disabled: false, hidden: false, onChangeMonth: vi.fn(), onPickDay: vi.fn(), onOpenPage: vi.fn(),
    onOpenTask: vi.fn(), onToggleTask: vi.fn(), onAddTask: vi.fn(), ...overrides
  }
  act(() => root.render(createElement(CalendarView, props)))
  return props
}

function cell(day: string): HTMLButtonElement {
  return query(`[data-calendar-day="${day}"]`)
}

describe('month calendar', () => {
  it('shows only the complete Monday–Sunday weeks intersecting the month', () => {
    renderCalendar()
    const days = [...container.querySelectorAll<HTMLElement>('[data-calendar-day]')]
    expect(days).toHaveLength(35)
    expect(days[0].dataset.calendarDay).toBe('2026-11-30')
    expect(days.at(-1)?.dataset.calendarDay).toBe('2027-01-03')
    expect(cell('2026-12-12').getAttribute('aria-current')).toBe('date')
    expect(cell('2026-12-13').getAttribute('aria-pressed')).toBe('true')
  })

  it('selects the agenda on a single click without opening the page', () => {
    vi.useFakeTimers()
    const props = renderCalendar()
    mouse(cell('2026-12-14'), 'click', 1)
    act(() => { vi.runAllTimers() })
    expect(props.onPickDay).toHaveBeenCalledExactlyOnceWith('2026-12-14')
    expect(props.onOpenPage).not.toHaveBeenCalled()
  })

  it('opens the double-clicked date without sending a competing single pick', () => {
    vi.useFakeTimers()
    const props = renderCalendar()
    const target = cell('2026-12-14')
    mouse(target, 'click', 1)
    mouse(target, 'click', 2)
    mouse(target, 'dblclick', 2)
    act(() => { vi.runAllTimers() })
    expect(props.onOpenPage).toHaveBeenCalledExactlyOnceWith('2026-12-14')
    expect(props.onPickDay).not.toHaveBeenCalled()
  })

  it('cancels a pending day pick when navigating to the next month', () => {
    vi.useFakeTimers()
    const props = renderCalendar()
    mouse(cell('2026-12-14'), 'click', 1)
    mouse(query(`button[aria-label="${copy.nextMonth}"]`), 'click', 0)
    act(() => { vi.runAllTimers() })
    expect(props.onChangeMonth).toHaveBeenCalledExactlyOnceWith('2027-01')
    expect(props.onPickDay).not.toHaveBeenCalled()
  })

  it('writes a note for the selected date through the optional callback', () => {
    const onWriteNote = vi.fn()
    const props = renderCalendar({ onWriteNote })
    const action = query('button.note-open-page')
    expect(action.textContent).toBe('Write note')
    mouse(action, 'click', 0)
    expect(onWriteNote).toHaveBeenCalledExactlyOnceWith('2026-12-13')
    expect(props.onOpenPage).not.toHaveBeenCalled()
  })

  it('preserves the open-list action for callers without a write callback', () => {
    const props = renderCalendar()
    mouse(query('button.note-open-page'), 'click', 0)
    expect(props.onOpenPage).toHaveBeenCalledExactlyOnceWith('2026-12-13')
  })

  it('distinguishes confirmed tasks and notes without marking an empty or uninspected file', () => {
    renderCalendar({
      noteDays: new Set(['2026-12-12', '2026-12-13']),
      summaries: {
        '2026-12-10': { total: 1, done: 1, hasContent: true },
        '2026-12-11': { total: 0, done: 0, hasContent: true },
        '2026-12-12': { total: 0, done: 0, hasContent: false }
      }
    })
    expect(cell('2026-12-10').getAttribute('aria-label')).toMatch(/Has tasks$/)
    expect(cell('2026-12-11').getAttribute('aria-label')).toMatch(/Has notes$/)
    for (const day of ['2026-12-12', '2026-12-13', '2026-12-14']) {
      expect(cell(day).getAttribute('aria-label')).not.toMatch(/Has (tasks|notes)/)
    }
  })
})

function renderQuadrants(markdown: string) {
  const props = {
    tasks: parseTasks(markdown), copy, disabled: false,
    onOpenTask: vi.fn(), onToggleTask: vi.fn(), onMoveTask: vi.fn(), onAddTask: vi.fn()
  }
  act(() => root.render(createElement(QuadrantView, props)))
  return props
}

function drag(target: HTMLElement, type: 'dragstart' | 'dragover' | 'drop', transfer: object): void {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'dataTransfer', { value: transfer })
  act(() => { target.dispatchEvent(event) })
}

describe('quadrant view', () => {
  it('starts with only unfinished tasks and can reveal completed tasks', () => {
    renderQuadrants('- [ ] Review draft !1\n- [x] Book venue !1\n- [x] Return keys')
    expect(container.textContent).toContain('Review draft')
    expect(container.textContent).not.toMatch(/Book venue|Return keys/)
    const filter = query<HTMLSelectElement>('select[aria-label="Filter tasks"]')
    act(() => {
      filter.value = 'all'
      filter.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(container.textContent).toContain('Book venue')
    expect(container.textContent).toContain('Return keys')
  })

  it('adds a task directly to the empty quadrant whose add control was used', () => {
    const props = renderQuadrants('')
    mouse(query('[data-quadrant="3"] button'), 'click', 0)
    const input = query<HTMLInputElement>('[data-quadrant="3"] input[type="text"]')
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, '  Return books  ')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(props.onAddTask).toHaveBeenCalledExactlyOnceWith('Return books', 3)
  })

  it('shows the target and moves the source only when it is dropped on another quadrant', () => {
    const props = renderQuadrants('- [ ] Charge camera')
    const transfer = { setData: vi.fn() }
    const target = query('[data-quadrant="3"]')
    drag(query('button[draggable="true"]'), 'dragstart', transfer)
    drag(target, 'dragover', transfer)
    expect(target.querySelector('[role="status"]')?.textContent).toContain(copy.q3)
    expect(props.onMoveTask).not.toHaveBeenCalled()
    drag(target, 'drop', transfer)
    expect(props.onMoveTask).toHaveBeenCalledExactlyOnceWith(props.tasks[0], 3)
    expect(target.querySelector('[role="status"]')).toBeNull()
  })

  it('clears the target on Escape and ignores a stale drop from the cancelled drag', () => {
    const props = renderQuadrants('- [ ] Charge camera !1')
    const transfer = { setData: vi.fn() }
    const target = query('[data-quadrant="3"]')
    drag(query('button[draggable="true"]'), 'dragstart', transfer)
    drag(target, 'dragover', transfer)
    expect(target.querySelector('[role="status"]')).not.toBeNull()
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })) })
    expect(target.querySelector('[role="status"]')).toBeNull()
    drag(target, 'drop', transfer)
    expect(props.onMoveTask).not.toHaveBeenCalled()
  })
})
