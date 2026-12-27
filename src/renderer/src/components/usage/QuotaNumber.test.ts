// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProviderQuotaMetric } from '@shared/provider-quota'
import i18n from '../../i18n'
import { QuotaBoard } from './QuotaBoard'
import { quotaBalanceFigure, quotaPercentFigure } from './QuotaNumber'
import { QuotaSummaryList } from './QuotaSummaryList'
import { formatQuotaAmount } from './quota-view-model'

const weekly = { id: 'weekly', label: 'Weekly', unit: 'percent' }
const balance = { id: 'balance', label: 'Balance', unit: 'USD' }
let host: HTMLElement
let root: Root
let reduced: boolean

function render(node: ReactNode): void {
  act(() => root.render(node))
}

function motion(selector = ''): string | undefined {
  return host.querySelector<HTMLElement>(`${selector} [data-motion]`)?.dataset.motion
}

function finish(): void {
  act(() => {
    host.querySelector('[data-motion]')!.dispatchEvent(new Event('animationend', { bubbles: true }))
  })
  vi.advanceTimersByTime(250)
}

beforeEach(async () => {
  await i18n.changeLanguage('en')
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  reduced = false
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: reduced && query.includes('reduce') }))
  vi.useFakeTimers({ toFake: ['performance'] })
  host = document.createElement('div')
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  localStorage.removeItem('kun.quota.layoutMode')
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('quota figures', () => {
  it('rolls only changed places, keeping the final formatted balance accessible', () => {
    const show = (remaining: number) => render(quotaBalanceFigure({ ...balance, remaining }, 'en'))
    show(19.91)
    expect(host.textContent).toBe('$19.91')
    expect(motion()).toBeUndefined()
    show(19.909)
    expect(motion()).toBeUndefined()
    show(20.01)
    expect(motion()).toBe('up')
    expect(host.querySelector('.kq-number-label')?.textContent).toBe('$20.01')
    expect(host.querySelector('[aria-hidden="true"]')?.textContent).toBe('$20.01')
    expect(Array.from(host.querySelectorAll('[data-from]'), el => el.getAttribute('data-from'))).toEqual(['1', '9', '9'])
    finish()
    show(20.01)
    expect(host.textContent).toBe('$20.01')
    expect(motion()).toBeUndefined()
    show(19.99)
    expect(motion()).toBe('down')
  })

  it('aligns carries and rolls away removed leading places even when the last digit stays the same', () => {
    const show = (fill: number) => render(quotaPercentFigure(weekly, 'used', fill))
    show(99)
    show(100)
    expect(host.querySelectorAll('.kq-digit')).toHaveLength(3)
    finish()
    show(0)
    expect(motion()).toBe('down')
    expect(host.querySelectorAll('.kq-digit')).toHaveLength(2)
    finish()
    expect(host.textContent).toBe('0%')
  })

  it('uses a light transition for mode, currency and notation changes, not a numeric delta', () => {
    render(quotaPercentFigure(weekly, 'used', 20))
    render(quotaPercentFigure(weekly, 'left', 80))
    expect(motion()).toBe('fade')
    expect(host.textContent).toBe('80%')
    render(quotaBalanceFigure({ ...balance, remaining: 20 }, 'en'))
    expect(motion()).toBeUndefined()
    render(quotaBalanceFigure({ ...balance, unit: 'EUR', remaining: 21 }, 'en'))
    expect(motion()).toBe('fade')
    finish()
    render(quotaBalanceFigure({ ...balance, unit: 'EUR', remaining: 1000 }, 'en'))
    expect(motion()).toBe('fade')
    expect(host.textContent).toBe(formatQuotaAmount(1000, 'EUR', 'en'))
  })

  it('settles bursts immediately, respects reduced motion and resumes from the last value', () => {
    const show = (fill: number) => render(quotaPercentFigure(weekly, 'used', fill))
    show(98)
    show(99)
    expect(motion()).toBe('up')
    show(100)
    expect(motion()).toBeUndefined()
    expect(host.textContent).toBe('100%')
    vi.advanceTimersByTime(300)
    reduced = true
    show(80)
    expect(motion()).toBeUndefined()
    vi.advanceTimersByTime(300)
    reduced = false
    show(81)
    expect(motion()).toBe('up')
    expect(host.querySelector('[data-from]')?.getAttribute('data-from')).toBe('0')
  })

  it.each([
    ['bars', '.kq-meter-value'], ['rings', '.kq-ring-value'],
    ['compact', '.kq-compact-value'], ['summary', '.kq-meter-value']
  ] as const)('keeps %s in sync and resets on account or window replacement', (view, selector) => {
    if (view === 'compact') localStorage.setItem('kun.quota.layoutMode', 'compact')
    const show = (metric: ProviderQuotaMetric, remaining: number, accountId = 'a') => {
      const props = {
        retrying: false, onRetry: () => {},
        result: { refreshedAt: '', entries: [
          { providerId: 'codex', providerName: 'Codex', accountId, status: 'available' as const, metrics: [metric] },
          { providerId: 'deepseek', providerName: 'DeepSeek', accountId, status: 'available' as const,
            metrics: [{ ...balance, remaining }] }
        ] }
      }
      render(view === 'summary' ? createElement(QuotaSummaryList, { ...props, now: 0 })
        : createElement(QuotaBoard, { ...props, variant: view === 'rings' ? 'rings' : 'bars' }))
    }
    show({ ...weekly, usedPercent: 30 }, 10)
    expect(motion()).toBeUndefined()
    show({ ...weekly, usedPercent: 32 }, 11)
    expect(motion(selector)).toBe('down')
    expect(motion(view === 'summary' ? '.kq-summary-balance' : '.kq-balance-amount')).toBe('up')
    if (view === 'rings') {
      expect(host.querySelector('.kq-ring')?.getAttribute('aria-label')).toContain('68% left')
    } else {
      expect(host.querySelector('[role="progressbar"]')?.getAttribute('aria-valuetext')).toContain('68% left')
      expect(host.querySelector<HTMLElement>('.kq-fill')?.style.width).toBe('68%')
    }
    vi.advanceTimersByTime(300)
    show({ ...weekly, usedPercent: 35 }, 12, 'b')
    expect(motion()).toBeUndefined()
    show({ ...weekly, id: 'daily', usedPercent: 55 }, 12, 'b')
    expect(motion()).toBeUndefined()
  })
})
