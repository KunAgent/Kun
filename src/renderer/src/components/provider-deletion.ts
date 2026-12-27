import {
  DEFAULT_MODEL_PROVIDER_ID,
  listModelProviderReferences,
  type AppSettingsPatch,
  type AppSettingsV1,
  type ModelProviderReferenceKind
} from '@shared/app-settings'
import type { ProviderConfigurationOperation, ProviderConfigurationSnapshot } from '@shared/provider-configuration'
import { scanProviderReferences } from '../../../../kun/src/services/provider-configuration-references'
import { commitProviderConfiguration, previewProviderConfiguration } from '../lib/provider-configuration-client'
import { modelProviderDeletionKunPatch, modelProviderDeletionWritePatch } from './settings-section-providers-profile'
import { deleteSharedModelConnection, validateSharedModelConnections, type SharedModelConnectionsSnapshot } from './settings-section-providers-shared-api'

type Translate = (key: string, values?: Record<string, unknown>) => string
export type ProviderReferenceDestination = 'permissions' | 'memory' | 'schedule' | 'workflow' | 'im' |
  'gateway' | 'projects' | 'harnesses' | 'collaboration' | 'mediaGeneration' | 'speechToText' | 'agents' | 'write' | 'subagents'

const destinationKeys: Record<ProviderReferenceDestination, string> = {
  permissions: 'settingsIaPermissions', memory: 'memory', schedule: 'modelProviderRefKind_schedule',
  workflow: 'modelProviderRefKind_workflow', im: 'modelProviderRefKind_im', gateway: 'settingsIaGateway',
  projects: 'settingsIaProjects', harnesses: 'settingsIaHarnesses', collaboration: 'settingsIaCollaboration',
  mediaGeneration: 'mediaGeneration', speechToText: 'speechToText', agents: 'settingsIaAssistant',
  write: 'write', subagents: 'subagents'
}

export async function offerProviderReference({ t, name, destination, labels, open, unlinked }: {
  t: Translate
  name: string
  destination: ProviderReferenceDestination
  labels?: string[]
  open: (destination: ProviderReferenceDestination) => void
  unlinked?: boolean
}): Promise<void> {
  const surface = t(destinationKeys[destination])
  const affected = labels?.length ? labels : [surface]
  // Keep the native dialog readable even for a long task list. The first
  // destination is actionable; nothing is unlinked when navigating there.
  const details = affected.slice(0, 8).map((label) => `• ${label.replace(/\s+/g, ' ').slice(0, 150)}`)
  if (affected.length > details.length) details.push('…')
  const confirmed = await window.kunGui.confirmDialog({
    message: t('modelProviderDeleteBlocked', { name }),
    detail: [...details, ...(unlinked ? [t('modelProviderDeletePartial')] : []), t('modelProviderDeleteResolve')].join('\n'),
    confirmLabel: t('modelProviderDeleteOpen', { surface }),
    cancelLabel: t('modelProviderCancel')
  })
  if (confirmed) open(destination)
}

// Do not change a security decision, a running automation, or a user-defined
// routing policy implicitly. Send the user to the owner of that binding.
const manualDestinations: Partial<Record<ModelProviderReferenceKind, ProviderReferenceDestination>> = {
  approvalReview: 'permissions', memoryExtraction: 'memory', schedule: 'schedule',
  workflow: 'workflow', im: 'im', routePool: 'gateway'
}
const impactKeys: Partial<Record<ModelProviderReferenceKind, string>> = {
  chat: 'modelProviderDeleteInUseChat', image: 'modelProviderDeleteInUseImage',
  speech: 'modelProviderDeleteInUseSpeech', textToSpeech: 'modelProviderDeleteInUseTextToSpeech',
  music: 'modelProviderDeleteInUseMusic', video: 'modelProviderDeleteInUseVideo',
  write: 'modelProviderDeleteInUseWrite'
}

export function providerUnlinkPatch(settings: AppSettingsV1, id: string): AppSettingsPatch {
  const deletedProviderIds = new Set([id])
  // The registry owns the chat selection. Leave the profile and default intact
  // until the transaction that removes the actual connection succeeds.
  const kun = modelProviderDeletionKunPatch({ currentKun: settings.agents.kun, deletedProviderIds, preserveChat: true })
  const inline = settings.write?.inlineCompletion
  return {
    ...(Object.keys(kun).length ? { agents: { kun } } : {}),
    ...modelProviderDeletionWritePatch(inline, deletedProviderIds),
    ...(settings.design?.providerId?.trim() === id ? { design: { providerId: '', model: '' } } : {})
  }
}

