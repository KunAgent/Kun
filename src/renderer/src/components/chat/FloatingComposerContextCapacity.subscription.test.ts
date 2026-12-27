// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RequestContextSnapshot } from '../../agent/types'
import type { ComposerSubscriptionQuotaResult } from '@shared/composer-subscription-quota'
import {
  FloatingComposerContextCapacity,
  calculateContextCapacityPopoverPlacement,
  requestContextSnapshotMatchesSelection
} from './FloatingComposerContextCapacity'
import i18n from '../../i18n'

const state = vi.hoisted(() => ({
  chat: {
    lastContextSnapshot: null as RequestContextSnapshot | null,
    composerHarnessId: 'codex',
    composerProviderId: '',
    composerGatewayBinding: null as unknown
  },
  quota: { result: null as ComposerSubscriptionQuotaResult | null, refreshing: false, verifyingIdentity: false, refresh: vi.fn(), revalidate: vi.fn() }
}))
vi.mock('../../store/chat-store', () => ({ useChatStore: (selector: (value: typeof state.chat) => unknown) => selector(state.chat) }))
vi.mock('../../store/harness-store', () => ({ useHarnessStore: (selector: (value: unknown) => unknown) => selector({ rows: [{ definition: { id: 'codex', displayName: 'Codex' } }] }) }))
vi.mock('../../hooks/use-composer-subscription-quota', () => ({ useComposerSubscriptionQuota: () => state.quota }))
const tokensCss = readFileSync(resolve('src/renderer/src/styles/base-shell/tokens-window-workspace.css'), 'utf8')

const snapshot: RequestContextSnapshot = {
  threadId: 'thread', model: 'gpt', providerId: 'default', stepIndex: 0, contextWindowTokens: 100_000,
  softThresholdTokens: 90_000, hardThresholdTokens: 100_000, estimatedInputTokens: 10_000,
  breakdown: { tools: 0, system: 0, skills: 0, messages: 10_000, other: 0 }, toolCount: 0, activeSkillIds: [],
  contextManagement: 'sdk-managed', nativeHistory: 'known', occupancySource: 'agent'
}
const quota: ComposerSubscriptionQuotaResult = {
  refreshedAt: '2026-10-11T08:00:00Z', entry: {
    providerId: 'native-codex', providerName: 'Codex', status: 'available', summary: 'Plus',
    metrics: [
      { id: 'primary', label: 'Primary', unit: 'percent', usedPercent: 100, windowSeconds: 18_000, resetsAt: '2026-10-11T13:00:00Z' },
      { id: 'weekly', label: 'Weekly', unit: 'percent', usedPercent: 14, windowSeconds: 604_800 }
    ]
  }
}

