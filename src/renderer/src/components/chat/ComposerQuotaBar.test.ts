// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProviderQuotaEntry } from '@shared/provider-quota'
import i18n from '../../i18n'
import { clearComposerSubscriptionQuotaCache } from '../../hooks/composer-subscription-quota-cache'
import { clearProviderQuotaListCache } from '../../hooks/provider-quota-list-cache'
import { ComposerSourcePicker } from './ComposerSourcePicker'
import { orderKey, readOrder } from './quota-handoff-order'
import type { ComposerSource } from './composer-source-types'

const subscription = vi.hoisted(() => vi.fn())
vi.mock('../../agent/composer-subscription-quota-client', () => ({ requestComposerSubscriptionQuota: subscription }))
const list = vi.fn()
const select = vi.fn(() => true)
const confirming = vi.fn()
const source = (id: string, presetId = 'codex'): ComposerSource => ({
  id, presetId, label: id, groupId: id, harnessId: 'kun', agentLabel: 'Kun', models: ['shared'],
  billing: 'subscription', quota: { kind: 'provider', providerId: id }
})
const entry = (providerId: string, ...used: number[]): ProviderQuotaEntry => ({
  providerId, providerName: providerId, status: 'available',
  metrics: used.map((usedPercent, i) => ({ id: `limit-${i}`, label: i ? 'Weekly' : '5h', unit: 'percent', usedPercent }))
})
let host: HTMLDivElement
let root: Root
let width: number
let resize: () => void
const get = (selector: string) => document.querySelector<HTMLElement>(selector)!
const click = (selector: string) => act(async () => get(selector).click())
const badges = () => Array.from(host.querySelectorAll('[data-source-quota-trigger]'), (el) => el.textContent)
const escape = () => act(async () => {
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
})
const render = (sources: ComposerSource[], currentId = sources[0].id, key = 'one') => act(async () => {
  root.render(createElement(ComposerSourcePicker, {
    key, sources, currentId, model: 'shared', compact: false, disabled: false, onOpenChange: vi.fn(),
    onConfirmingChange: confirming, onSelect: select
  }))
})

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('kunGui', { listProviderQuotas: list })
  await i18n.changeLanguage('en')
  window.localStorage.clear()
  clearProviderQuotaListCache()
  clearComposerSubscriptionQuotaCache()
  list.mockReset().mockImplementation(async ({ providerId }) => ({ entries: [entry(providerId, 25)] }))
  subscription.mockReset()
  select.mockClear()
  confirming.mockClear()
  host = document.createElement('div')
  host.setAttribute('data-composer-source-control', '')
  width = 620
  Object.defineProperty(host, 'clientWidth', { get: () => width })
  vi.stubGlobal('ResizeObserver', class {
    constructor(private measure: () => void) {}
    observe(node: HTMLElement) { if (node === host) resize = this.measure }
    disconnect() {}
  })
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
})

