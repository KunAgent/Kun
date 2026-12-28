import { capabilityFieldKnown } from '../../../../kun/src/contracts/model-metadata-evidence'
import { isComposerChatModelId } from '@shared/app-settings-provider-core'
import { NESTED_ROUTE_PROVIDER_ID } from '@shared/app-settings-types-provider'
import { KUNDIVE_LIVE_MODELS, type KundiveModel } from '@shared/kundive'
import type { SharedModelConnection } from '../components/settings-section-providers-shared-api'
import { sharedModelConnectionHasUsableCredential } from '../lib/provider-credential-readiness'

function validId(id: unknown, max: number): id is string {
  return typeof id === 'string' && id.length > 0 && id.length <= max && id === id.trim() && !/[\p{Cc}\p{Cf}]/u.test(id)
}

/** Mirror the direct, account-bound dispatch rules in kundive-step, not the chat route picker. */
export function kundiveModels(connections: SharedModelConnection[]): KundiveModel[] {
  const counts = new Map<string, number>()
  for (const connection of connections) {
    const key = connection.id.trim().toLowerCase()
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  const models: KundiveModel[] = []
  for (const connection of connections) {
    const { id, accountId, kind } = connection
    const key = id.toLowerCase()
    if (!validId(id, 128) || !validId(accountId, 128) || counts.get(key) !== 1 ||
      key === 'route-gateway:local' || key === NESTED_ROUTE_PROVIDER_ID ||
      (kind !== 'http' && kind !== 'gemini-code-assist') || connection.enabled === false ||
      connection.configured !== true || !sharedModelConnectionHasUsableCredential(connection)) continue
    for (const model of new Set([connection.selectedModel, ...connection.models])) {
      if (!validId(model, 512) || model === '*' || !isComposerChatModelId(model, [...KUNDIVE_LIVE_MODELS]) ||
        /(^|[/_.:-])transcrib(e|ing)([/_.:-]|$)/i.test(model)) continue
      const cap = connection.modelCapabilities?.[model]
      if (cap && cap.id !== model) continue
      const inputKnown = cap && capabilityFieldKnown(cap, 'inputModalities')
      if (cap && ((inputKnown && !cap.inputModalities.includes('text')) ||
        (capabilityFieldKnown(cap, 'outputModalities') && !cap.outputModalities.includes('text')))) continue
      models.push({
        providerId: id, accountId, model, name: connection.name || id,
        vision: Boolean(cap && inputKnown && !cap.evidence?.inputModalities?.stale && cap.inputModalities.includes('image'))
      })
    }
  }
  return models
}
