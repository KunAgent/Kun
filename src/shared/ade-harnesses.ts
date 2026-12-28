import type { HarnessGatewayBinding } from '../../kun/src/contracts/harness-gateway-binding.js'
/**
 * Renderer-facing mirror of the /v1/harnesses surface. The wire shape is owned by kun/src/contracts/harness.ts;
 * keep names aligned.
 */

export type AdeHarnessTransport =
  | 'native-loop'
  | 'agent-sdk'
  | 'cursor-sdk'
  | 'antigravity-cli'
  | 'acp'
  | 'codex-app-server'
  | 'pi-rpc'
  | 'terminal'
  | 'application'

/**
 * Transports that host delegated turns: every transport except the
 * built-in native loop and PTY `terminal`. Renderer wire types and event
 * guards share this union instead of repeating it.
 */
export type AdeDelegatedTransport = Exclude<AdeHarnessTransport, 'native-loop' | 'terminal' | 'application'>

/** Runtime guard set mirroring `AdeDelegatedTransport` for wire validation. */
export const ADE_DELEGATED_TRANSPORTS: ReadonlySet<string> = new Set<AdeDelegatedTransport>([
  'agent-sdk',
  'cursor-sdk',
  'antigravity-cli',
  'acp',
  'codex-app-server',
  'pi-rpc'
])

export type AdeHarnessCredentialMode = 'native-login' | 'provider' | 'kun-gateway'

export type AdeHarnessPermissionMode = {
  /** Harness-native level id, e.g. 'default' | 'bypassPermissions'. */
  id: string
  label: string
  /** Conservative upper bound on Kun's product permission ladder. */
  kunPermissionMode: string
}

export type AdeHarnessDefinition = {
  application?: import('../../kun/src/contracts/harness').HarnessApplication
  configurationLocations?: import('../../kun/src/contracts/harness').HarnessDefinition['configurationLocations']
  acpPermission?: import('../../kun/src/contracts/harness').HarnessDefinition['acpPermission']
  gateway?: import('../../kun/src/contracts/harness').HarnessGateway
  id: string
  displayName: string
  transport: AdeHarnessTransport
  credentialModes: AdeHarnessCredentialMode[]
  permissionModes: AdeHarnessPermissionMode[]
  modelSource: 'static' | 'probe' | 'provider'
  /** Switchable native Agents published as ACP session modes (OpenCode). */
  nativeAgents?: 'session-modes'
  staticModels: string[]
  /** Existing local-history source this harness can continue. */
  historySource?: 'claude-code' | 'codex' | 'opencode'
  /**
   * Tier-0 PTY launch support. Present only for
   * harnesses that can run inside the built-in terminal.
   */
  terminal?: {
    argv: string[]
    taskFlag?: string
    resumeArgs?: string[]
    hooks?: { kind: string; events: string[] }
  }
  availability?: 'active' | 'preview' | 'retired'
  /** Executable and default arguments (ACP and other spawned transports). */
  launch?: { command: string; args: string[] }
  /** The builtin engine a user Agent derives from. */
  derivedFrom?: string
  /** The installed extension that declared this Agent. */
  extension?: { id: string; name?: string }
  builtin: boolean
  /**
   * Install/login hints for the Agent Center. Only
   * builtin definitions carry them, and the UI only ever prefills these into
   * a Kun terminal for interactive login. Installation uses an explicit
   * host-owned job selected from builtin metadata after the user clicks Install.
   */
  setup?: AdeHarnessSetup
}

export type AdeHarnessSetup = {
  install?: {
    platform: 'darwin' | 'linux' | 'win32' | 'any'
    command: string
    note?: string
  }[]
  login?: { command: string; args: string[]; note?: string }
  docsUrl?: string
  /** Adapter package when the CLI cannot serve the transport (codex-acp). */
  adapter?: { command: string; install: string }
}

export type AdeHarnessStatus = {
  harnessId: string
  installed: 'yes' | 'no' | 'unknown'
  version?: string
  versionSupported?: boolean
  /**
   * ACP initialize handshake after the version probe: 'no' means the
   * binary exists but cannot serve turns; `message` carries the stderr summary.
   */
  ready?: 'yes' | 'no' | 'unknown'
  login: 'signed-in' | 'signed-out' | 'unknown' | 'not-required'
  resolvedCommand?: string
  applicationPath?: string
  configurationPaths?: string[]
  /** Connection policy only; proxy addresses and credentials stay in the host. */
  networkSource?: 'environment' | 'system' | 'direct' | 'explicit-required'
  networkFingerprint?: string
  checkedAt: string
  /**
   * True while a detection pass is inflight: the provisional
   * `unknown` verdicts above are not final, so clients poll instead of
   * pinning the row disabled.
   */
  detecting?: boolean
  /**
   * Stable machine-readable unavailability reason. Clients localize
   * a label + next step from this; `message` stays diagnostic detail.
   */
  reasonCode?: AdeHarnessReasonCode
  /** Raw diagnostic detail; render inside a "view reason" disclosure only. */
  message?: string
}

export type AdeHarnessReasonCode =
  | 'disabled'
  | 'readiness_required'
  | 'configuration_invalid'
  | 'credentials_missing'
  | 'authentication_unverified'
  | 'not_installed'
  | 'adapter_missing'
  | 'version_too_low'
  | 'handshake_failed'
  | 'handshake_timeout'
  | 'signed_out'

