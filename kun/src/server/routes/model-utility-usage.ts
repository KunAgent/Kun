import { createHash } from 'node:crypto'
import type { ServerRuntime } from './server-runtime.js'

/** Stable ledger identity per utility. No caller content or session identifier. */
export function beginModelUtilityUsage(runtime: ServerRuntime, input: {
  purpose: string; providerId: string; model: string
}) {
  const usage = runtime.modelGateway?.usage
  if (!usage) return undefined
  const hash = createHash('sha256').update(`kun-model-utility:${input.purpose}`).digest('hex').slice(0, 32)
  const clientId = `gc_${hash.slice(0, 8)}-${hash.slice(8, 12)}-${hash.slice(12, 16)}-${hash.slice(16, 20)}-${hash.slice(20)}`
  return usage.begin({ source: 'utility',
    client: { clientId, name: input.purpose, credentialKind: 'client' }, sessionHeader: null,
    requestedModelId: input.model, resolved: { model: input.model, providerId: input.providerId } })
}
