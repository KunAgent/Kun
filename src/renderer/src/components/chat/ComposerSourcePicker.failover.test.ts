// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import i18n from '../../i18n'
import { clearProviderQuotaListCache } from '../../hooks/provider-quota-list-cache'
import { ComposerSourcePicker } from './ComposerSourcePicker'
import { sourceQuotaTarget } from './composer-source-quota-target'
import { sourceForGroup } from './use-composer-sources'

const member = { providerId: 'work', presetSource: 'codex', label: 'Work', modelIds: ['shared', 'solo'], failoverQuotaModelIds: ['shared'] }
const providers = [member]
const kun = sourceForGroup(member, 'kun', 'Kun', providers, '', false)

function button(selector: string): HTMLButtonElement {
  const result = document.querySelector<HTMLButtonElement>(selector)
  if (!result) throw new Error(`Missing button: ${selector}`)
  return result
}

const click = (selector: string) => act(async () => button(selector).click())

describe('provider-failover quota presentation', () => {
  it('preserves an explicitly provider-bound gateway even on a routed Kun model', () => {
    const gateway = sourceForGroup({ ...member, providerId: 'ade-cred:kun-gateway:work' },
      'codex', 'Codex', providers, '', false)
    expect(sourceQuotaTarget(kun, 'shared')).toEqual({ kind: 'pool' })
    expect(sourceQuotaTarget(gateway, 'shared')).toEqual({ kind: 'provider', providerId: 'work' })
  })

  it('hides a single account meter for the active routed model and restores it after failover is removed', async () => {
    const listProviderQuotas = vi.fn(async () => ({ entries: [{ providerId: 'work', providerName: 'Work',
      status: 'available', metrics: [{ id: 'window', label: 'Window', unit: 'percent', usedPercent: 20 }] }] }))
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('kunGui', { listProviderQuotas })
    await i18n.changeLanguage('en')
    clearProviderQuotaListCache()
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    const onSelect = vi.fn(() => true)
    const render = (sources = [kun]) => act(async () => root.render(createElement(ComposerSourcePicker, {
      sources, currentId: kun.id, model: 'shared', compact: false, disabled: false, onSelect,
      onOpenChange: vi.fn(), onConfirmingChange: vi.fn()
    })))
    try {
      await render()
      expect(host.querySelector('[data-source-quota-trigger]')).toBeNull()
      await click('[data-quota-settings]')
      await click('[data-source-trigger]')
      expect(button('[data-source-details]').textContent).toContain('Shared routing pool')
      expect(listProviderQuotas).not.toHaveBeenCalled()
      await click('[data-source-details]')
      expect(button('[data-source-view=details]').textContent).toContain('Shared routing pool')
      expect(document.querySelector('[data-source-view=details] meter')).toBeNull()
      const { failoverQuotaModelIds: _, ...unpinned } = kun
      await render([unpinned])
      expect(button('[data-source-quota-trigger]').textContent).toBe('20%')
      await click('[data-source-quota-trigger]')
      expect(document.querySelector('[data-source-view=direct] meter')).not.toBeNull()
      expect(onSelect).not.toHaveBeenCalled()
    } finally {
      await act(async () => root.unmount())
      host.remove()
      vi.unstubAllGlobals()
      clearProviderQuotaListCache()
    }
  })

  it('uses the preview model to switch quota presentation without rebinding the source', async () => {
    const listProviderQuotas = vi.fn(async () => ({ entries: [{ providerId: 'work', providerName: 'Work',
      status: 'available', metrics: [{ id: 'window', label: 'Window', unit: 'percent', usedPercent: 20 }] }] }))
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('kunGui', { listProviderQuotas })
    await i18n.changeLanguage('en')
    clearProviderQuotaListCache()
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    const onSelect = vi.fn(() => true)
    const current = { ...kun, id: 'other', groupId: 'other', models: ['old'], quota: { kind: 'unknown' } as const }
    try {
      await act(async () => root.render(createElement(ComposerSourcePicker, {
        sources: [current, kun], currentId: current.id, model: 'old', compact: false, disabled: false, onSelect,
        onOpenChange: vi.fn(), onConfirmingChange: vi.fn()
      })))
      await click('[data-quota-settings]')
      await click('[data-source-trigger]')
      const [row] = Array.from(document.querySelectorAll<HTMLElement>('[data-source-row]'))
        .filter((item) => item.dataset.sourceRow === kun.id)
      expect(row.querySelector('[data-source-details]')?.textContent).toContain('Shared routing pool')
      await act(async () => row.querySelector<HTMLButtonElement>('[data-source-choose]')!.click())
      const preview = document.querySelector('[data-source-view=preview]')!
      expect(preview.textContent).toContain('Shared routing pool')
      expect(listProviderQuotas).not.toHaveBeenCalled()
      await act(async () => Array.from(preview.querySelectorAll<HTMLButtonElement>('[role=radio]'))
        .find((model) => model.textContent === 'solo')!.click())
      expect(preview.textContent).toContain('80%')
      expect(preview.textContent).not.toContain('Shared routing pool')
      await click('[data-source-apply]')
      expect(onSelect).toHaveBeenCalledExactlyOnceWith(kun, 'solo')
    } finally {
      await act(async () => root.unmount())
      host.remove()
      vi.unstubAllGlobals()
      clearProviderQuotaListCache()
    }
  })
})