export function providerDeletionPlan(settings: AppSettingsV1, id: string,
  registry: ProviderConfigurationSnapshot | undefined, t: Translate) {
  const references = listModelProviderReferences(settings, id)
  const usedByChat = (settings.agents.kun.providerId?.trim() || DEFAULT_MODEL_PROVIDER_ID) === id
  const blocked = new Map<ProviderReferenceDestination, Set<string>>()
  function block(destination: ProviderReferenceDestination, label: string) {
    if (!blocked.has(destination)) blocked.set(destination, new Set())
    blocked.get(destination)!.add(label)
  }
  const kinds = new Set<ModelProviderReferenceKind>()
  for (const { kind, detail } of references) {
    const destination = manualDestinations[kind]
    if (destination) {
      const label = kind === 'approvalReview' ? t('approvalReviewModelTitle') : t(`modelProviderRefKind_${kind}`)
      block(destination, detail ? `${label} · ${detail}` : label)
    } else kinds.add(kind)
  }
  const kun = settings.agents.kun
  const extras = settings as AppSettingsV1 & { projects?: unknown; projectDefaults?: unknown }
  const sources = { harnesses: kun.harnesses, collaboration: kun.ade,
    projects: [extras.projects, extras.projectDefaults] }
  const ids = new Set([id])
  for (const key of ['harnesses', 'collaboration', 'projects'] as const) {
    if (scanProviderReferences(sources[key], ids).length) {
      block(key, t(destinationKeys[key]))
    }
  }
  if (registry?.routePools.some((pool) => pool.targets.some((target) => target.providerId === id)) && !blocked.has('gateway')) {
    block('gateway', t('modelProviderRefKind_routePool'))
  }
  if (registry && Object.values(registry.configuration.gatewayPolicies).some((policy) =>
    policy.allowedConnectionIds.includes(id) || policy.allowedModelIds.some((model) => model.startsWith(`${id}/`)))) {
    block('gateway', t('settingsIaGateway'))
  }
  if (usedByChat || registry?.defaultProviderId === id) kinds.add('chat')
  if (settings.write?.inlineCompletion?.providerId?.trim() === id) kinds.add('write')
  const operations: ProviderConfigurationOperation[] = []
  if (registry && (usedByChat || registry.defaultProviderId === id)) {
    // Preserve an unrelated registry default when the local draft still points at the old one.
    const selection = registry.defaultProviderId && registry.defaultProviderId !== id && registry.defaultModel
      ? { connectionId: registry.defaultProviderId, modelId: registry.defaultModel } : undefined
    operations.push({ kind: 'set-default-selection', ...(selection ? { selection } : {}) })
  }
  if (registry?.failover.some((group) => group.providerId === id || group.members.some((m) => m.providerId === id) ||
    group.fallbackTargets.some((target) => target.providerId === id))) {
    kinds.add('failover')
    operations.push({ kind: 'set-failover', groups: registry.failover.flatMap((group) => {
      if (group.providerId === id) return []
      const members = group.members.filter((member) => member.providerId !== id)
      return members.length ? [{ ...group, members, fallbackTargets: group.fallbackTargets.filter((target) => target.providerId !== id) }] : []
    }) })
  }
  const impacts = [...kinds].map((kind) => {
    const key = impactKeys[kind]
    return key ? t(key) : t('modelProviderDeleteInUseOther', { surface: t(`modelProviderRefKind_${kind}`) })
  })
  return { blocked, impacts, operations, patch: providerUnlinkPatch(settings, id) }
}

export async function deleteReviewedConnection(id: string, registry: ProviderConfigurationSnapshot | undefined,
  operations: ProviderConfigurationOperation[]): Promise<SharedModelConnectionsSnapshot> {
  if (!registry || !operations.length || !registry.connections.some((item) => item.id === id)) {
    return deleteSharedModelConnection(id)
  }
  const preview = await previewProviderConfiguration(registry.revision, [...operations, { kind: 'remove-connection', connectionId: id }])
  const { snapshot } = await commitProviderConfiguration(preview)
  if (snapshot.connections.some((item) => item.id === id)) throw new Error('Connection still exists')
  return validateSharedModelConnections({ ...snapshot, schemaVersion: 1, proxyRoutingVersion: 1, providers: snapshot.connections })
}

// Only use known identifiers to select a destination. Never render IPC errors,
// which may contain internal paths or user-controlled binding names.
export function deletionErrorDestination(message: string): ProviderReferenceDestination | undefined {
  // Match the first reference kind/path only, never the provider ID, task
  // title, or Electron's error prefix (which can also contain these words).
  const owner = /(?:is used by |referenced outside this transaction: |still has references: )([^\s,:]+)/i.exec(message)?.[1]
  if (!owner) return /references changed/i.test(message) ? 'agents' : undefined
  if (/approvalReview/i.test(owner)) return 'permissions'
  if (/memoryExtraction/i.test(owner)) return 'memory'
  if (/gatewayClients|routes|routePool/i.test(owner)) return 'gateway'
  if (/harnesses/i.test(owner)) return 'harnesses'
  if (/\bade\b/i.test(owner)) return 'collaboration'
  if (/projects?|projectDefaults/i.test(owner)) return 'projects'
  if (/schedule/i.test(owner)) return 'schedule'
  if (/workflow/i.test(owner)) return 'workflow'
  if (/\bim\b|claw/i.test(owner)) return 'im'
  if (/speechToText|\bspeech\b/i.test(owner)) return 'speechToText'
  if (/image|video|music|textToSpeech/i.test(owner)) return 'mediaGeneration'
  if (/write/i.test(owner)) return 'write'
  if (/subagent/i.test(owner)) return 'subagents'
  return 'agents'
}
