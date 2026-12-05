import { useCallback, useEffect, useRef, useState } from 'react'
import { hasKunAccountSession, type KunAccountState } from '@shared/kun-account'
import { KUN_HUB_SOURCE_ID, type MarketCatalogResult } from '@shared/market/market-types'

type HubState = { owner: string | null; epoch: number; known: boolean }
const initialHubState: HubState = { owner: null, epoch: 0, known: false }
type SyncedCatalog = Extract<MarketCatalogResult, { ok: true }>

/** Private Hub records only live in memory and are scoped to the signed-in account. */
export function useKunHubCatalog(available: boolean) {
  const api = typeof window === 'undefined' ? undefined : window.kunGui
  const state = useRef(initialHubState)
  const [account, setAccount] = useState(initialHubState)
  const [result, setResult] = useState<SyncedCatalog | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [syncing, setSyncing] = useState(false)
  const requestNumber = useRef(0)

  useEffect(() => {
    if (!available || !api?.kunAccount) return
    let active = true
    let observed = false
    const apply = (next: KunAccountState): void => {
      if (!active) return
      const owner = hasKunAccountSession(next) ? next.user?.id ?? null : null
      if (owner === state.current.owner && state.current.known) return
      const snapshot = { owner, epoch: state.current.epoch + 1, known: next.status !== 'loading' }
      state.current = snapshot
      requestNumber.current++
      setAccount(snapshot)
      setResult(null)
      setError(null)
      setSyncing(false)
    }
    const stop = api.kunAccount.onState((next) => { observed = true; apply(next) })
    void api.kunAccount.getState().then((next) => { if (!observed) apply(next) })
      .catch(() => { if (!observed) apply({ status: 'error', user: null, error: 'service' }) })
    return () => { active = false; requestNumber.current++; stop() }
  }, [api, available])

  const refresh = useCallback(async (): Promise<void> => {
    if (!available || !api || !state.current.owner) return
    const number = ++requestNumber.current
    setSyncing(true)
    try {
      const response = await api.marketGetCatalog({ sourceId: KUN_HUB_SOURCE_ID, mode: 'refresh' })
      if (number !== requestNumber.current) return
      setResult(response.ok ? response : null)
      setError(response.ok ? null : response.message)
    } catch (error) {
      if (number !== requestNumber.current) return
      setResult(null)
      setError(error instanceof Error ? error.message : String(error))
    } finally {
      if (number === requestNumber.current) setSyncing(false)
    }
  }, [api, available])

  useEffect(() => {
    if (!account.owner) return
    void refresh()
    const onFocus = () => void refresh()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [account, refresh])

  const currentEpoch = useCallback((epoch: number): boolean => Boolean(state.current.owner && state.current.epoch === epoch), [])
  const signIn = useCallback(() => { void api?.kunAccount?.login().catch(() => undefined) }, [api])
  return { account, result: account.owner ? result : null, error, syncing, refresh, currentEpoch, signIn }
}
