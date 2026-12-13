/** @vitest-environment jsdom */
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import { dailyNotesCopy } from './copy'
import { DatePicker } from './date-picker'

afterEach(() => vi.unstubAllGlobals())

it.each([
  ['zh-CN', '2026-12-12', '2026-12-12', '12月12日', '周六'],
  ['en-US', '2025-12-31', '2026-01-01', 'Dec 31, 2025', 'Wed']
])('shows the compact date and weekday in %s without requiring dateParts', (locale, selected, today, date, weekday) => {
  const copy = dailyNotesCopy(locale)
  const title = `${date} ${weekday}`
  const html = renderToStaticMarkup(createElement(DatePicker, {
    locale, copy, title, compact: true, selected, today,
    days: [], noteDays: new Set<string>(), summaries: {}, disabled: true,
    onInspectMonth: vi.fn(), onPick: vi.fn()
  }))
  const host = document.createElement('div')
  host.innerHTML = html
  const trigger = host.querySelector('button')
  expect(trigger?.getAttribute('aria-label')).toBe(`${copy.chooseDate}: ${title}`)
  expect(trigger?.disabled).toBe(true)
  expect(trigger?.querySelector('.ct-date-day')?.textContent).toBe(date)
  expect(trigger?.querySelector('.ct-date-week')?.textContent).toBe(weekday)
})

it('moves one calendar tab stop across leap days and only opens the note on selection', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const pick = vi.fn()
  const press = (key: string) => act(() => {
    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  })
  try {
    await act(async () => root.render(createElement(DatePicker, {
      locale: 'zh-CN', copy: dailyNotesCopy('zh'), title: '一月', selected: '2024-01-31',
      today: '2024-01-31', days: [], noteDays: new Set<string>(), summaries: {}, disabled: false,
      onInspectMonth: vi.fn(), onPick: pick
    })))
    const trigger = host.querySelector<HTMLButtonElement>('[aria-haspopup="dialog"]')!
    await act(async () => trigger.click())
    expect(document.activeElement?.getAttribute('data-day')).toBe('2024-01-31')
    await press('PageDown')
    expect(document.activeElement?.getAttribute('data-day')).toBe('2024-02-29')
    await press('ArrowRight')
    expect(document.activeElement?.getAttribute('data-day')).toBe('2024-03-01')
    expect(host.querySelectorAll('[data-day][tabindex="0"]')).toHaveLength(1)
    expect(pick).not.toHaveBeenCalled()
    await act(async () => (document.activeElement as HTMLButtonElement).click())
    expect(pick).toHaveBeenCalledWith('2024-03-01')
    expect(document.activeElement).toBe(trigger)
    await act(async () => trigger.click())
    await press('Escape')
    expect(document.activeElement).toBe(trigger)
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
  } finally {
    await act(async () => root.unmount())
    host.remove()
  }
})
