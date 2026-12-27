import { HarnessGatewayBindingSchema, type HarnessGatewayBinding } from '../../../../kun/src/contracts/harness-gateway-binding.js'
import type { AdeHarnessAliasModelGroup } from '@shared/ade-harnesses'
import type {
  AdeHarnessCommand,
  AdeHarnessCredentialMode,
  AdeHarnessProviderModelGroup,
  AdeHarnessRow
} from '@shared/ade-harnesses'
import { harnessProfileReady, readyHarnessProfiles } from '@shared/harness-enablement'
import type { ModelProviderModelGroup } from '@shared/kun-gui-api'
import { MODEL_REASONING_EFFORTS, MODEL_SERVICE_TIERS, type ModelReasoningEffort, type ModelProviderModelProfileV1, type ModelServiceTier } from '@shared/app-settings'
import type { HarnessModelInfo } from '../../../../kun/src/contracts/harness-models'
import { namedClaudeAccountId, type HarnessAccount } from '../../../../kun/src/contracts/harness-accounts'
import { agentHarnessIdForProviderKind } from './kun-model-provider-groups'
import type { KunHarnessEnabledProfileV1 } from '@shared/app-settings'
import type { useHarnessStore } from '../store/harness-store'

export function harnessProfileModelCount(profile: KunHarnessEnabledProfileV1,
  catalogs: Pick<ReturnType<typeof useHarnessStore.getState>, 'models' | 'providerGroups' | 'claudeAccounts'>): number | undefined {
  const { harnessId, credentialMode, providerId, gatewayBinding } = profile
  const named = namedClaudeAccountId(harnessId, credentialMode, providerId)
  if (named) return catalogs.claudeAccounts?.find((account) => account.id === named)?.models.length
  if (credentialMode === 'native-login') return catalogs.models[harnessId]?.models.length
  const groups = catalogs.providerGroups[harnessId]
  if (gatewayBinding) return groups?.aliasGroups?.some((alias) => alias.routeId === gatewayBinding.main.routeId) ? 1 : undefined
  return groups?.groups.find((group) => group.providerId === providerId)?.models.length
}

function harnessProfileServiceTiers(model: HarnessModelInfo): ModelServiceTier[] | undefined {
  if (!Array.isArray(model.serviceTiers)) return undefined
  const ids = [...new Set(model.serviceTiers.flatMap((tier) => {
    const raw = tier.id.trim()
    const id = raw === 'fast' ? 'priority' : raw
    return (MODEL_SERVICE_TIERS as readonly string[]).includes(id) ? [id as ModelServiceTier] : []
  }))]
  return ids
}

export function harnessModelProfiles(models: readonly HarnessModelInfo[] = [], nativeReasoning = false): Record<string, ModelProviderModelProfileV1> {
  return Object.fromEntries(models.flatMap((model) => {
    if (!model.inputModalities) return []
    const inputModalities = model.inputModalities.filter((value): value is 'text' | 'image' => value === 'text' || value === 'image')
    const serviceTiers = harnessProfileServiceTiers(model)
    return [[model.id, { inputModalities, outputModalities: ['text'], supportsToolCalling: true,
      messageParts: inputModalities.includes('image') ? ['text', 'image_url', 'input_image'] : ['text'],
      ...(serviceTiers ? { serviceTiers } : {}),
      ...(nativeReasoning ? { reasoning: {
        supportedEfforts: (model.reasoningEfforts ?? []).filter((effort): effort is ModelReasoningEffort => MODEL_REASONING_EFFORTS.includes(effort as ModelReasoningEffort)),
        defaultEffort: MODEL_REASONING_EFFORTS.includes(model.defaultReasoningEffort as ModelReasoningEffort) ? model.defaultReasoningEffort as ModelReasoningEffort : 'auto' as const,
        requestProtocol: 'none' as const } } : {}) } satisfies ModelProviderModelProfileV1]]
  }))
}

