// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../../i18n'
import { clearProviderQuotaListCache } from '../../hooks/provider-quota-list-cache'
import { clearComposerSubscriptionQuotaCache } from '../../hooks/composer-subscription-quota-cache'
import { ComposerSourcePicker } from './ComposerSourcePicker'
import type { ComposerSource } from './composer-source-types'
import { choiceFor, emptyOrder, orderKey, readOrder, writeOrder } from './quota-handoff-order'

vi.mock('../../agent/composer-subscription-quota-client', () => ({ requestComposerSubscriptionQuota: async () => ({ entry: null }) }))
const kun: ComposerSource = { id: 'kun', harnessId: 'kun', agentLabel: 'Kun', label: 'ChatGPT 订阅', groupId: 'work',
  presetId: 'codex', models: ['gpt-6.3-astra'], billing: 'subscription', quota: { kind: 'provider', providerId: 'work' } }
const plan: ComposerSource = { ...kun, id: 'plan', groupId: 'other', label: 'MiniMax', presetId: 'minimax',
  quota: { kind: 'provider', providerId: 'other' }, models: ['mini-a', 'mini-b'] }
const agent = (id: string, label: string, models: string[]): ComposerSource => ({
  id, harnessId: id, agentLabel: label, label: `${label} 账号`, groupId: id, models, billing: 'subscription',
  quota: { kind: 'subscription', request: { harnessId: id, credentialMode: 'native-login' } }
})
const grok = agent('grok', 'Grok Build', ['grok-4.7'])
const devin: ComposerSource = { ...agent('devin', 'Devin', ['adaptive', 'swe-2-1-medium', 'swe-2-flash-medium',
  'swe-2-flash-medium-priority', 'claude-opus-5-6-medium', 'gpt-6-3-astra-medium', 'pool']), failoverQuotaModelIds: ['pool'] }
const initial = { ...emptyOrder(), enabled: true, agents: [choiceFor(grok), choiceFor(devin, 'swe-2-1-medium')] }
const sources = [kun, plan, grok, devin]
const onSelect = vi.fn(() => true)
let root: Root
let host: HTMLElement
const find = (selector: string) => document.querySelector<HTMLElement>(selector)!
const nodes = (selector: string) => Array.from(document.querySelectorAll<HTMLElement>(selector))
const click = (selector: string, index = 0) => act(async () => nodes(selector)[index].click())
const key = (key: string, target: EventTarget = document.activeElement!, isComposing = false) => act(async () => {
  target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, isComposing }))
})
const input = (text: string) => act(async () => {
  const search = find('[role=combobox]')
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, text)
  search.dispatchEvent(new Event('input', { bubbles: true }))
})
const render = (catalog = sources, current = kun) => act(async () => {
  root.render(createElement(ComposerSourcePicker, { sources: catalog, currentId: current.id, model: current.models[0],
    disabled: false, compact: false, onOpenChange: vi.fn(), onConfirmingChange: vi.fn(), onSelect }))
})
async function open(current = kun) {
  await render(sources, current)
  await click('[data-quota-settings]')
  await click('[data-quota-order]')
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('kunGui', { listProviderQuotas: async () => ({ entries: [{ providerId: 'work', providerName: 'Work', status: 'available',
    metrics: [{ id: '5h', label: '5h', unit: 'percent', usedPercent: 15 }] }] }) })
  await i18n.changeLanguage('zh-CN')
  window.localStorage.clear()
  writeOrder(orderKey(kun), initial)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  clearProviderQuotaListCache()
  clearComposerSubscriptionQuotaCache()
  window.localStorage.clear()
  vi.unstubAllGlobals()
  expect(onSelect).not.toHaveBeenCalled()
})