describe('detached composer quota bar', () => {
  it('shows real zeroes and the tightest matched window, not unknown icons, balances, bad data or duplicate routes', async () => {
    const personal = source('personal')
    const same = { ...personal, id: 'agent-route', harnessId: 'codex' }
    list.mockResolvedValue({ entries: [entry('personal', 0), entry('team', 10, 76), entry('bad', NaN, 109),
      { ...entry('balance'), metrics: [{ id: 'balance', label: 'Balance', remaining: 10, unit: 'USD' }] }] })
    await render([personal, source('team'), same, source('bad'), source('balance'), source('unknown', 'no-logo')], same.id)
    expect(badges()).toEqual(['0%', '76%'])
    expect(list).toHaveBeenCalledTimes(4)
    expect(host.querySelectorAll('[data-provider-icon=codex]')).toHaveLength(2)
    expect(get('[data-mark=true]').dataset.sourceQuotaTrigger).toBe(same.id)
    await click('[data-quota-settings]')
    expect(document.querySelectorAll('input[type=checkbox]')).toHaveLength(2)
    await click('[data-quota-mode=left]')
    expect(badges()).toEqual(['100%', '24%'])
    await click('[data-source-done]')
    expect(document.activeElement).toBe(get('[data-quota-settings]'))
    await click('[data-source-quota-trigger=team]')
    expect(Array.from(document.querySelectorAll('meter'), (el) => el.value)).toEqual([90, 24])
    expect(select).not.toHaveBeenCalled()
  })

  it('offers MiniMax shared plan windows in settings even when another source is active', async () => {
    const plan = { ...source('minimax-token-plan', 'minimax'), models: ['MiniMax-M4'] }
    list.mockResolvedValue({ entries: [entry('current', 25), {
      ...entry(plan.id), presetId: plan.presetId, metrics: [
        { id: 'interval-0', label: 'general interval quota', unit: 'requests', usedPercent: 4 },
        { id: 'weekly-0', label: 'general weekly quota', unit: 'requests', usedPercent: 30, windowSeconds: 7 * 86_400 }
      ]
    }] })
    await render([source('current'), plan])
    expect(badges()).toEqual(['25%', '30%'])
    await click('[data-quota-settings]')
    await click('[data-quota-none]')
    await click('input[aria-label="minimax-token-plan"]')
    await click('[data-quota-mode=left]')
    await click('[data-source-done]')
    expect(badges()).toEqual(['70%'])
    await click('[data-source-quota-trigger="minimax-token-plan"]')
    expect(Array.from(document.querySelectorAll('meter'), (el) => el.value)).toEqual([96, 70])
    expect(select).not.toHaveBeenCalled()
  })

  it('keeps manual choices across remounts, can hide every source and follows new sources only on automatic', async () => {
    const first = [source('A'), source('B')]
    const next = [...first, source('C')]
    await render(first)
    await click('[data-quota-settings]')
    await click('input[aria-label=A]')
    expect(get('[role=switch]').getAttribute('aria-checked')).toBe('false')
    expect(get('[data-source-quota-trigger]').dataset.sourceQuotaTrigger).toBe('B')
    expect(get('[data-mark=true]')).toBeNull()
    await click('[data-quota-mode=left]')
    await escape()
    list.mockClear()
    await render(next, 'C', 'two')
    expect(badges()).toEqual(['75%'])
    expect(list).not.toHaveBeenCalled()
    await click('[data-quota-refresh]')
    expect(list).toHaveBeenCalledExactlyOnceWith({ providerId: 'B', forceRefresh: true })
    await click('[data-quota-settings]')
    await click('[data-quota-all]')
    expect(badges()).toHaveLength(3)
    await click('[data-quota-none]')
    await click('[data-source-done]')
    await render(next, 'C', 'three')
    expect(host.querySelectorAll('button')).toHaveLength(1)
    expect(get('[data-quota-refresh]')).toBeNull()
    await click('[data-quota-settings]')
    await click('[role=switch]')
    await click('[data-source-done]')
    await render([...next, source('D')], 'C')
    expect(badges()).toHaveLength(4)
    expect(select).not.toHaveBeenCalled()
  })

  it('pins the current source when the slot shrinks and requires an explicit confirmation after opening overflow details', async () => {
    const other = { ...source('A'), models: ['different'] }
    await render([other, source('B'), source('C')], 'C')
    await act(async () => { width = 202; resize() })
    expect(get('[data-source-quota-trigger]').dataset.sourceQuotaTrigger).toBe('C')
    expect(get('[data-quota-more]').textContent).toBe('+2')
    await click('[data-quota-more]')
    await click('[data-source-view=more] .ds-quota-option')
    expect(get('[data-source-view=direct]').textContent).toContain('different')
    await click('[data-source-view=direct] .ds-src-primary')
    expect(confirming).toHaveBeenLastCalledWith(true)
    expect(select).not.toHaveBeenCalled()
    await escape()
    expect(get('[data-source-view=direct]')).not.toBeNull()
    await escape()
    expect(get('[data-source-view=more]')).not.toBeNull()
    await escape()
    await act(async () => { width = 620; resize() })
    expect(get('[data-quota-more]')).toBeNull()
    await click('[data-source-quota-trigger=A]')
    await click('[data-source-view=direct] .ds-src-primary')
    await click('[data-source-apply]')
    expect(select).toHaveBeenCalledExactlyOnceWith(other, 'different')
  })

  it('retries a failed read without treating a missing value as zero or changing the manual selection', async () => {
    list.mockRejectedValueOnce(new Error('offline'))
    await render([source('A'), source('B')])
    expect(badges()).toEqual(['25%'])
    await click('[data-quota-settings]')
    await click('[data-quota-none]')
    await click('[aria-label="Retry A"]')
    expect(list).toHaveBeenLastCalledWith({ providerId: 'A', forceRefresh: true })
    expect(document.querySelectorAll('input[type=checkbox]')).toHaveLength(2)
    expect(badges()).toHaveLength(0)
    await click('input[aria-label=A]')
    expect(badges()).toEqual(['25%'])
  })

  it('pins the active plan, reorders only backups, and applies changes only on Save', async () => {
    const current = source('current')
    await render([current, source('MiniMax', 'minimax'), source('Kimi', 'kimi')])
    await click('[data-quota-settings]')
    await click('[data-quota-order]')
    await click('.qh-header [role=switch]')
    await click('[data-manage-plans]')
    expect(get('[data-pinned]')?.textContent).toContain('current')
    await click('[data-add-plan=MiniMax]')
    await click('[data-add-plan=Kimi]')
    expect(document.querySelectorAll('[data-handle=plan]')).toHaveLength(2)
    await act(async () => {
      get('[data-handle=plan]').dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowDown' }))
    })
    await click('[data-order-apply]')
    await click('[data-order-preview]')
    expect(get('[data-preview-agent=kun]').textContent).toMatch(/current.*Kimi.*MiniMax/)
    expect(readOrder(orderKey(current)).enabled).toBe(false)
    await escape()
    await click('[data-order-apply]')
    expect(readOrder(orderKey(current)).plans.map(({ id }) => id)).toEqual(['Kimi', 'MiniMax'])
    await click('[data-quota-order]')
    await click('.qh-header [role=switch]')
    await click('[data-order-cancel]')
    expect(readOrder(orderKey(current)).enabled).toBe(true)
    expect(select).not.toHaveBeenCalled()
  })

  it('saves and previews multiple named accounts of the current Agent with their own models', async () => {
    const named = (id: string): ComposerSource => ({ ...source(id, 'claude-subscription'), harnessId: 'claude-code',
      agentLabel: 'Claude Code', models: ['alternative', 'shared'], quota: { kind: 'subscription', request: {
        harnessId: 'claude-code', credentialMode: 'native-login', providerId: id, accountId: `owner-${id}` } } })
    subscription.mockResolvedValue({ entry: null })
    const current = named('Work')
    await render([current, named('Personal'), named('Spare')])
    await click('[data-quota-settings]')
    await click('[data-quota-order]')
    await click('.qh-header [role=switch]')
    await click('[data-add-agents]')
    await click('input[aria-label="Add Claude Code · Personal"]')
    await click('input[aria-label="Add Claude Code · Spare"]')
    await click('[data-order-apply]')
    await click('[data-order-preview]')
    const rows = document.querySelectorAll('[data-preview-agent="claude-code"]')
    expect(rows).toHaveLength(3)
    for (const [index, id] of ['Work', 'Personal', 'Spare'].entries()) expect(rows[index].textContent).toContain(id)
    await click('[data-order-apply]')
    await click('[data-order-apply]')
    expect(readOrder(orderKey(current)).agents).toMatchObject([{ id: 'Personal', model: 'shared' }, { id: 'Spare', model: 'shared' }])
  })

  it('lets another agent add Kun as one slot without reusing a shared subscription or a paid API', async () => {
    const codex: ComposerSource = { ...source('native'), harnessId: 'codex', agentLabel: 'Codex',
      quota: { kind: 'subscription', request: { harnessId: 'codex', credentialMode: 'native-login' } } }
    subscription.mockResolvedValue({ entry: entry('native', 20) })
    await render([codex, source('ChatGPT'), source('Kimi', 'kimi'), { ...source('paid'), billing: 'api' }])
    await click('[data-quota-settings]')
    await click('[data-quota-none]')
    await click('[data-quota-order]')
    await click('.qh-header [role=switch]')
    await click('[data-add-agents]')
    await click('input[aria-label="Add Kun Agent"]')
    await click('[data-order-apply]')
    expect(get('[data-order-page=plans]').textContent).toContain('Shares the allowance with Codex')
    expect(document.querySelectorAll('[data-add-plan]')).toHaveLength(1)
    await click('[data-add-plan=Kimi]')
    await click('[data-order-apply]')
    await click('[data-order-preview]')
    expect(Array.from(document.querySelectorAll<HTMLElement>('[data-preview-agent]'), node => node.dataset.previewAgent)).toEqual(['codex', 'kun'])
    await click('[data-order-apply]')
    await click('[data-order-apply]')
    expect(readOrder(orderKey(codex))).toMatchObject({ agents: ['kun'], plans: [{ id: 'Kimi' }] })
    expect(badges()).toEqual([])
    expect(select).not.toHaveBeenCalled()
  })

  it('scopes native reads to their workspace and does not reuse a reading from a different account', async () => {
    const native = (workspaceRoot: string): ComposerSource => ({ ...source('native'), harnessId: 'claude-code',
      quota: { kind: 'subscription', request: { harnessId: 'claude-code', credentialMode: 'native-login', workspaceRoot } } })
    const account = (accountId: string): ComposerSource => ({ ...source(accountId), quota: { kind: 'provider', providerId: 'p', accountId } })
    list.mockResolvedValue({ entries: [{ ...entry('p', 42), accountId: 'one' }, { ...entry('p', 73), accountId: 'two' }] })
    subscription.mockResolvedValueOnce({ entry: entry('native', 8) }).mockResolvedValueOnce({ entry: null })
    await render([native('/first'), account('one'), account('two')])
    expect(badges()).toEqual(['8%', '42%', '73%'])
    expect(get('[data-agent-icon=claude-code]')).not.toBeNull()
    await render([native('/second'), account('other')])
    expect(subscription).toHaveBeenLastCalledWith(expect.objectContaining({ workspaceRoot: '/second' }))
    expect(badges()).toEqual([])
    await click('[data-quota-settings]')
    expect(get('[role=status]').textContent).toContain('No displayable quotas')
    expect(get('[data-source-trigger]')).not.toBeNull()
  })
})