/** Row in `GET /v1/harnesses`: definition plus cached detection status. */
export type AdeHarnessRow = {
  definition: AdeHarnessDefinition
  status: AdeHarnessStatus
  enabled?: boolean
  enabledProfiles?: import('./app-settings-types-kun-runtime').KunHarnessEnabledProfileV1[]
  /** In-flight refresh of display evidence, not a reason to hide a picker entry. */
  readinessRefreshing?: boolean
  readyProfiles?: (import('./app-settings-types-kun-runtime').KunHarnessEnabledProfileV1 & {
    expiresAt?: string; readiness?: AdeHarnessReadiness
    /** Absent for display-only results restored from disk. */
    verifiedUntil?: string
    negotiated?: { protocolVersion?: number; nativeResume?: boolean; imageInput?: boolean }
  })[]
  /**
   * Host-derived capability (never read from a custom manifest). When
   * `additionalRoots` is false the Agent keeps its single-directory scope and
   * must not be selected for a multi-root thread.
   */
  workspaceSupport?: { additionalRoots: boolean }
}

/** Per-provider model group for `provider`/`kun-gateway` credential modes. */
export type AdeHarnessProviderModelGroup = {
  providerId: string
  accountId?: string
  label: string
  models: string[]
  modelInfo?: import('../../kun/src/contracts/harness-models').HarnessModelInfo[]
}

/** `GET /v1/harnesses/:id/models` response. */
export type AdeHarnessAliasModelGroup = { routeId: string; label: string; modelId: string; connectionIds: string[]; modelInfo?: import('../../kun/src/contracts/harness-models').HarnessModelInfo[] }
export type AdeHarnessModels = {
  aliasGroups?: AdeHarnessAliasModelGroup[]
  catalogStatus?: import('../../kun/src/contracts/harness-update').HarnessModelCatalogStatus
  harnessId: string
  models: string[]
  modelInfo?: import('../../kun/src/contracts/harness-models').HarnessModelInfo[]
  /** Switchable native Agents (OpenCode primary agents) and the session default. */
  agents?: import('../../kun/src/contracts/harness-native-agents').HarnessNativeAgent[]
  defaultAgentId?: string
  /** Agent-published controls Kun does not model itself. */
  settings?: import('../../kun/src/contracts/harness-session-settings').HarnessSessionSetting[]
  /**
   * Present when `credential_mode=provider|kun-gateway` was requested: the
   * gateway-exposable providers with the model
   * ids each can actually serve, grouped for the composer picker.
   */
  credentialMode?: string
  groups?: AdeHarnessProviderModelGroup[]
}

/** `POST /v1/harnesses/:id/test` request body. */
export type AdeHarnessTestRequest = {
  gatewayBinding?: HarnessGatewayBinding
  level: 'detect' | 'handshake' | 'trial'
  credentialMode?: AdeHarnessCredentialMode
  providerId?: string
  model?: string
  timeoutMs?: number
}

/** One level's result inside a `testHarness` response. */
export type AdeHarnessTestDetect = {
  durationMs: number
  ok: boolean
  status: AdeHarnessStatus
}

export type AdeHarnessTestHandshake = {
  durationMs: number
  ok: boolean
  /** False when the transport has no handshake surface at all. */
  supported: boolean
  protocol?: string
  protocolVersion?: number
  agent?: { name?: string; version?: string }
  capabilities?: {
    additionalDirectories?: boolean
    sessionResume?: boolean
    imageInput?: boolean
    mcpTransports?: string[]
  }
  authMethods?: { id: string; name?: string }[]
  authRequired?: boolean
  authentication?: 'verified' | 'unverified' | 'missing'
  models?: string[]
  detail?: string
}

export type AdeHarnessTestTrial = {
  durationMs: number
  ok: boolean
  status: 'completed' | 'failed' | 'aborted'
  error?: string
  terminalCode?: string
  usage?: {
    totalTokens: number
    promptTokens?: number
    completionTokens?: number
    model?: string
    providerId?: string
  }
}

export type AdeHarnessReadiness = {
  additionalDirectories?: boolean
  profileKey: string
  usable: boolean
  authentication: 'verified' | 'unverified' | 'missing'
  checks: { id: 'installation' | 'configuration' | 'credentials' | 'protocol'; ok: boolean; detail?: string }[]
  checkedAt: string
  detail?: string
  diagnostics?: import('../../kun/src/contracts/harness-diagnostics').HarnessDiagnosticRow[]
}

export type AdeHarnessTestResult = {
  readiness?: AdeHarnessReadiness
  harnessId: string
  transport: string
  level: 'detect' | 'handshake' | 'trial'
  ok: boolean
  durationMs: number
  detect: AdeHarnessTestDetect
  handshake?: AdeHarnessTestHandshake
  trial?: AdeHarnessTestTrial
}

/**
 * `POST /v1/harnesses/probe-definition` request: handshake
 * a user ACP Agent before it is saved into `harnesses.providers`.
 */
export type AdeHarnessProbeDefinitionRequest = {
  id?: string
  /** A builtin ACP engine the Agent derives from. */
  extends?: string
  displayName: string
  command: string
  args?: string[]
  env?: Record<string, string>
  secretEnv?: { name: string; secretRef: string }[]
}

/** The probe-definition response is the handshake result itself. */
export type AdeHarnessProbeDefinitionResult = AdeHarnessTestHandshake

/** A native slash command the harness advertised. */
export type AdeHarnessCommand = {
  name: string
  description?: string
  inputHint?: string
}

/** Renderer projection of the `harness_session_state` runtime event. */
export type AdeHarnessSessionState = {
  threadId: string
  turnId?: string
  harnessId: string
  commands?: AdeHarnessCommand[]
  currentModeId?: string
  /** Native Agents the live session offers (includes workspace-local ones). */
  agents?: import('../../kun/src/contracts/harness-native-agents').HarnessNativeAgent[]
  /** Agent-published controls with the live session's current values. */
  settings?: import('../../kun/src/contracts/harness-session-settings').HarnessSessionSetting[]
}