/**
 * ADE composer harness/model resolution.
 *
 * Harness model catalogs are flat id lists; the composer regroups them by
 * `credentialModes` so a harness that supports both its native subscription
 * and Kun's provider/gateway shows one section per credential path. Group
 * providerIds are sentinel keys — `credentialModeFromGroupKey` maps them back
 * to the wire `credentialMode` the turn request carries.
 */

export const ADE_CREDENTIAL_GROUP_PREFIX = 'ade-cred:'
export function aliasCredentialGroupKey(binding: HarnessGatewayBinding): string { return `ade-alias:${encodeURIComponent(JSON.stringify(binding))}` }

export function credentialGroupKey(mode: AdeHarnessCredentialMode): string {
  return `${ADE_CREDENTIAL_GROUP_PREFIX}${mode}`
}

export function harnessModelGroupKey(mode: string, providerId?: string): string | undefined {
  if (mode !== 'provider' && mode !== 'native-login' && mode !== 'kun-gateway') return undefined
  const source = mode === 'native-login' && providerId === 'default' ? undefined : providerId
  return source ? `${credentialGroupKey(mode)}:${source}` : credentialGroupKey(mode)
}

/**
 * Sentinel group keys are `ade-cred:<mode>` for native sign-in and
 * `ade-cred:<mode>:<providerId>` for the per-provider groups provider-backed
 * modes list. Returns the credential mode plus the addressed provider.
 */
export function credentialGroupFromKey(
  groupKey: string | undefined
): { mode: AdeHarnessCredentialMode; providerId?: string; gatewayBinding?: HarnessGatewayBinding } | null {
  const raw = groupKey?.trim() ?? ''
  if (raw.startsWith('ade-alias:')) {
    try { const binding = HarnessGatewayBindingSchema.parse(JSON.parse(decodeURIComponent(raw.slice(10)))); return { mode: 'kun-gateway', gatewayBinding: binding } } catch { return null }
  }
  if (!raw.startsWith(ADE_CREDENTIAL_GROUP_PREFIX)) return null
  const rest = raw.slice(ADE_CREDENTIAL_GROUP_PREFIX.length)
  const sep = rest.indexOf(':')
  const mode = (sep === -1 ? rest : rest.slice(0, sep)) as AdeHarnessCredentialMode
  if (mode !== 'native-login' && mode !== 'provider' && mode !== 'kun-gateway') return null
  const providerId = sep === -1 ? undefined : rest.slice(sep + 1)
  return providerId === '' ? null : { mode, providerId }
}

/** Resolve the harness a turn on this thread would use (store → thread → kun). */
export function effectiveHarnessId(
  composerHarnessId: string,
  threadHarnessId: string | undefined,
  providerKind?: ModelProviderModelGroup['kind']
): string {
  return composerHarnessId.trim() || threadHarnessId?.trim() || agentHarnessIdForProviderKind(providerKind) || 'kun'
}

/** A named Claude account never needs the system CLI catalog to populate its picker. */
export function offersSystemLoginModels(row: AdeHarnessRow): boolean {
  return row.definition.credentialModes.includes('native-login') && (row.definition.id !== 'claude-code' ||
    readyHarnessProfiles(row).some((profile) => profile.credentialMode === 'native-login' && (!profile.providerId || profile.providerId === 'default')))
}

export type AdeCredentialGroupLabels = {
  nativeLogin: string
  provider: string
  kunGateway: string
  /** Name of the Agent's own sign-in, e.g. "Claude Code account". */
  agentAccount?: (agentName: string) => string
  /** A Kun provider profile that supplies a native login (its name and preset). */
  providerName?: (providerId: string) => { label: string; presetSource?: string } | undefined
}