describe('auto-switch editor inside the composer popup', () => {
  it('searches only eligible models, respects composition and restores the edited row without committing', async () => {
    await open()
    expect(find('.qh-current').textContent).toContain('85%')
    expect(find('.qh-guide').textContent).toContain('Grok Build')
    expect(find('.qh-body select')).toBeNull()
    expect(find('[data-order-model=grok]')).toBeNull()
    find('.qh-body').scrollTop = 51
    await click('[data-order-model=devin]')
    expect(document.activeElement).toBe(find('[role=combobox]'))
    expect(nodes('[role=option]')).toHaveLength(6)
    expect(find('[aria-selected=true]').textContent).toContain('swe-2-1-medium')
    await click('.qh-filters button', 2)
    expect(nodes('[role=option]').map(node => node.textContent)).toEqual(['claude-opus-5-6-medium'])
    await input('zzz')
    expect(nodes('[role=option]')).toHaveLength(0)
    await click('.ds-src-empty button')
    await input('SWE 2.flash')
    expect(nodes('[role=option]')).toHaveLength(2)
    await key('Enter', document.activeElement!, true)
    await key('ArrowDown')
    expect(find('[data-active=true][role=option]').textContent).toContain('priority')
    await key('Enter')
    expect(document.activeElement).toBe(find('[data-order-model=devin]'))
    expect(find('.qh-body').scrollTop).toBe(51)
    expect(find('[data-order-model=devin]').textContent).toBe('swe-2-flash-medium-priority')
    await click('[data-order-model=devin]')
    await input('claude')
    await key('Escape')
    await click('[data-order-preview]')
    expect(find('[data-preview-agent=devin]').textContent).toContain('swe-2-flash-medium-priority')
    expect(readOrder(orderKey(kun))).toEqual(initial)
    await key('Escape')
    expect(document.activeElement).toBe(find('[data-order-preview]'))
    await click('[data-order-apply]')
    expect(readOrder(orderKey(kun)).agents[1]).toEqual(choiceFor(devin, 'swe-2-flash-medium-priority'))
  })

  it('closes only the innermost menu on Escape, moves the right row and previews the policy', async () => {
    await open()
    await click('.qh-options', 1)
    expect(find('[role=menuitem]').textContent).toBe('上移一位')
    await key('Escape')
    expect(find('.qh-menu')).toBeNull()
    expect(document.activeElement).toBe(nodes('.qh-options')[1])
    await click('.qh-options', 1)
    await click('[role=menuitem]')
    expect(find('.qh-guide').textContent).toContain('Devin')
    expect(document.activeElement).toBe(find('[data-handle=agent]'))
    await click('.qh-rule')
    await key('ArrowDown')
    expect(document.activeElement?.textContent).toBe('剩余额度最多')
    await click('[role=menuitemradio]', 1)
    expect(find('.qh-guide').textContent).toContain('条件相同')
    await click('[data-order-preview]')
    expect(find('.qh-note').textContent).toContain('剩余额度最多')
    await click('[data-order-apply]')
    await click('.qh-rule', 1)
    await click('[role=menuitemradio]', 1)
    await click('[data-order-preview]')
    expect(nodes('[data-preview-agent]').map(node => node.dataset.previewAgent)).toEqual(['kun'])
    await key('Escape')
    await click('[data-order-cancel]')
    expect(readOrder(orderKey(kun))).toEqual(initial)
  })

  it('keeps model changes private to the plan editor until applied, and supports cancelling a new Kun slot', async () => {
    await open(grok)
    await click('.qh-header [role=switch]')
    await click('[data-add-agents]')
    await click('input[aria-label="添加 Kun Agent"]')
    await click('[data-order-apply]')
    await click('[data-add-plan=plan]')
    await click('[data-order-model=plan]')
    await click('[role=option]', 1)
    expect(find('[data-order-model=plan]').textContent).toBe('mini-b')
    await key('Escape')
    expect(find('[data-order-page=agents]')).not.toBeNull()
    await click('[data-order-cancel]')
    expect(nodes('[data-handle=agent]')).toHaveLength(0)
    expect(find('[data-order-apply]').hasAttribute('disabled')).toBe(false)
    expect(readOrder(orderKey(grok))).toEqual(emptyOrder())
  })

  it('keeps the rule menu in the popup and flips it above the trigger on a zoomed, short viewport', async () => {
    await open()
    const popup = find('[data-source-view=order]')
    const trigger = nodes('.qh-rule')[2]
    Object.defineProperties(popup, { offsetHeight: { value: 300 }, clientHeight: { value: 298 } })
    popup.getBoundingClientRect = () => new DOMRect(10, 50, 600, 450)
    trigger.getBoundingClientRect = () => new DOMRect(20, 410, 560, 60)
    await click('.qh-rule', 2)
    const menu = find('.qh-menu')
    expect(menu.parentElement).toBe(popup)
    Object.defineProperty(menu, 'offsetHeight', { value: 122 })
    find('.qh-body').dispatchEvent(new Event('scroll'))
    expect(menu.style.top).toBe('114px')
    trigger.getBoundingClientRect = () => new DOMRect(20, 80, 560, 60)
    find('.qh-body').dispatchEvent(new Event('scroll'))
    expect(menu.style.top).toBe('64px')
    await click('[role=menuitemradio]', 2)
    expect(find('.qh-rules').textContent).toContain('最长 7 天')
    expect(document.activeElement).toBe(trigger)
    await click('[data-order-cancel]')
    expect(readOrder(orderKey(kun))).toEqual(initial)
  })

  it('shows the insertion edge, handles drag cancellation, and keeps keyboard moves on the same item', async () => {
    await open()
    const grip = find('[data-handle=agent]')
    const rows = nodes('[data-sort-row]')
    rows.forEach((row, i) => { row.getBoundingClientRect = () => new DOMRect(0, i * 68, 460, 68) })
    const pointer = (type: string, y: number) => act(async () => {
      grip.dispatchEvent(new MouseEvent(type, { bubbles: true, clientY: y, button: 0 }))
    })
    await pointer('pointerdown', 32)
    await pointer('pointermove', 98)
    expect(rows[1].dataset.drop).toBe('after')
    await pointer('pointercancel', 98)
    expect(find('[data-drop]')).toBeNull()
    expect(find('[data-handle=agent]')).toBe(grip)
    await pointer('pointerdown', 32)
    await pointer('pointermove', 99)
    await pointer('pointerup', 99)
    expect(nodes('[data-handle=agent]')[1]).toBe(grip)
    expect(document.activeElement).toBe(grip)
    expect(find('.qh-guide').textContent).toContain('Devin')
    await key('ArrowUp')
    expect(find('[data-handle=agent]')).toBe(grip)
    expect(find('.qh-guide').textContent).toContain('Grok Build')
    expect(readOrder(orderKey(kun))).toEqual(initial)
  })

  it('does not apply a selection across a live source replacement', async () => {
    await open()
    await click('[data-order-model=devin]')
    await render([kun, plan, grok, { ...devin, presetId: 'other' }])
    expect(nodes('[role=option]')).toHaveLength(0)
    await key('Enter')
    await key('Escape')
    expect(find('[data-order-page=main]').textContent).toContain('来源不可用')
    expect(readOrder(orderKey(kun))).toEqual(initial)
  })
})
