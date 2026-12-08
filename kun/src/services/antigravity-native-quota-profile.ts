import { harnessProviderOverrides } from '../config/kun-config-harness-providers.js'
import { harnessExecutableEnv } from '../harness/harness-executable-env.js'
import { harnessExecutableIdentity } from '../harness/harness-executable-identity.js'
import { acpHarnessBinaryOverride } from '../harness/harness-runtime.js'
import { bindNativeAgentNetwork, nativeAgentNetworkEnv } from '../harness/native-agent-network.js'
import { ANTIGRAVITY_DEFINITION } from '../harness/providers/antigravity.js'
import { applyLaunchOverride } from '../harness/providers/derive.js'
import { resolveExecutable } from '../process/owned-process.js'
import { sdkProcessBaseEnv, withLoopbackProxyBypass } from '../runtime/agent-sdk/sdk-process-environment.js'
import type { KunServeRuntimeOptions } from '../server/runtime-factory-types.js'
import type { AntigravityQuotaLaunch } from './antigravity-cli-quota.js'
import { appendNativeDevinQuotaProfile } from './devin-subscription-quota.js'
import type { ProviderQuotaProbeProfile } from './provider-subscription-quota-service.js'

// Manual fallback for connections where the CLI cannot read subscription quotas.
export const ANTIGRAVITY_QUOTA_GUIDANCE = {
  status: 'unsupported',
  dashboardUrl: 'https://antigravity.google/docs/cli/commands/usage',
  message: 'Check quota in Antigravity under Settings > Models or run /usage in the official CLI.'
} as const

type AntigravityQuotaSettings = Pick<KunServeRuntimeOptions, 'harnesses' | 'dataDir' | 'nativeAgentNetwork'>

export function isAntigravitySubscriptionProfile(profile: ProviderQuotaProbeProfile): boolean {
  return profile.kind === 'antigravity-cli' && profile.authType !== 'api-key' && profile.authType !== 'none' &&
    !profile.apiKey.trim() && !profile.credentialSourceId && !profile.authProfile
}

export async function resolveAntigravityQuotaProfiles(
  profiles: ProviderQuotaProbeProfile[],
  options: AntigravityQuotaSettings,
  baseEnv: NodeJS.ProcessEnv = process.env
): Promise<{ profiles: ProviderQuotaProbeProfile[]; nativeAntigravityProfile?: ProviderQuotaProbeProfile }> {
  const enabled = !options.harnesses?.disabledIds?.includes('antigravity') && (
    options.harnesses?.enabledProfiles?.some((profile) => profile.harnessId === 'antigravity') ||
    options.harnesses?.defaultHarnessId === 'antigravity'
  )
  if (!enabled && !profiles.some(isAntigravitySubscriptionProfile)) return { profiles }

  const launch = await resolveQuotaLaunch(options, baseEnv)
  const decorated = launch ? profiles.map((profile) =>
    isAntigravitySubscriptionProfile(profile) && profile.configured !== false
      ? { ...profile, antigravityCli: launch } : profile) : profiles
  if (!enabled) return { profiles: decorated }

  const nativeAntigravityProfile: ProviderQuotaProbeProfile = {
    id: 'native:antigravity', name: 'Antigravity', presetId: 'gemini-subscription',
    kind: 'antigravity-cli', authType: 'subscription', apiKey: '',
    ...(launch ? { antigravityCli: launch } : {})
  }
  const hasCard = decorated.some((profile) => profile.id === nativeAntigravityProfile.id ||
    (isAntigravitySubscriptionProfile(profile) && profile.configured !== false))
  return { profiles: hasCard ? decorated : [...decorated, nativeAntigravityProfile], nativeAntigravityProfile }
}