/**
 * Synthesize pick-list groups: `native-login` lists the harness's own models;
 * `provider`/`kun-gateway` list one group per exposable configured provider
 * so a picked entry pins both the credential mode and the provider —
 * the raw model id plus `providerId` resolves to the `kun/<provider>/<model>`
 * route in `parseGatewayModelId` semantics. Provider modes stay hidden when
 * no provider is configured or none are exposable.
 */
export function adeHarnessModelGroups(input: {
  row: AdeHarnessRow | undefined
  models: readonly string[]
  modelInfo?: readonly HarnessModelInfo[]
  claudeAccounts?: readonly HarnessAccount[]
  providerGroups?: readonly AdeHarnessProviderModelGroup[]
  aliasGroups?: readonly AdeHarnessAliasModelGroup[]
  labels: AdeCredentialGroupLabels
  hasConfiguredProvider: boolean
}): ModelProviderModelGroup[] {
  const { row, models, providerGroups = [], labels, hasConfiguredProvider } = input
  if (!row) return []
  const labelFor: Record<AdeHarnessCredentialMode, string> = {
    'native-login': labels.nativeLogin,
    provider: labels.provider,
    'kun-gateway': labels.kunGateway
  }
  const groups: ModelProviderModelGroup[] = []
  for (const mode of row.definition.credentialModes) {
    if (mode === 'native-login') {
      for (const profile of readyHarnessProfiles(row).filter((entry) => entry.credentialMode === mode)) {
        const named = namedClaudeAccountId(row.definition.id, mode, profile.providerId)
        if (named) {
          const account = input.claudeAccounts?.find((entry) => entry.id === named)
          if (account && account.enabled !== false && ['ready', 'not-required'].includes(account.credentialStatus)) {
            groups.push({ providerId: `${credentialGroupKey(mode)}:${account.id}`, label: account.name,
              ...(account.accountId ? { accountId: account.accountId } : {}),
              agentIconId: row.definition.id, nativeHarnessId: row.definition.id, modelIds: [...account.models],
              ...(account.modelInfo ? { modelInfo: Object.fromEntries(account.modelInfo.map((model) => [model.id, model])) } : {}) })
          }
          continue
        }
        groups.push({
        providerId: harnessModelGroupKey(mode, profile.providerId)!,
        ...nativeLoginGroupIdentity(row, profile.providerId === 'default' ? undefined : profile.providerId, labels),
        modelIds: [...models],
        ...(input.modelInfo ? { modelProfiles: harnessModelProfiles(input.modelInfo, row.definition.id === 'devin') } : {}),
        ...(input.modelInfo || row.definition.id === 'antigravity' ? { nativeHarnessId: row.definition.id } : {}),
        ...(input.modelInfo ? { modelInfo: Object.fromEntries(input.modelInfo.map((entry) => [entry.id, entry])) } : {})
        })
      }
      continue
    }
    if (mode === 'kun-gateway') for (const profile of readyHarnessProfiles(row).filter((entry) => entry.credentialMode === mode && entry.gatewayBinding)) {
      const alias = input.aliasGroups?.find((entry) => entry.routeId === profile.gatewayBinding!.main.routeId)
      if (alias) groups.push({ providerId: aliasCredentialGroupKey(profile.gatewayBinding!), label: `${labels.kunGateway} · ${alias.label}`, modelIds: [alias.modelId] })
    }
    const cursor = row.definition.id === 'cursor' && mode === 'provider'
    if (!hasConfiguredProvider && !cursor) continue
    for (const provider of providerGroups) {
      if (provider.models.length === 0 || !harnessProfileReady(row, { harnessId: row.definition.id, credentialMode: mode, providerId: provider.providerId })) continue
      groups.push({
        providerId: `${credentialGroupKey(mode)}:${provider.providerId}`,
        label: cursor ? provider.label : `${labelFor[mode]} · ${provider.label}`,
        ...(cursor ? { agentIconId: row.definition.id } : {}),
        ...(cursor && provider.accountId ? { accountId: provider.accountId } : {}),
        modelIds: [...provider.models],
        ...(provider.modelInfo ? { modelProfiles: harnessModelProfiles(provider.modelInfo) } : {}),
        ...(row.definition.id === 'cursor' && provider.modelInfo ? {
          nativeHarnessId: row.definition.id,
          modelInfo: Object.fromEntries(provider.modelInfo.map((entry) => [entry.id, entry]))
        } : {})
      })
    }
  }
  return groups
}

