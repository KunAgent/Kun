import type { HarnessGatewayBinding } from '../../contracts/harness-gateway-binding.js'
import type { HarnessCredentialMode, HarnessDefinition } from '../../contracts/harness.js'
import type { HarnessCapabilities } from '../../contracts/harness-capabilities.js'
import type { HarnessCatalog } from '../../harness/harness-catalog.js'
import type { HarnessDetector } from '../../harness/harness-detector.js'
import type { HarnessRuntimeMap } from '../../harness/harness-router.js'
import { ADMISSION_RULES } from '../../harness/harness-admission.js'
import { effectiveCapabilitiesForRoute } from '../../harness/effective-capabilities.js'
import { formatGatewayModelId } from '../../harness/gateway-model-id.js'
import { harnessProfileKey } from '../../harness/harness-readiness-profile.js'
import { legacyProviderKindFor } from '../../harness/harness-provider-kind.js'
import { harnessOwnsAccountKind, usesSystemLogin } from '../../contracts/harness-accounts.js'

export type HarnessListModel = {
  gatewayBinding?: HarnessGatewayBinding
  model: string
  providerId?: string
  credentialMode: HarnessCredentialMode
}

/** A configured provider and the models it advertises (modelConnections). */
export type HarnessProviderModelGroup = {
  providerId: string
  label?: string
  kind?: string
  /** Explicit runtime export verdict; native model discovery ignores it. */
  gatewayExportable?: boolean
  models: string[]
}

export type HarnessListEntry = {
  harnessId: string
  displayName: string
  ready: boolean
  notReadyReason?: string
  models: HarnessListModel[]
  /** Models omitted by the per-group cap, for the manager to know they exist. */
  modelsTruncated?: number
  admission: { managerWorker: boolean; missing?: string[] }
  /**
   * Terminal-only agent: launches inside a Kun terminal tab;
   * dispatch works only through the `kun worker` callback the agent itself
   * chooses to call — never as an automatic worker pick.
   */
  terminalOnly?: boolean
  notes?: string
}

export type HarnessListOutput = {
  agents: HarnessListEntry[]
  profiles: Array<{
    id: string
    name: string
    harnessId?: string
    model?: string
    description?: string
  }>
}

export type HarnessListDeps = {
  gatewayAliasModel?: (binding: HarnessGatewayBinding) => string | undefined
  catalog: HarnessCatalog
  readiness?: Pick<import('../../harness/harness-readiness.js').HarnessReadinessService, 'readyProfiles' | 'warmProfiles'>
  /** `cachedStatus` (optional) lets discovery reuse a fresh identity-checked verdict without spawning. */
  detector: Pick<HarnessDetector, 'status'> & Partial<Pick<HarnessDetector, 'cachedStatus'>>
  /** The composition-time runtime map; absent entries mean definition-only. */
  runtimes?: HarnessRuntimeMap
  /** Last successful model probe per harness (spawn-free); statics otherwise. */
  probedModels?: (definition: HarnessDefinition) => string[] | undefined
  /** Configured providers with their model pools, for gateway/provider modes. */
  providers?: () => Promise<HarnessProviderModelGroup[]>
  /** Kun profiles the manager can name in `agent`. */
  profiles?: () => Array<{
    name: string
    model?: string
    providerId?: string
    description?: string
  }>
}

/** Per-source cap so the tool result stays bounded; overflow is counted. */
const MODELS_PER_GROUP = 8

/**
 * `harness_list`: what the manager can dispatch onto. Models are
 * listed per credential mode — native (probe result preferred over the static
 * table) and provider-backed (`kun-gateway` entries in `kun/<p>/<m>` form,
 * `provider` entries bare). Results are a dynamic tool output — never part of
 * the stable system prefix.
 */
