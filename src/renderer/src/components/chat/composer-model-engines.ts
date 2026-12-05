import type { AdeHarnessRow } from '@shared/ade-harnesses'
import { readyHarnessProfiles } from '@shared/harness-enablement'
import { harnessRowAvailable, harnessRowRunsTurns } from '../../store/harness-store'
import { modelIdsMatch } from './floating-composer-model-picker-logic'
import type { HarnessAccount } from '../../../../../kun/src/contracts/harness-accounts'
import type { AdeHarnessProviderModelGroup } from '@shared/ade-harnesses'

export type ModelEngineAccount = { providerId: string; credentialMode: 'provider' | 'native-login' }
export type ModelEngineOption = { harnessId: string; label: string; model: string; account?: ModelEngineAccount }

/**
 * Other Agents that can run the same model with their own sign-in. Only a
 * catalog already known for that Agent counts, and the id must match exactly:
 * a guessed alias would silently switch the user to a different model.
 */
export function modelEngineOptions(input: {
  modelId: string
  currentHarnessId: string
  rows: readonly AdeHarnessRow[]
  catalogs: Record<string, { models: readonly string[] } | undefined>
  claudeAccounts?: readonly HarnessAccount[]
  cursorGroups?: readonly AdeHarnessProviderModelGroup[]
  /** False for an Agent that cannot host the thread's workspace scope. */
  canHost: (harnessId: string) => boolean
}): ModelEngineOption[] {
  return input.rows.flatMap((row): ModelEngineOption[] => {
    const harnessId = row.definition.id
    if (harnessId === 'kun' || harnessId === input.currentHarnessId) return []
    if (!harnessRowRunsTurns(row) || !harnessRowAvailable(row) || !input.canHost(harnessId)) return []
    return readyHarnessProfiles(row).flatMap((profile): ModelEngineOption[] => {
      const { credentialMode, providerId } = profile
      if (credentialMode === 'kun-gateway') return []
      if (credentialMode === 'provider' && harnessId !== 'cursor') return []
      if (providerId && providerId !== 'default' || harnessId === 'cursor') {
        if (!providerId) return []
        const account = harnessId === 'cursor' ? input.cursorGroups?.find((group) => group.providerId === providerId) :
          harnessId === 'claude-code' ? input.claudeAccounts?.find((entry) => entry.id === providerId &&
            entry.enabled !== false && (entry.credentialStatus === 'ready' || entry.credentialStatus === 'not-required')) : undefined
        const model = account?.models.find((id) => modelIdsMatch(id, input.modelId))
        if (!account || !model) return []
        return [{ harnessId, model, label: `${row.definition.displayName} · ${'name' in account ? account.name : account.label}`,
          account: { credentialMode, providerId } }]
      }
      const model = input.catalogs[harnessId]?.models.find((candidate) => modelIdsMatch(candidate, input.modelId))
      return model ? [{ harnessId, label: row.definition.displayName, model }] : []
    })
  })
}
