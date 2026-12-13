// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../../i18n'
import { clearProviderQuotaListCache } from '../../hooks/provider-quota-list-cache'
import { ComposerSourcePicker } from './ComposerSourcePicker'
import type { ComposerSource } from './composer-source-types'

const base: ComposerSource = { id: 'a', groupId: 'a', harnessId: 'kun', agentLabel: 'Kun', label: 'Personal', billing: 'subscription',
  models: ['common'], quota: { kind: 'provider', providerId: 'a' } }
const work: ComposerSource = { ...base, id: 'b', groupId: 'b', label: 'Work', models: ['common', 'fast'], quota: { kind: 'unknown' } }
const list = vi.fn()
const pick = vi.fn(() => true)
const confirming = vi.fn()
let host: HTMLDivElement
let root: Root
const button = (selector: string) => document.querySelector<HTMLButtonElement>(selector)!
const click = (selector: string) => act(async () => button(selector).click())
const key = (name: string, isComposing = false) => act(async () => {
  document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, isComposing }))
})

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('kunGui', { listProviderQuotas: list })
  await i18n.changeLanguage('en')
  clearProviderQuotaListCache()
  pick.mockClear(); confirming.mockClear()
  list.mockReset().mockResolvedValue({ entries: [{ providerId: 'a', providerName: 'Personal', status: 'available',
    metrics: [{ id: 'weekly', label: 'Weekly', unit: 'percent', usedPercent: 14 }] }] })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  await act(async () => root.render(createElement(ComposerSourcePicker, {
    sources: [base, work], currentId: 'a', model: 'common', disabled: false, compact: false,
    onOpenChange: vi.fn(), onConfirmingChange: confirming, onSelect: pick
  })))
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove(); vi.unstubAllGlobals(); clearProviderQuotaListCache()
})

describe('source picker popover', () => {
  it('anchors quota cards to the trigger but keeps the source list above the composer', async () => {
    host.setAttribute('data-composer-stack', '')
    host.getBoundingClientRect = () => new DOMRect(20, 420, 780, 210)
    const trigger = button('.ds-src-trigger')
    trigger.getBoundingClientRect = () => new DOMRect(600, 600, 180, 28)
    const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(150)
    const checkPosition = (selector: string, anchorTop: number) => {
      const { top, left, width } = button(selector).style
      expect(parseFloat(top) + 150).toBe(anchorTop - 8)
      expect(parseFloat(left) + parseFloat(width)).toBe(780)
    }
    vi.useFakeTimers()
    try {
      await act(async () => {
        trigger.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }))
        vi.advanceTimersByTime(350)
      })
      checkPosition('[role=tooltip]', 600)
      await click('[data-source-quota-trigger]')
      checkPosition('[data-source-view=direct]', 600)
      await click('[data-source-trigger]')
      checkPosition('[data-source-view=list]', 420)
    } finally {
      vi.useRealTimers()
      height.mockRestore()
    }
  })

  it('checks quota directly, retries only the current source and never changes the route', async () => {
    expect(button('[data-source-quota-trigger]').textContent).toContain('86%')
    await click('[data-source-quota-trigger]')
    expect(document.querySelector('[data-source-view=direct] meter')).not.toBeNull()
    list.mockResolvedValueOnce({ entries: [{ providerId: 'a', status: 'error', metrics: [] }] })
    await click('[data-source-refresh]')
    expect(list).toHaveBeenLastCalledWith({ providerId: 'a', forceRefresh: true })
    expect(button('[data-source-refresh]').textContent).toContain('Retry')
    await key('Escape')
    expect(document.activeElement).toBe(button('[data-source-quota-trigger]'))
    expect(pick).not.toHaveBeenCalled()
  })

  it('separates details from a one-click equivalent account change and restores focus', async () => {
    await click('[data-source-trigger]')
    await key('ArrowDown'); await key('ArrowRight')
    const detail = '[data-source-row=b] [data-source-details]'
    expect(document.activeElement).toBe(button(detail))
    await click(detail)
    await key('Escape')
    expect(document.activeElement).toBe(button(detail))
    expect(pick).not.toHaveBeenCalled()
    await click('[data-source-row=b] [data-source-choose]')
    expect(pick).toHaveBeenCalledExactlyOnceWith(work, 'common')
    expect(document.querySelector('[role=dialog]')).toBeNull()
  })

  it('preselects a unique search hit, respects IME and keeps a rejected selection open', async () => {
    await click('[data-source-trigger]'); await key('/')
    const field = document.querySelector('input')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, 'fast')
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await key('Enter', true)
    expect(document.querySelector('[data-source-view=list]')).not.toBeNull()
    await key('Enter')
    expect(button('[aria-checked=true]').textContent).toBe('fast')
    expect(confirming).toHaveBeenLastCalledWith(true)
    pick.mockReturnValueOnce(false)
    await click('[data-source-apply]')
    expect(pick).toHaveBeenCalledExactlyOnceWith(work, 'fast')
    expect(document.querySelector('[role=alert]')).not.toBeNull()
    await key('Escape')
    expect(confirming).toHaveBeenLastCalledWith(false)
    expect(document.querySelector('input')?.value).toBe('fast')
  })
})