/**
 * The Agent's own sign-in is named after the Agent and shows its mark; a
 * native login supplied by a Kun provider profile is named after that
 * provider, so two native groups never read alike.
 */
function nativeLoginGroupIdentity(row: AdeHarnessRow, providerId: string | undefined, labels: AdeCredentialGroupLabels):
  Pick<ModelProviderModelGroup, 'label' | 'agentIconId' | 'presetSource'> {
  if (!providerId) {
    return { label: labels.agentAccount?.(row.definition.displayName) ?? labels.nativeLogin, agentIconId: row.definition.id }
  }
  const provider = labels.providerName?.(providerId)
  return provider
    ? { label: provider.label, ...(provider.presetSource ? { presetSource: provider.presetSource } : {}) }
    : { label: `${labels.nativeLogin} · ${providerId}` }
}

/** Credential mode for a route when the user never picked one explicitly. */
export function defaultCredentialModeForRow(row: AdeHarnessRow | undefined): string {
  return row?.definition.credentialModes[0] ?? ''
}

/**
 * Whether switching harness/model on a thread that already has turns needs
 * the handoff confirmation: the runtime opens a fresh native
 * session and carries context via the deterministic handoff brief.
 */
export function harnessSwitchNeedsConfirmation(input: {
  threadHasUserMessages: boolean
  currentHarnessId: string
  nextHarnessId: string
}): boolean {
  const next = input.nextHarnessId.trim() || 'kun'
  const current = input.currentHarnessId.trim() || 'kun'
  return input.threadHasUserMessages && next !== current
}

/** Model ids grouped under the picker's harness section for a native command. */
export function harnessSlashCommandText(command: AdeHarnessCommand): string {
  const name = command.name.trim()
  return name.startsWith('/') ? name : `/${name}`
}

/**
 * Resolve the harness/credential pair for one submission: a frozen queued or
 * explicit override wins, else an eligible Code composer selection applies.
 * An unpinned legacy Code send retains runtime provider-kind inference.
 */
export function resolveSendHarnessSelection(args: {
  queued?: { harnessId?: string; credentialMode?: string; gatewayBinding?: HarnessGatewayBinding } | undefined
  overrides?: { harnessId?: string; credentialMode?: string; gatewayBinding?: HarnessGatewayBinding } | undefined
  adeEligible: boolean
  composerHarnessId: string
  composerCredentialMode: string
  composerGatewayBinding?: HarnessGatewayBinding
}): { harnessId: string; credentialMode: string; gatewayBinding?: HarnessGatewayBinding } {
  if (args.queued) {
    return { harnessId: args.queued.harnessId?.trim() ?? '', credentialMode: args.queued.credentialMode?.trim() ?? '', ...(args.queued.gatewayBinding ? { gatewayBinding: args.queued.gatewayBinding } : {}) }
  }
  const harnessId = args.overrides?.harnessId?.trim() ||
    (args.adeEligible ? args.composerHarnessId?.trim() ?? '' : '')
  const credentialMode = harnessId
    ? args.overrides?.credentialMode?.trim() ||
      args.composerCredentialMode?.trim() || ''
    : ''
  const gatewayBinding = credentialMode === 'kun-gateway' ? args.overrides?.gatewayBinding ??
    ((!args.overrides?.harnessId || args.overrides.harnessId === args.composerHarnessId) && args.adeEligible ? args.composerGatewayBinding : undefined) : undefined
  return { harnessId, credentialMode, ...(gatewayBinding ? { gatewayBinding } : {}) }
}
