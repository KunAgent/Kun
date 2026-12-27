import type { AdeHarnessRow } from '@shared/ade-harnesses'
import type { KunHarnessSettingsV1 } from '@shared/app-settings'
import { getKunRuntimeSettings } from '@shared/app-settings-kun-defaults'
import { harnessProfileEnabled, harnessProfileKey, selectedHarnessProfile } from '@shared/harness-enablement'
import { rendererRuntimeClient } from '../../agent/runtime-client'
import { emitRendererSettingsChanged } from '../../lib/keyboard-shortcut-settings'
import { useHarnessStore } from '../../store/harness-store'
import { localChatAgent } from '../../store/local-agent-discovery'
import { onboardingAgentStatus } from '../onboarding/onboarding-agents'
import { AgentEnablementError, abortableAgentOperation, agentConfigurationKey } from './agent-enablement-operation'

// A missing opt-in is not a deliberate disconnect. Never turn a configured
// Agent (including a named account) into a system-login route by discovery.
export function systemLogin(row: AdeHarnessRow, settings: KunHarnessSettingsV1): boolean {
  const id = row.definition.id
  if (!localChatAgent(row) || settings.disabledIds.includes(id) || settings.providers[id] || settings.defaults[id]) return false
  const profile = selectedHarnessProfile(row, settings)
  const other = (entry: typeof profile): boolean => entry.harnessId === id && harnessProfileKey(entry) !== harnessProfileKey(profile)
  return profile.credentialMode === 'native-login' && !settings.enabledProfiles.some(other) && !row.enabledProfiles?.some(other)
}

// The bridge replaces the entire profile array. Serialize the read/append/write
// even across picker remounts, including an IPC write already sent on close.
let writes = Promise.resolve()
export function saveConnection(row: AdeHarnessRow, settings: KunHarnessSettingsV1, signal?: AbortSignal): Promise<void> {
  const write = writes.then(async () => {
    if (!signal) throw new AgentEnablementError('agentEnablement.cancelled')
    signal.throwIfAborted()
    const app = await abortableAgentOperation(rendererRuntimeClient.getSettings({ forceRefresh: true }), signal)
    signal.throwIfAborted()
    const latest = getKunRuntimeSettings(app).harnesses
    const current = useHarnessStore.getState().rows.find((entry) => entry.definition.id === row.definition.id)
    const profile = selectedHarnessProfile(row, settings)
    const status = current && onboardingAgentStatus(current, latest)
    if (!current || !systemLogin(current, latest) || (status !== 'ready' && status !== 'connected') ||
      current.status.networkFingerprint !== row.status.networkFingerprint ||
      agentConfigurationKey(current.definition) !== agentConfigurationKey(row.definition)) {
      throw new AgentEnablementError('agentEnablement.cancelled')
    }
    // A prior attempt may have enabled the same route before the final onboarding
    // save failed. Reuse it, but never undo a disconnect made during this check.
    if (harnessProfileEnabled(latest, profile)) return
    if (harnessProfileEnabled(settings, profile)) throw new AgentEnablementError('agentEnablement.cancelled')
    const enabledProfiles = [...latest.enabledProfiles, profile]
    const saved = await rendererRuntimeClient.setSettings({ agents: { kun: { harnesses: { enabledProfiles } } } })
      .catch(() => { throw new AgentEnablementError('agentEnablement.saveFailed') })
    emitRendererSettingsChanged(saved)
    if (!harnessProfileEnabled(getKunRuntimeSettings(saved).harnesses, profile)) throw new AgentEnablementError('agentEnablement.saveFailed')
  })
  writes = write.catch(() => undefined)
  return write
}
