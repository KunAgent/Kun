// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../../i18n'
import { clearProviderQuotaListCache } from '../../hooks/provider-quota-list-cache'
import { ComposerSourcePicker } from './ComposerSourcePicker'
import type { ComposerSource } from './composer-source-types'

const base: ComposerSource = { id: 'a', groupId: 'a', harnessId: 'kun', agentLabel: 'Kun', label: 'Personal', presetId: 'codex', billing: 'subscription',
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
        button('[data-source-quota-trigger]').dispatchEvent(new MouseEvent('pointerover', { bubbles: true }))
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
    expect(button('[data-source-quota-trigger]').textContent).toBe('14%')
    await click('[data-source-quota-trigger]')
    expect(document.querySelector('[data-source-view=direct] meter')).not.toBeNull()
    list.mockResolvedValueOnce({ entries: [{ providerId: 'a', status: 'error', metrics: [] }] })
    await click('[data-source-refresh]')
    expect(list).toHaveBeenLastCalledWith({ providerId: 'a', forceRefresh: true })
    expect(button('[data-source-refresh]').textContent).toContain('Retry')
    await key('Escape')
    expect(button('[data-source-quota-trigger]')).toBeNull()
    expect(document.activeElement).toBe(button('[data-quota-settings]'))
    expect(pick).not.toHaveBeenCalled()
  })

  it('separates details from a confirmed equivalent account change and restores focus', async () => {
    await click('[data-quota-settings]')
    await click('[data-source-trigger]')
    await key('ArrowDown'); await key('ArrowRight')
    const detail = '[data-source-row=b] [data-source-details]'
    expect(document.activeElement).toBe(button(detail))
    await click(detail)
    await key('Escape')
    expect(document.activeElement).toBe(button(detail))
    expect(pick).not.toHaveBeenCalled()
    await click('[data-source-row=b] [data-source-choose]')
    expect(pick).not.toHaveBeenCalled()
    await click('[data-source-apply]')
    expect(pick).toHaveBeenCalledExactlyOnceWith(work, 'common')
    expect(document.querySelector('[role=dialog]')).toBeNull()
  })

  it.each(['blank', 'edited', 'cancel', 'replaced'])('reviews a same-model SDK login change (%s)', async kind => {
    const named = (id: string): ComposerSource => ({ ...base, id, harnessId: 'claude-code', agentLabel: 'Claude Code',
      label: id, groupId: `ade-cred:native-login:${id}`, quota: { kind: 'unknown' } })
    const a = named('a'), b = named('b')
    const render = (target: ComposerSource) => act(async () => root.render(createElement(ComposerSourcePicker, {
      sources: [a, target], currentId: 'a', model: 'common', disabled: false, compact: false,
      handoffSummary: () => 'Task only', onOpenChange: vi.fn(), onConfirmingChange: confirming, onSelect: pick
    })))
    await render(b)
    await click('[data-quota-settings]'); await click('[data-source-trigger]')
    await click('[data-source-row=b] [data-source-choose]')
    expect(pick).not.toHaveBeenCalled()
    expect(document.querySelector('.ds-src-transfer textarea')).toBeNull()
    expect(button('[data-source-apply]').textContent).toBe('Start new chat')
    if (kind !== 'blank') {
      await click('[data-source-summary-toggle]')
      const field = document.querySelector<HTMLTextAreaElement>('.ds-src-transfer textarea')!
      expect(field.value).toBe('Task only')
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, 'Edited only')
        field.dispatchEvent(new Event('input', { bubbles: true }))
      })
    }
    if (kind === 'cancel') await key('Escape')
    else if (kind === 'replaced') {
      await render({ ...b, groupId: 'ade-cred:native-login:replacement' })
      expect(button('[data-source-apply]').disabled).toBe(true)
      expect(document.querySelector('.ds-src-transfer textarea')).toBeNull()
    } else {
      await click('[data-source-apply]')
      expect(pick).toHaveBeenCalledExactlyOnceWith(b, 'common', expect.objectContaining({
        summary: kind === 'edited' ? 'Edited only' : ''
      }))
      return
    }
    expect(pick).not.toHaveBeenCalled()
  })

  it('hands off to an explicitly selected agent only after previewing the filtered sections', async () => {
    const other = { ...work, harnessId: 'codex', agentLabel: 'Codex', groupId: 'ade-cred:native-login' }
    const recipient = { ...other, id: 'c', groupId: 'ade-cred:native-login:spare' }
    const seed = vi.fn(() => '[Goal] Implement\n[Completed] First pass\n[To do] Ship\n[Changed files] file.ts')
    const render = (target = other) => act(async () => root.render(createElement(ComposerSourcePicker, {
      sources: [base, target, recipient], currentId: 'a', model: 'common', disabled: false, compact: false,
      handoffSummary: seed, onOpenChange: vi.fn(), onConfirmingChange: confirming, onSelect: pick
    })))
    const setField = (id: string, text: string) => act(async () => {
      const field = document.querySelector(`[data-handoff-field=${id}] textarea`)!
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, text)
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await render()
    await click('[data-quota-settings]'); await click('[data-source-relay]')
    expect(document.querySelector('[data-source-row=a]')).toBeNull()
    expect(seed).not.toHaveBeenCalled()
    await click('[data-source-row=b] [data-source-choose]')
    await setField('goal', 'For B only')
    await click('[role=radio][aria-checked=false]')
    expect(button('[data-source-apply]').disabled).toBe(true)
    await click('[data-source-summary-toggle]')
    expect(button('[data-handoff-output]').textContent).not.toContain('For B only')
    await setField('goal', 'Private edit')
    await render({ ...other, groupId: 'ade-cred:native-login:replacement' })
    await render()
    expect(button('[data-source-apply]').disabled).toBe(true)
    expect(document.querySelector('[data-handoff-output]')).toBeNull()
    await key('Escape')
    await click('[data-source-row=c] [data-source-choose]')
    await click('[data-handoff-field=todo] input')
    await click('[data-handoff-field=constraints] input')
    await setField('constraints', 'No push. API_KEY=PRIVATE')
    await click('[data-handoff-field=role] button:last-child')
    const output = button('[data-handoff-output]').textContent!
    expect(output).toContain('Review only')
    expect(output).toContain('No push. API_KEY=<redacted>')
    expect(output).toContain('First pass')
    expect(output).not.toMatch(/PRIVATE|Private edit|Ship|For B only/)
    expect(pick).not.toHaveBeenCalled()
    await click('[data-source-apply]')
    expect(pick).toHaveBeenCalledExactlyOnceWith(recipient, 'common', expect.objectContaining({ summary: output }))
  })

  it('does not enable relay for an unsafe workspace', async () => {
    await act(async () => root.render(createElement(ComposerSourcePicker, {
      sources: [base, work], currentId: 'a', model: 'common', disabled: false, compact: false,
      handoffSummary: null, onOpenChange: vi.fn(), onConfirmingChange: confirming, onSelect: pick
    })))
    await click('[data-quota-settings]')
    expect(button('[data-source-relay]').disabled).toBe(true)
    expect(pick).not.toHaveBeenCalled()
  })

  it('preselects a unique search hit, respects IME and keeps a rejected selection open', async () => {
    await click('[data-quota-settings]')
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
