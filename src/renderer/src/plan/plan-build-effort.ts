import type { ModelProviderModelGroup } from '@shared/kun-gui-api'
import { isKunModelProviderGroup } from '../lib/kun-model-provider-groups'
import {
  LEGACY_REASONING_EFFORTS,
  REASONING_OPTIONS,
  agentModelReasoningChoices,
  isManagedAntigravityBudget,
  modelProfileForModel,
  reasoningOptionsForModel,
  reportedReasoningChoices
} from '../components/chat/floating-composer-model-picker-logic'

/**
 * Reasoning levels a plan build can request for one model, `auto` first.
 * An external Agent that did not describe the model gets every level (Kun
 * forwards the pick through the Agent's own option); one that described it
 * without levels gets none. An empty list hides the control.
 */
export function planBuildEffortChoices(
  group: Partial<Pick<ModelProviderModelGroup, 'modelProfiles' | 'nativeHarnessId' | 'kind' | 'providerId' | 'presetSource'>> | undefined,
  model: string,
  external: boolean,
  /** The Agent's own catalog entry, the same source the composer reads. */
  nativeInfo?: { reasoningEfforts?: readonly string[] }
): string[] {
  if (!model.trim() || isManagedAntigravityBudget(group, model)) return []
  if (group?.nativeHarnessId === 'antigravity') return reportedReasoningChoices(nativeInfo?.reasoningEfforts)
  const profile = modelProfileForModel(group, model)
  const levels: string[] = nativeInfo ? agentModelReasoningChoices(nativeInfo, group?.nativeHarnessId)
    : external ? profile ? (profile.reasoning?.supportedEfforts ?? []) : LEGACY_REASONING_EFFORTS
      : reasoningOptionsForModel(profile, group).map((option) => option.id)
  const ordered = REASONING_OPTIONS.map((option) => option.id as string)
    .filter((id) => id !== 'auto' && levels.includes(id) &&
      (id !== 'persistent' || !external || group?.nativeHarnessId === 'codex'))
  if (!external && !group?.nativeHarnessId && (!group || isKunModelProviderGroup(group))) ordered.push('kun-ultra')
  return ordered.length ? ['auto', ...ordered] : []
}

export function planBuildEffortLabelKey(effort: string): string {
  if (effort === 'kun-ultra') return 'composerReasoningUltra'
  if (effort === 'max') return 'composerReasoningNativeMax'
  return REASONING_OPTIONS.find((option) => option.id === effort)?.labelKey ?? 'composerReasoningAuto'
}
