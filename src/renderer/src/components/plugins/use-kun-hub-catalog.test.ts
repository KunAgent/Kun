// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import type { KunAccountState } from '@shared/kun-account'
import { KUN_HUB_SOURCE_ID, type MarketCatalogResult } from '@shared/market/market-types'
import { useKunHubCatalog } from './use-kun-hub-catalog'

const anonymous: KunAccountState = { status: 'anonymous', user: null, error: null }
const signedIn = (id: string): KunAccountState => ({
  status: 'authenticated', user: { id, email: '', name: id, avatarUrl: null }, error: null
})
const catalog: MarketCatalogResult = {
  ok: true,
  source: { id: KUN_HUB_SOURCE_ID, label: { en: 'Kun Hub' } },
  catalog: {
    sourceId: KUN_HUB_SOURCE_ID, skills: [], mcpServers: [], skillTags: [], mcpCategories: [], fetchedAt: 1
  },
  origin: 'network', stale: false
}

it('fetches on sign-in and focus, clears on logout and ignores a previous account response', async () => {
  let snapshot!: ReturnType<typeof useKunHubCatalog>
  let onState!: (state: KunAccountState) => void
  let finish!: (result: MarketCatalogResult) => void
  const inFlight = new Promise<MarketCatalogResult>((resolve) => { finish = resolve })
  const marketGetCatalog = vi.fn<() => Promise<MarketCatalogResult>>()
    .mockResolvedValueOnce(catalog).mockImplementationOnce(() => inFlight)
    .mockResolvedValueOnce({ ...catalog, catalog: { ...catalog.catalog, fetchedAt: 2 } })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('kunGui', {
    kunAccount: { getState: async () => anonymous, onState: (listener: typeof onState) => { onState = listener; return () => undefined } },
    marketGetCatalog
  })
  function Harness() {
    snapshot = useKunHubCatalog(true)
    return null
  }
  const root = createRoot(document.createElement('div'))
  try {
    await act(async () => { root.render(createElement(Harness)) })
    expect(snapshot.account.owner).toBeNull()
    expect(marketGetCatalog).not.toHaveBeenCalled()
    await act(async () => { onState(signedIn('account-one')) })
    expect(snapshot.result?.catalog.fetchedAt).toBe(1)
    const oldEpoch = snapshot.account.epoch
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(marketGetCatalog).toHaveBeenCalledTimes(2)
    await act(async () => { onState(anonymous) })
    expect(snapshot.result).toBeNull()
    expect(snapshot.currentEpoch(oldEpoch)).toBe(false)
    await act(async () => { onState(signedIn('account-two')) })
    expect(snapshot.result?.catalog.fetchedAt).toBe(2)
    await act(async () => { finish(catalog) })
    expect(snapshot.result?.catalog.fetchedAt).toBe(2)
  } finally {
    await act(async () => { root.unmount() })
    vi.unstubAllGlobals()
  }
})