describe('composer context and subscription popup', () => {
  let root: Root, host: HTMLDivElement
  beforeEach(async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    state.chat.lastContextSnapshot = null; state.quota.result = null; state.quota.refreshing = false; state.quota.verifyingIdentity = false
    state.quota.refresh.mockReset(); state.quota.revalidate.mockReset()
    await i18n.changeLanguage('en')
    vi.useFakeTimers()
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 1)
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => undefined)
    host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  })
  afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
  const render = async (): Promise<void> => {
    await act(async () => root.render(createElement(FloatingComposerContextCapacity, {
      compact: false, route: 'chat', activeThreadId: 'thread', selectedModel: 'gpt', selectedProviderId: 'default',
      subscriptionSelection: { harnessId: 'codex', credentialMode: 'native-login' }
    })))
  }
  const open = async (): Promise<void> => { await act(async () => host.querySelector<HTMLButtonElement>('button')!.click()) }

  it('never paints a guessed 32k capacity as exhausted while the SDK has not reported its window', async () => {
    state.chat.lastContextSnapshot = { ...snapshot, contextWindowTokens: 32_000, contextWindowKnown: false,
      estimatedInputTokens: 40_600, nativeHistory: 'none', occupancySource: 'estimate',
      breakdown: { tools: 33_500, system: 1_600, skills: 5_480, messages: 20, other: 0 } }
    state.quota.result = quota
    await render(); await open()
    const popup = document.querySelector('[data-context-capacity-popover]')!
    expect(popup.textContent).toContain('Waiting for Agent context capacity')
    expect(popup.textContent).not.toContain('32.0k')
    expect(popup.querySelector('[data-context-capacity-empty]')).toBeNull()
    expect(popup.querySelector('[data-composer-subscription-quota]')).not.toBeNull()
    expect(popup.querySelector('[data-context-threshold-label]')).toBeNull()
    expect(popup.querySelector('.ds-context-capacity')!.textContent).not.toContain('100%')
  })

  it('draws the pending ring and its popover accent with defined theme tokens and evenly spaced dashes', async () => {
    state.chat.lastContextSnapshot = { ...snapshot, contextWindowTokens: 32_000, contextWindowKnown: false,
      nativeHistory: 'none', occupancySource: 'estimate' }
    await render(); await open()
    const ring = host.querySelector('[data-context-ring-pending]')!
    const [dash, gap] = ring.getAttribute('stroke-dasharray')!.split(' ').map(Number)
    expect(gap).toBeGreaterThan(dash)
    expect(Math.round(2 * Math.PI * Number(ring.getAttribute('r')) / (dash + gap) * 1000) % 1000).toBe(0)
    const markup = host.innerHTML + document.querySelector('[data-context-capacity-popover]')!.innerHTML
    const used = new Set([...markup.matchAll(/var\((--ds-[a-z-]+)\)/g)].map((match) => match[1]))
    expect(used).toContain('--ds-text-muted')
    for (const token of used) expect(tokensCss).toMatch(new RegExp(`${token}\\s*:`))
  })

  it('combines restored native context without a provider id with the explicit default selection and quota', async () => {
    state.chat.lastContextSnapshot = { ...snapshot, providerId: undefined }
    state.quota.result = quota
    await render(); await open()
    const popup = document.querySelector('[data-context-capacity-popover]')!
    expect(host.querySelectorAll('button')).toHaveLength(1)
    expect(popup.querySelector('.ds-context-capacity')).not.toBeNull()
    expect(popup.querySelector('[data-context-capacity-empty]')).toBeNull()
    expect(popup.querySelector('[data-composer-subscription-quota]')).not.toBeNull()
  })

  it('keeps the shared entry outside the optional toolbar hiding rule even without a quota response', async () => {
    state.chat.lastContextSnapshot = snapshot
    await render()
    expect(host.querySelector('[data-composer-capacity-trigger="context"]')).not.toBeNull()
    expect(host.querySelector('.ds-composer-context-control')).toBeNull()
    expect(host.querySelector('.ds-composer-subscription-control')).not.toBeNull()
  })

  it('shows no placeholder when neither source has useful data', async () => {
    await render(); expect(host.childElementCount).toBe(0)
    state.quota.result = { ...quota, entry: { ...quota.entry!, status: 'missing_credentials' } }
    await render(); expect(host.childElementCount).toBe(0)
  })

  it('keeps one combined popup with pending context when only quota is available', async () => {
    state.quota.result = quota
    await render()
    expect(host.querySelector('[data-composer-capacity-trigger="subscription"]')).not.toBeNull()
    await open()
    const popup = document.querySelector('[data-context-capacity-popover]')!
    expect(popup.querySelector('[data-context-capacity-empty]')).not.toBeNull()
    expect(popup.textContent).toContain('No context statistics reported')
    expect(host.querySelectorAll('button')).toHaveLength(1)
    expect(popup.textContent).toContain('0% left')
    expect(popup.textContent).toContain('86% left')
    expect(popup.textContent).toContain('Weekly')
    expect(popup.textContent).toContain('Plus')
    expect(popup.querySelector('[aria-valuenow="0"]')).not.toBeNull()
  })

  it('keeps context usage above subscription remaining and refreshes the selected subscription', async () => {
    state.chat.lastContextSnapshot = snapshot; state.quota.result = quota
    await render(); await open()
    const popup = document.querySelector('[data-context-capacity-popover]')!
    expect(popup.querySelector('.ds-context-capacity')?.nextElementSibling?.hasAttribute('data-composer-subscription-quota')).toBe(true)
    expect(popup.textContent).toContain('10%')
    expect(popup.querySelectorAll('[role="dialog"]')).toHaveLength(0)
    await act(async () => popup.querySelector<HTMLButtonElement>('[aria-label="Refresh subscription limits"]')!.click())
    expect(state.quota.refresh).toHaveBeenCalledOnce()
  })

  it('rolls changed figures but never rolls between subscription identities', async () => {
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false })))
    const select = (scopeKey: string, usedPercent: number) => {
      state.quota.result = { ...quota, scopeKey, entry: { ...quota.entry!,
        metrics: [{ id: 'weekly', label: 'Weekly', unit: 'percent', usedPercent }] } }
    }
    select('first', 30)
    await render(); await open()
    expect(document.querySelector('.kq-number')).toBeNull()
    select('first', 32)
    await render()
    expect(document.querySelector('.kq-number[data-motion="down"] .kq-number-label')?.textContent).toBe('68% left')
    select('second', 55)
    await render()
    expect(document.querySelector('.kq-number')).toBeNull()
    expect(document.querySelector('[data-context-capacity-popover]')?.textContent).toContain('45% left')
  })

  it('revalidates on opening and hides previous-account figures while retaining the existing trigger', async () => {
    state.quota.result = quota
    await render(); await open()
    expect(state.quota.revalidate).toHaveBeenCalledOnce()
    state.quota.result = null; state.quota.verifyingIdentity = true
    await render()
    expect(host.querySelector('[data-composer-capacity-trigger="subscription"]')).not.toBeNull()
    expect(document.querySelector('[data-composer-subscription-checking]')).not.toBeNull()
    expect(document.querySelector('[data-context-capacity-popover]')?.textContent).not.toContain('86% left')
    state.quota.result = { ...quota, scopeKey: 'new-account', entry: { ...quota.entry!, providerName: 'New account',
      metrics: [{ id: 'weekly', label: 'Weekly', unit: 'percent', usedPercent: 50 }] } }
    state.quota.verifyingIdentity = false
    await render()
    expect(document.querySelector('[data-context-capacity-popover]')?.textContent).toContain('New account')
    expect(document.querySelector('[data-context-capacity-popover]')?.textContent).toContain('50% left')
  })

  it('retains keyboard focus inside the portal, closes on Escape, and restores the trigger', async () => {
    state.quota.result = quota
    await render()
    const trigger = host.querySelector<HTMLButtonElement>('button')!
    await act(async () => trigger.focus())
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Refresh subscription limits"]')!.focus())
    await act(async () => vi.advanceTimersByTime(200))
    expect(document.querySelector('[data-context-capacity-popover]')).not.toBeNull()
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))
    expect(document.querySelector('[data-context-capacity-popover]')).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })

  it('localizes remaining allowance and does not invent a five-hour window for an unknown primary label', async () => {
    await act(async () => i18n.changeLanguage('zh'))
    state.quota.result = { ...quota, entry: { ...quota.entry!, metrics: [{ id: 'primary', label: 'Primary', unit: 'percent', usedPercent: 40 }] } }
    await render(); await open()
    const popup = document.querySelector('[data-context-capacity-popover]')!
    expect(popup.textContent).toContain('剩余 60%')
    expect(popup.textContent).toContain('Primary')
    expect(popup.textContent).not.toContain('5 小时')
  })

  it('bounds the combined popup to a narrow or zoomed viewport', () => {
    const placement = calculateContextCapacityPopoverPlacement({ anchorRect: { top: 460, bottom: 492, right: 310 },
      popoverHeight: 510, viewportHeight: 500, viewportWidth: 320 })
    expect(placement.width).toBe(296)
    expect(placement.left).toBeGreaterThanOrEqual(12)
    expect(placement.top).toBeGreaterThanOrEqual(12)
    expect(placement.top + placement.maxHeight).toBeLessThanOrEqual(488)
  })

  it('renders context capacity on the ade route and matches external Agent snapshots flexibly', async () => {
    state.chat.composerHarnessId = 'antigravity'
    state.chat.lastContextSnapshot = {
      ...snapshot,
      model: 'gemini-3.6-flash',
      providerId: 'antigravity-cli',
      estimatedInputTokens: 12_000
    }
    await act(async () => root.render(createElement(FloatingComposerContextCapacity, {
      compact: false,
      route: 'ade',
      activeThreadId: 'thread',
      selectedModel: 'gemini-3.6-flash-high',
      selectedProviderId: 'ade-cred:alias:team'
    })))
    expect(host.querySelector('[data-composer-capacity-trigger="context"]')).not.toBeNull()

    expect(requestContextSnapshotMatchesSelection(
      { ...snapshot, model: 'gemini-3.6-flash', providerId: 'default' },
      { threadId: 'thread', model: 'models/gemini-3.6-flash-high', providerId: '', harnessId: 'antigravity' }
    )).toBe(true)
    expect(requestContextSnapshotMatchesSelection(
      { ...snapshot, model: 'cursor-model', providerId: 'cursor-subscription' },
      { threadId: 'thread', model: 'cursor-model', providerId: '', harnessId: 'cursor' }
    )).toBe(true)
    expect(requestContextSnapshotMatchesSelection(
      { ...snapshot, model: 'deepseek-chat', providerId: undefined },
      { threadId: 'thread', model: 'kun/deepseek/deepseek-chat', providerId: 'deepseek', harnessId: 'opencode' }
    )).toBe(true)
    expect(requestContextSnapshotMatchesSelection(
      { ...snapshot, model: 'claude-sonnet-4-6', providerId: 'default' },
      { threadId: 'thread', model: 'kun/anthropic/claude-sonnet-4-6', providerId: 'anthropic', harnessId: 'claude-code', gatewayBinding: true }
    )).toBe(true)
    expect(requestContextSnapshotMatchesSelection(
      { ...snapshot, model: 'claude-sonnet-4-6', providerId: 'claude-work' },
      { threadId: 'thread', model: 'claude-sonnet-4-6', providerId: 'claude-personal', harnessId: 'claude-code' }
    )).toBe(false)
    expect(requestContextSnapshotMatchesSelection(
      { ...snapshot, model: 'gemini-4-hydrogen', providerId: 'default' },
      { threadId: 'thread', model: 'gemini-4-hydrogen-xhigh', providerId: '', harnessId: 'antigravity' }
    )).toBe(true)
    expect(requestContextSnapshotMatchesSelection(
      { ...snapshot, model: 'gemini-3.6-flash', providerId: 'default' },
      { threadId: 'thread', model: 'claude-sonnet-4-6', providerId: '', harnessId: 'antigravity' }
    )).toBe(false)
  })

  it('deduplicates providerName prefix from Antigravity subscription summary', async () => {
    state.chat.lastContextSnapshot = snapshot
    state.quota.result = {
      refreshedAt: '2026-10-11T08:00:00Z',
      entry: {
        providerId: 'native:antigravity',
        providerName: 'Antigravity',
        status: 'available',
        summary: 'Antigravity · user@example.com',
        metrics: [
          { id: 'pool_gemini_5h', label: 'Gemini Models · 5h limit', unit: 'percent', usedPercent: 0, windowSeconds: 18_000 }
        ]
      }
    }
    await render()
    await open()
    const popup = document.querySelector('[data-context-capacity-popover]')!
    expect(popup.querySelector('.ds-composer-subscription-account')?.textContent).toBe('Antigravity')
    expect(popup.querySelector('.ds-composer-subscription-plan')?.textContent).toBe('user@example.com')
  })

  it('renders localized Cursor subscription allowances with matching USD counts below context capacity', async () => {
    await act(async () => i18n.changeLanguage('zh'))
    state.chat.composerHarnessId = 'cursor'
    state.chat.lastContextSnapshot = { ...snapshot, model: 'grok-4.7', providerId: 'cursor-subscription' }
    state.quota.result = {
      refreshedAt: '2026-10-11T08:00:00Z',
      entry: {
        providerId: 'cursor-subscription',
        providerName: 'Cursor 订阅',
        presetId: 'cursor-subscription',
        status: 'available',
        summary: 'pro_plus',
        metrics: [
          {
            id: 'included-plan',
            label: 'Included plan usage',
            unit: 'USD',
            used: 7.5,
            limit: 20,
            remaining: 12.5,
            usedPercent: 37.5,
            resetsAt: '2026-11-01T00:00:00Z'
          },
          {
            id: 'auto-composer',
            label: 'Auto + Composer usage',
            unit: 'percent',
            usedPercent: 12
          },
          {
            id: 'api-models',
            label: 'Named model usage',
            unit: 'percent',
            usedPercent: 30
          },
          {
            id: 'on-demand',
            label: 'On-demand usage',
            unit: 'USD',
            used: 15,
            limit: 20,
            remaining: 5,
            usedPercent: 5
          }
        ]
      }
    }
    await act(async () => root.render(createElement(FloatingComposerContextCapacity, {
      compact: false,
      route: 'chat',
      activeThreadId: 'thread',
      selectedModel: 'grok-4.7',
      selectedProviderId: 'cursor-subscription',
      subscriptionSelection: { harnessId: 'cursor', credentialMode: 'provider', providerId: 'cursor-subscription' }
    })))
    await open()
    const popup = document.querySelector('[data-context-capacity-popover]')!
    expect(popup.querySelector('.ds-context-capacity')?.nextElementSibling?.hasAttribute('data-composer-subscription-quota')).toBe(true)
    expect(popup.querySelector('.ds-composer-subscription-account')?.textContent).toBe('Cursor 订阅')
    expect(popup.querySelector('.ds-composer-subscription-plan')?.textContent).toBe('Pro+')
    expect(popup.textContent).toContain('套餐额度')
    expect(popup.textContent).toContain('剩余 63%')
    expect(popup.textContent).toContain('Auto + Composer')
    expect(popup.textContent).toContain('指定模型')
    expect(popup.textContent).toContain('按需额度')
    const includedCount = popup.querySelector('[data-quota-window="included-plan"] .ds-composer-subscription-count')
    expect(includedCount?.textContent).toContain('12.5')
    expect(includedCount?.textContent).toContain('20')
    expect(popup.querySelector('[data-quota-window="on-demand"] .ds-composer-subscription-count')).toBeNull()
  })
})
