import type { HarnessNativeAgent } from './harness-native-agents.js'
import type { HarnessSessionSetting } from './harness-session-settings.js'

/** Native model facts; absence of a capability means unknown, not unsupported. */
export type HarnessModelInfo = {
  id: string
  displayName?: string
  description?: string
  isDefault?: boolean
  inputModalities?: string[]
  reasoningEfforts?: string[]
  defaultReasoningEffort?: string
  category?: 'model' | 'fusion'
  /** Section the Agent files the model under (an ACP select option group); absent when its list is flat. */
  group?: string
  /**
   * Account catalog speed tiers. Present (even empty) only when the Agent
   * declared them. `priority` is Fast; `ultrafast` is Ultrafast and is itself
   * the entitlement — Codex omits it when the account cannot use it.
   */
  serviceTiers?: Array<{ id: string; name?: string; description?: string }>
}

/** Why a live native catalog lookup returned no models (never contains secrets). */
export type HarnessModelCatalogError = {
  code: 'auth_required' | 'timeout' | 'spawn_failed' | 'protocol_error' | 'agent_error' | 'unavailable'
  message?: string
}

export type HarnessModelCatalog = {
  models: string[]
  modelInfo: HarnessModelInfo[]
  /** Switchable native Agents (definition `nativeAgents`); absent when not reported. */
  agents?: HarnessNativeAgent[]
  /** The Agent a fresh native session starts with. */
  defaultAgentId?: string
  /** Agent-published controls Kun does not model itself, as a fresh session reports them. */
  settings?: HarnessSessionSetting[]
  error?: HarnessModelCatalogError
}
