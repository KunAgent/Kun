import { useEffect, useLayoutEffect, useState, type RefObject } from 'react'
import { subscriptionQuotaSelectionKey } from '../../hooks/composer-subscription-quota-cache'
import { agentIconAssetUrl } from '../agent-icon'
import { resolveProviderIconKey } from '../provider-icon'
import { sourceQuotaTarget } from './composer-source-quota-target'
import type { ComposerSource, SourceQuotaTarget } from './composer-source-types'

type Target = Extract<SourceQuotaTarget, { kind: 'provider' | 'subscription' }>
export type QuotaCandidate = {
  id: string
  readKey: string
  source: ComposerSource
  model: string
  target: Target
}

/** Different Agents can expose the same allowance. Keep one exact account,
 * preferring the active route, without grouping by brand or display name. */
export function quotaCandidates(sources: readonly ComposerSource[], currentId: string, model: string): QuotaCandidate[] {
  const rows = new Map<string, QuotaCandidate>()
  for (const source of sources) {
    const selected = source.models.includes(model) ? model : source.models[0]
    if (source.disabledReason || !selected) continue
    const target = sourceQuotaTarget(source, selected)
    if (target.kind !== 'provider' && target.kind !== 'subscription') continue
    if (target.kind === 'provider' ? resolveProviderIconKey({ providerId: target.providerId, presetId: source.presetId }) === 'kun'
      : !agentIconAssetUrl(target.request.harnessId)) continue
    // Scope live cache reads to the workspace. Only the account identity is
    // saved as a preference, never the workspace, display name or quota.
    const id = target.kind === 'provider' ? JSON.stringify(['provider', target.providerId, target.accountId])
      : JSON.stringify(['subscription', target.request.harnessId, target.request.credentialMode,
          target.request.providerId, target.request.accountId])
    const readKey = target.kind === 'provider' ? id : subscriptionQuotaSelectionKey(target.request)
    if (!rows.has(id) || source.id === currentId) rows.set(id, { id, readKey, source, model: selected, target })
  }
  return [...rows.values()]
}

const KEY = 'kun.composer.quotaSources'
// null follows newly available sources. An empty list deliberately hides all.
type Selection = string[] | null
function load(): Selection {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(KEY) ?? 'null')
    return Array.isArray(value) && value.every((item) => typeof item === 'string') ? value : null
  } catch { return null }
}

export function useQuotaSelection() {
  const [selection, setSelection] = useState(load)
  useEffect(() => {
    const sync = (event: StorageEvent) => { if (!event.key || event.key === KEY) setSelection(load()) }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [])
  function save(next: Selection) {
    setSelection(next)
    try { window.localStorage.setItem(KEY, JSON.stringify(next)) } catch { /* Session only. */ }
  }
  return { selection, save }
}

/** The slot flexes into the space left by usage, hints and the compact shortcut.
 * Measuring the slot (not the shrinking buttons) avoids resize feedback. */
export function useQuotaCapacity(anchor: RefObject<HTMLElement | null>, count: number): number {
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const slot = anchor.current?.closest<HTMLElement>('[data-composer-source-control]')
    if (!slot) return
    const measure = () => setWidth(slot.clientWidth)
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(slot)
    return () => observer.disconnect()
  }, [anchor])
  if (!width) return 6
  // Below one complete badge, leave the +N list and settings reachable.
  if (width < (count === 1 ? 100 : 136)) return 0
  const free = width - 108 // mode and two actions
  const chip = width <= 320 ? 66 : 70
  if (count <= 6 && count * chip <= free) return count
  return Math.max(1, Math.min(6, Math.floor((free - 36) / chip))) // reserve +N
}