const alternateAuthEnv = new Set(['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_APPLICATION_CREDENTIALS', 'AGY_ADC_AUTH'])
const fileLoginEnv = 'AGY_CLI_FORCE_FILE_TOKEN_STORAGE'
const activeProxyEnvKeys = new Set(['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'GRPC_PROXY_EXP', 'GRPC_PROXY'])
// Non-secret gRPC proxy and CA bundle settings inherited by normal `agy acp` turns.
const extraNetworkEnvKeys = new Set([
  'GRPC_PROXY_EXP', 'GRPC_PROXY', 'GRPC_DEFAULT_SSL_ROOTS_FILE_PATH',
  'SSL_CERT_FILE', 'SSL_CERT_DIR', 'NODE_EXTRA_CA_CERTS', 'REQUESTS_CA_BUNDLE'
])
const caseUnifiedEnvKeys = new Set([
  'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', fileLoginEnv, ...extraNetworkEnvKeys
])
const EXPLICIT_PROXY_REQUIRED_MESSAGE =
  'System proxy rules for Antigravity use SOCKS or differ by destination. Configure explicit HTTP_PROXY/HTTPS_PROXY environment variables, then refresh quota.'

function envValueCaseInsensitive(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const upper = name.toUpperCase()
  for (const [key, value] of Object.entries(env)) {
    if (key.toUpperCase() === upper && value !== undefined) return value
  }
  return undefined
}

function mergeProxyLaunchEnv(base: NodeJS.ProcessEnv, explicit: Record<string, string>): NodeJS.ProcessEnv {
  const merged: NodeJS.ProcessEnv = { ...base, ...explicit }
  for (const [key, value] of Object.entries(explicit)) {
    const upper = key.toUpperCase()
    if (!caseUnifiedEnvKeys.has(upper)) continue
    // Overwrite differently-cased host keys (e.g. `https_proxy` when override sets `HTTPS_PROXY`)
    // so spawnCaptured's base merge cannot retain a stale value under another casing.
    for (const baseKey of Object.keys(base)) {
      if (baseKey.toUpperCase() === upper && baseKey !== key) merged[baseKey] = value
    }
  }
  return merged
}

async function resolveQuotaLaunch(options: AntigravityQuotaSettings, base: NodeJS.ProcessEnv): Promise<AntigravityQuotaLaunch | undefined> {
  const override = harnessProviderOverrides(options.harnesses).antigravity
  const definition = bindNativeAgentNetwork(applyLaunchOverride(ANTIGRAVITY_DEFINITION, override), options.nativeAgentNetwork)
  const explicit = definition.launch?.env ?? {}
  const effective = mergeProxyLaunchEnv(base, explicit)
  // A protected or alternate auth route cannot borrow quota from an ambient Google login.
  if (Object.entries(effective).some(([key, value]) => alternateAuthEnv.has(key.toUpperCase()) && value?.trim()) ||
    definition.launch?.secretEnv?.some(({ name }) => alternateAuthEnv.has(name.toUpperCase()) || name.toUpperCase() === fileLoginEnv ||
      /^(HOME|USERPROFILE|PATH|XDG_.*|.*_PROXY|GRPC_PROXY_EXP)$/i.test(name)) ||
    definition.launch?.args.some((arg) => /^--settings(?:=|$)/.test(arg))) return undefined

  let network: Record<string, string>
  try {
    network = nativeAgentNetworkEnv(definition, base)
  } catch {
    return { executableIdentity: 'explicit-proxy-required', env: {}, networkError: EXPLICIT_PROXY_REQUIRED_MESSAGE }
  }
  const extraNetwork: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(effective)) {
    if (value !== undefined && extraNetworkEnvKeys.has(key.toUpperCase())) extraNetwork[key] = value
  }
  const fileLoginValue = envValueCaseInsensitive(effective, fileLoginEnv)
  const assembled: NodeJS.ProcessEnv = {
    ...harnessExecutableEnv(sdkProcessBaseEnv(effective)),
    ...extraNetwork,
    ...network,
    ...(fileLoginValue ? { [fileLoginEnv]: fileLoginValue } : {})
  }
  const hasProxy = Object.entries(assembled).some(([key, value]) =>
    activeProxyEnvKeys.has(key.toUpperCase()) && Boolean(value?.trim())
  )
  const env: NodeJS.ProcessEnv = hasProxy ? withLoopbackProxyBypass(assembled) : assembled
  const explicitCandidate = acpHarnessBinaryOverride(options.harnesses, options.dataDir, 'antigravity')
  const command = explicitCandidate
    ? await resolveExecutable(explicitCandidate, { env })
    : (await resolveExecutable('agy', { env })) ?? (await resolveExecutable('antigravity', { env }))
  return { command, executableIdentity: harnessExecutableIdentity(command, { env }), env }
}

export async function loadNativeAgentQuotaProfiles(
  profiles: ProviderQuotaProbeProfile[],
  options: AntigravityQuotaSettings & Pick<KunServeRuntimeOptions, 'modelProxyUrl'>
) {
  const antigravity = await resolveAntigravityQuotaProfiles(profiles, options)
  return { ...antigravity, profiles: await appendNativeDevinQuotaProfile(antigravity.profiles, options) }
}