export async function listHarnessesForManager(
  deps: HarnessListDeps,
  currentModel?: string,
  /** UI pickers need every model; the tool result keeps the small default cap. */
  options: {
    modelsPerGroup?: number
    /** Lists (and detects) only these engines; a picker never pays for engines it hides. */
    only?: (harnessId: string) => boolean
  } = {}
): Promise<HarnessListOutput> {
  const perGroup = options.modelsPerGroup ?? MODELS_PER_GROUP
  const rules = ADMISSION_RULES['manager-worker']
  const runtimeMap = deps.runtimes?.get() ?? {}
  const providers = await deps.providers?.().catch(() => undefined) ?? []
  const agents = await Promise.all(deps.catalog.list().filter((def) => !deps.catalog.isDisabled(def.id) &&
    (options.only?.(def.id) ?? true)).map(async (def) => {
    const terminalOnly = def.transport === 'terminal'
    const status = await deps.detector.status(def.id).catch(() => undefined)
    deps.readiness?.warmProfiles(def.id)
    const readyProfiles = await deps.readiness?.readyProfiles(def.id)
    const readyKeys = readyProfiles && new Set(readyProfiles.map(harnessProfileKey))
    const ready = def.transport === 'native-loop'
      ? true
      : status?.installed === 'yes' && (!readyKeys || readyKeys.size > 0) &&
        (status.login !== 'signed-out' || readyProfiles?.some((p) => p.credentialMode === 'native-login' &&
          !usesSystemLogin(def.id, p.credentialMode, p.providerId)) === true)
    const runtime = runtimeMap[def.transport]
    const effective: HarnessCapabilities = effectiveCapabilitiesForRoute(def, runtime, undefined)
    const missing = rules.required.filter((key) => !effective.statuses[key].supported)
    let truncated = 0
    const cap = (entries: HarnessListModel[]): HarnessListModel[] => {
      if (entries.length <= perGroup) return entries
      truncated += entries.length - perGroup
      return entries.slice(0, perGroup)
    }
    const models: HarnessListModel[] = []
    if (def.credentialModes.includes('native-login')) {
      const probed = def.modelSource === 'probe' ? deps.probedModels?.(def) : undefined
      const native = probed && probed.length > 0 ? probed : def.staticModels
      models.push(...cap(native.map((model) => ({ model, credentialMode: 'native-login' as const }))))
      const kind = legacyProviderKindFor(def.id)
      for (const group of providers.filter((entry) => kind && entry.kind === kind)) {
        models.push(...cap(group.models.map((model) => ({ model, providerId: group.providerId, credentialMode: 'native-login' as const }))))
      }
    }
    models.push(...cap((deps.catalog.enabledProfiles?.(def.id) ?? []).flatMap((profile) => {
      if (profile.credentialMode !== 'kun-gateway' || !profile.gatewayBinding) return []
      const model = deps.gatewayAliasModel?.(profile.gatewayBinding)
      return model ? [{ model, credentialMode: 'kun-gateway' as const, gatewayBinding: profile.gatewayBinding }] : []
    })))
    for (const mode of def.credentialModes) {
      if (mode === 'kun-gateway') {
        for (const group of providers.filter((entry) => entry.gatewayExportable === true)) {
          models.push(...cap(group.models.map((model) => ({
            model: formatGatewayModelId(group.providerId, model),
            providerId: group.providerId,
            credentialMode: 'kun-gateway' as const
          }))))
        }
      } else if (mode === 'provider') {
        const kind = legacyProviderKindFor(def.id)
        for (const group of providers.filter((entry) => kind ? entry.kind === kind : !harnessOwnsAccountKind(entry.kind))) {
          models.push(...cap(group.models.map((model) => ({
            model,
            providerId: group.providerId,
            credentialMode: 'provider' as const
          }))))
        }
      }
    }
    if (def.id === 'kun' && currentModel && !models.some((entry) => entry.model === currentModel)) {
      models.unshift({ model: currentModel, credentialMode: 'provider' })
    }
    return {
      harnessId: def.id,
      displayName: def.displayName,
      ready,
      ...(ready ? {} : {
        // stable code first for the manager; the raw message stays
        // diagnostic detail in parentheses.
        notReadyReason: status?.reasonCode
          ? `${status.reasonCode}${status?.message ? ` (${status.message})` : ''}`
          : status?.message
            ?? (status?.installed === 'no' ? 'not installed'
              : status?.login === 'signed-out' ? 'signed out' : 'not ready')
      }),
      models: models.filter((model) => deps.catalog.isProfileEnabled({ harnessId: def.id, ...model }) &&
        (def.id === 'kun' || !readyKeys || readyKeys.has(harnessProfileKey({ harnessId: def.id, ...model })))),
      ...(truncated > 0 ? { modelsTruncated: truncated } : {}),
      admission: {
        managerWorker: !terminalOnly && missing.length === 0,
        ...(missing.length ? { missing } : {})
      },
      ...(terminalOnly
        ? {
            terminalOnly: true,
            notes:
              'terminal only — dispatch goes through the `kun worker` ' +
              'callback the agent chooses to call; never an automatic pick'
          }
        : {})
    } satisfies HarnessListEntry
  }))
  return {
    agents,
    profiles: (deps.profiles?.() ?? []).map((profile) => ({
      id: profile.name,
      name: profile.name,
      ...(profile.model ? { model: profile.model } : {}),
      ...(profile.description ? { description: profile.description } : {})
    }))
  }
}
