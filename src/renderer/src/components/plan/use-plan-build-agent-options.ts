import { useEffect, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import type { ModelProviderModelGroup } from '@shared/kun-gui-api'
import { useNativeModelDetails } from '../../hooks/use-native-model-details'
import { useClaudeAccounts } from '../../hooks/use-claude-accounts'
import { normalizePlanBuildReasoningEffort, type PlanBuildRoute } from '../../plan/plan-build-agent-store'
import { planBuildEffortChoices } from '../../plan/plan-build-effort'
import { useChatStore } from '../../store/chat-store'
import {
  harnessRowRunsTurns,
  harnessRowUnavailableCode,
  loadHarnessModels,
  loadHarnessProviderGroups,
  loadHarnesses,
  useHarnessStore
} from '../../store/harness-store'
import { adeHarnessModelGroups, credentialGroupFromKey, offersSystemLoginModels } from '../../lib/ade-composer-harness'
import { namedClaudeAccountId } from '../../../../../kun/src/contracts/harness-accounts'
import { isKunModelProviderGroup } from '../../lib/kun-model-provider-groups'
import { selectWorkbenchModel, workbenchDisplayModel, workbenchModelGroup } from '../rooms/workbench-agent-selection'
import { routeFromWorkbenchModel, workbenchModelFromRoute } from '../chat/agent-dispatch-card-model'
import { isManagedAntigravityBudget, modelIdsMatch, UNGROUPED_MODEL_PROVIDER_ID } from '../chat/floating-composer-model-picker-logic'

/** Discovery uses the shared catalogs; browsing a catalog must not replace the plan's route. */
export function usePlanBuildAgentOptions(
  route: PlanBuildRoute,
  browsedAgentId: string | null,
  open: boolean,
  onChange: (route: PlanBuildRoute) => void
) {
  const { t } = useTranslation('common')
  const baseGroups = useChatStore((state) => state.composerModelGroups)
  const allRows = useHarnessStore((state) => state.rows)
  const rows = useMemo(() => allRows.filter(harnessRowRunsTurns), [allRows])
  const row = allRows.find((entry) => entry.definition.id === route.agentId)
  const id = browsedAgentId ?? route.agentId
  const browsing = id !== route.agentId
  const external = id !== 'kun'
  const catalogRow = external ? rows.find((entry) => entry.definition.id === id) : undefined
  const native = useHarnessStore((state) => external ? state.models[id] : undefined)
  const providers = useHarnessStore((state) => external ? state.providerGroups[id] : undefined)
  const claudeAccounts = useClaudeAccounts(open && id === 'claude-code')
  const systemLogin = Boolean(catalogRow && offersSystemLoginModels(catalogRow))
  const providerMode = catalogRow?.definition.credentialModes.some((mode) => mode !== 'native-login')
  const unavailable = catalogRow ? harnessRowUnavailableCode(catalogRow) : null
  const current = workbenchModelFromRoute(route)
  const displayModel = workbenchDisplayModel(current)
  const groups: ModelProviderModelGroup[] = external
    ? adeHarnessModelGroups({
        row: catalogRow,
        models: native?.models ?? catalogRow?.definition.staticModels ?? [],
        modelInfo: native?.modelInfo,
        claudeAccounts,
        providerGroups: providers?.groups ?? [],
        labels: {
          nativeLogin: t('adeCredential.nativeLogin'),
          provider: t('adeCredential.provider'),
          kunGateway: t('adeCredential.kunGateway'),
          agentAccount: (agent) => t('adeCredential.agentAccount', { agent }),
          providerName: (providerId) => baseGroups.find((group) => group.providerId === providerId)
        },
        hasConfiguredProvider: true
      })
    : baseGroups.filter(isKunModelProviderGroup)

  useEffect(() => {
    if (open) void loadHarnesses(true, { waitMs: 3_000 })
  }, [open])

  useEffect(() => {
    if (!open || unavailable) return
    if (systemLogin) void loadHarnessModels(id)
    if (providerMode) void loadHarnessProviderGroups(id)
  }, [id, open, providerMode, systemLogin, unavailable])

  const groupId = workbenchModelGroup(current)
  const groupContainsModel = (group: ModelProviderModelGroup): boolean => group.modelIds.some((model) => modelIdsMatch(model, displayModel))
  const selectedGroup = browsing ? undefined : (groupId && groups.some((group) => group.providerId === groupId))
    ? groups.find((group) => group.providerId === groupId)
    : groups.find(groupContainsModel)
  const defaultGroup = native && !native.loading && !native.error && !native.models.length
    ? groups.find((group) => {
        const credential = credentialGroupFromKey(group.providerId)
        return credential?.mode === 'native-login' && !credential.providerId
      })
    : undefined
  const systemModel = current.credentialMode === 'native-login' && !namedClaudeAccountId(id, current.credentialMode, current.providerId)
  useNativeModelDetails(id, displayModel, native, open && !browsing && systemModel && selectedGroup?.nativeHarnessId === id)
  const effortChoices = browsing ? [] : planBuildEffortChoices(selectedGroup, displayModel, external,
    external && systemModel ? native?.modelInfo?.find((entry) => entry.id === displayModel) : undefined)
  const savedEffort = normalizePlanBuildReasoningEffort(route.reasoningEffort)
  const effort: NonNullable<PlanBuildRoute['reasoningEffort']> = savedEffort && effortChoices.includes(savedEffort) ? savedEffort : 'auto'

  const selectModel = (model: string, providerId?: string): void => {
    if (!open || (external && (!catalogRow || unavailable))) return
    const groupId = providerId ?? UNGROUPED_MODEL_PROVIDER_ID
    const group = groups.find((entry) => entry.providerId === groupId)
    if (!group?.modelIds.includes(model) && !(defaultGroup?.providerId === groupId && model === 'default')) return
    const nextRoute = groupId === UNGROUPED_MODEL_PROVIDER_ID
      ? { agentId: id, model }
      : routeFromWorkbenchModel(selectWorkbenchModel(workbenchModelFromRoute({ agentId: id }), model, groupId))
    const keepEffort = !browsing && savedEffort && !isManagedAntigravityBudget(group, model)
    onChange({ ...nextRoute, ...(keepEffort ? { reasoningEffort: savedEffort } : {}) })
  }

  const selectEffort = (next: string): void => {
    const reasoningEffort = normalizePlanBuildReasoningEffort(next)
    if (!open || browsing || !reasoningEffort || !effortChoices.includes(reasoningEffort)) return
    onChange({ ...route, reasoningEffort })
  }

  return {
    rows, row, groups, displayModel, browsing, selectedGroupId: selectedGroup?.providerId ?? null,
    effortChoices, effort, selectEffort, selectModel, defaultGroupId: defaultGroup?.providerId,
    modelsLoading: Boolean((systemLogin && (!native || native.loading)) || (providerMode && (!providers || providers.loading)))
  }
}
