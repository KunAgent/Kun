import { RegistryReceipt, type RegistryAgent, type RegistryIndex, type RegistryOption, type RegistrySelection } from '@shared/acp-registry'
import type { KunHarnessSettingsV1 } from '@shared/app-settings'
import { KUN_ACP_REGISTRY_TEMPLATE, KUN_ACP_REGISTRY_PREPARE_TEMPLATE } from '@shared/kun-endpoints'
import { rendererRuntimeClient } from '../../agent/runtime-client'

export type RegistryDraft = {
  receipt: RegistryReceipt
  name: string
  previous: KunHarnessSettingsV1['providers'][string] | undefined
}

export async function fetchRegistry(signal: AbortSignal): Promise<RegistryIndex> {
  const response = await rendererRuntimeClient.runtimeRequest(KUN_ACP_REGISTRY_TEMPLATE, 'GET', undefined, { signal })
  if (!response.ok) throw new Error('Registry unavailable')
  const index = JSON.parse(response.body) as RegistryIndex
  if (!Array.isArray(index.agents)) throw new Error('Invalid registry')
  return index
}

export async function prepareRegistry(agent: RegistryAgent, option: RegistryOption, signal: AbortSignal): Promise<RegistryReceipt> {
  const selection: RegistrySelection = {
    id: agent.id, version: agent.version, kind: option.kind, fingerprint: agent.fingerprint, confirm: true
  }
  const response = await rendererRuntimeClient.runtimeRequest(KUN_ACP_REGISTRY_PREPARE_TEMPLATE, 'POST', JSON.stringify(selection), { signal })
  if (!response.ok || option.unsupported) throw new Error('Registry preparation failed')
  const result = RegistryReceipt.parse(JSON.parse(response.body))
  if (result.id !== selection.id || result.version !== selection.version || result.kind !== option.kind ||
    result.source !== option.source || result.sha256 !== option.sha256 || JSON.stringify(result.args) !== JSON.stringify(option.args) ||
    (result.kind !== 'binary' && result.command !== option.command)) throw new Error('Registry selection changed')
  return result
}

export function registryStatus(settings: KunHarnessSettingsV1, agent: RegistryAgent, option: RegistryOption): 'install' | 'update' | 'current' | 'conflict' {
  const old = settings.providers[`registry-${agent.id}`]
  if (!old) return Object.keys(settings.providers).length >= 64 ? 'conflict' : 'install'
  const receipt = old.acpRegistry
  if (!receipt || old.extends !== 'acp' || receipt.id !== agent.id || receipt.kind !== option.kind ||
    old.command !== receipt.command || (old.args && old.args.mode !== 'replace') ||
    JSON.stringify(old.args?.values ?? []) !== JSON.stringify(receipt.args)) return 'conflict'
  // Never silently migrate a configured agent (including its credentials) to a different package or publisher.
  const identity = (source: string) => option.kind === 'binary' ? source.split('/releases/download/')[0] : source.replace(/(?:@|==)[\d.]+$/, '')
  if (identity(receipt.source) !== identity(option.source)) return 'conflict'
  const installed = receipt.version.split('.').map(Number)
  const latest = agent.version.split('.').map(Number)
  for (let i = 0; i < 3; i++) {
    if (latest[i] !== installed[i]) return latest[i] > installed[i] ? 'update' : 'conflict'
  }
  return receipt.source === option.source && receipt.sha256 === option.sha256 &&
    JSON.stringify(receipt.args) === JSON.stringify(option.args) ? 'current' : 'conflict'
}
