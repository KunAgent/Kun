import { ADE_DELEGATED_TRANSPORTS, type AdeHarnessRow } from '@shared/ade-harnesses'
import type { KunHarnessSettingsV1 } from '@shared/app-settings'
import { harnessProfileEnabled, harnessProfileKey, readyHarnessProfiles, selectedHarnessProfile } from '@shared/harness-enablement'
import { HARNESS_CAPABILITY_KEYS, isHarnessCapabilities, type HarnessCapabilityKey } from '@shared/harness-capabilities'
import { checkFromProof, newestCheck, type LastCheck } from './agent-last-check'

export const comparisonKeys = ['additionalRoots', ...HARNESS_CAPABILITY_KEYS] as const
export type Requirement = typeof comparisonKeys[number]
export const agentTasks = {
  plan: ['planMode'], review: ['fileInput', 'externalApproval'], screenshot: ['imageInput'],
  resume: ['nativeResume'], tools: ['kunTools'], supervise: ['sameTurnSteer', 'abort'],
  folders: ['additionalRoots']
} as const satisfies Record<string, readonly Requirement[]>
export type AgentTask = keyof typeof agentTasks
export type Support = 'verified' | 'declared' | 'unsupported' | 'unknown'
export type Verdict = 'unknown' | 'verified' | 'unsupported' | 'unverified' | 'login' | 'missing' | 'failed' |
  'changed' | 'disabled' | 'checking' | 'recheck' | 'notInstalled' | 'ready' | 'detected' | 'timeout' | 'notRequired'

/** The catalog returns the full wire definition, although the renderer mirror omits these optional fields. */
function declaration(row: AdeHarnessRow) {
  const def = row.definition
  return 'capabilities' in def && isHarnessCapabilities(def.capabilities) ? def.capabilities : undefined
}

export function compareAgent(row: AdeHarnessRow, settings: KunHarnessSettingsV1, options: {
  last?: LastCheck; busy?: boolean; changed?: boolean; now?: number
} = {}) {
  const { definition: def, status } = row
  const profile = selectedHarnessProfile(row, settings)
  const key = harnessProfileKey(profile)
  const native = profile.credentialMode === 'native-login'
  const systemLogin = native && (!profile.providerId || profile.providerId === 'default')
  const code = status.reasonCode
  const route = row.readyProfiles?.find((entry) => harnessProfileKey(entry) === key)
  const proof = route?.readiness?.profileKey === key ? route.readiness : undefined
  const now = options.now ?? Date.now()
  const admitted = route && Date.parse(route.verifiedUntil ?? '') > now &&
    readyHarnessProfiles(row, now).includes(route) && harnessProfileEnabled(settings, profile)
  const last = newestCheck(key, proof ? checkFromProof(proof, key) : undefined, options.last)
  const check = last?.readiness?.profileKey === key ? last.readiness : undefined
  const evidence = check && last?.evidence
  const diagnostic = (id: 'version' | 'credentials' | 'protocol') => check?.diagnostics?.find((item) => item.id === id)
  const failed = (id: 'credentials' | 'protocol') => check?.checks.some((item) => item.id === id && !item.ok) || diagnostic(id)?.status === 'error'
  const testedVersion = (evidence?.version || diagnostic('version')?.value)?.trim().replace(/ \(unsupported\)$/, '')
  const detected = status.version?.trim()
  const changed = Boolean(testedVersion && detected && testedVersion !== detected)
  const version: Verdict = status.versionSupported === false || code === 'version_too_low' ? 'unsupported'
    : changed ? 'changed' : !detected ? 'unknown' : status.versionSupported === true ? 'verified'
      : testedVersion === detected && diagnostic('version')?.status === 'ok' ? 'detected' : 'unknown'
  // A cached UI result helps explain a failure or a version change but can never admit a route.
  const current = Boolean(admitted && proof && check && check.checkedAt === proof.checkedAt &&
    Date.parse(proof.checkedAt) <= now && !changed && version !== 'unsupported' && !options.changed && !options.busy && !status.detecting &&
    (!evidence || evidence.transport === def.transport))
  const negotiated = current ? route?.negotiated ?? evidence : undefined
  const auth: Verdict = code === 'credentials_missing' || failed('credentials') || check?.authentication === 'missing'
    ? native ? 'login' : 'missing'
    : systemLogin && (status.login === 'signed-out' || code === 'signed_out') ? 'login'
      : code === 'authentication_unverified' || check?.authentication === 'unverified' ? 'unverified'
        : current && proof?.authentication === 'verified' && check?.authentication === 'verified' ? 'verified'
          : systemLogin && status.login === 'signed-in' ? 'detected'
            : systemLogin && status.login === 'not-required' ? 'notRequired' : 'unknown'
  const protocol: Verdict = evidence?.supported === false ? 'unsupported' : code === 'handshake_timeout' ? 'timeout'
    : code === 'handshake_failed' || status.ready === 'no' || evidence?.ok === false || failed('protocol') ? 'failed'
      : current && (proof?.checks.some((item) => item.id === 'protocol' && item.ok) || diagnostic('protocol')?.status === 'ok')
        ? 'verified' : status.ready === 'yes' ? 'detected' : 'unknown'
  function availability(): Verdict {
    if (options.busy || status.detecting) return 'checking'
    if (!ADE_DELEGATED_TRANSPORTS.has(def.transport) || def.id === 'kun' || def.availability === 'retired' ||
      status.harnessId !== def.id || code === 'adapter_missing') return 'unsupported'
    if (status.installed === 'no' || code === 'not_installed') return 'notInstalled'
    if (version === 'unsupported' || changed) return version
    if (options.changed) return 'recheck'
    if (auth === 'login' || auth === 'missing') return auth
    if (protocol === 'timeout' || protocol === 'unsupported' || protocol === 'failed') return protocol
    if (status.installed !== 'yes') return 'unknown'
    if (code === 'disabled' || row.enabled === false || !harnessProfileEnabled(settings, profile)) return 'disabled'
    if (last?.error || code === 'configuration_invalid' || check?.usable === false || check?.checks.some((item) => !item.ok) ||
      check?.diagnostics?.some((item) => item.status === 'error')) return 'failed'
    if (!current || !proof?.usable || !['installation', 'configuration', 'credentials', 'protocol'].every(id =>
      proof.checks.some(item => item.id === id && item.ok)) || code === 'readiness_required' ||
      protocol !== 'verified' || (testedVersion && !detected) || status.ready === 'unknown') return 'recheck'
    if (auth !== 'verified' && auth !== 'notRequired') return 'unverified'
    if (!native && !profile.providerId && !profile.gatewayBinding) return 'missing'
    return 'ready'
  }
  const state = availability()
  const caps = declaration(row)
  function support(key: Requirement): Support {
    if (key === 'additionalRoots') {
      const host = row.workspaceSupport?.additionalRoots
      if (def.transport === 'acp') {
        if (!current || proof?.additionalDirectories === undefined) return 'unknown'
        if (!proof.additionalDirectories) return 'unsupported'
      }
      return host === true ? 'verified' : host === false ? 'unsupported' : 'unknown'
    }
    const declared = caps?.statuses[key]
    if (declared?.supported === false) return 'unsupported'
    if (current && protocol === 'verified' && (key === 'imageInput' || key === 'nativeResume')) {
      if (negotiated?.[key] === false) return 'unsupported'
      if (negotiated?.[key] === true && declared?.supported) return 'verified'
    }
    return declared?.supported ? 'declared' : 'unknown'
  }
  return { row, mode: profile.credentialMode, state, auth, version, detected, testedVersion, protocol,
    protocolVersion: negotiated?.protocolVersion, checkedAt: check?.checkedAt, caps, support }
}
export type AgentComparison = ReturnType<typeof compareAgent>

/** All user requirements are conjunctive. A verified match outranks one based on a declaration. */
export function matchAgents(agents: AgentComparison[], input: {
  task?: AgentTask; extra: readonly Requirement[]; roots: number; verifiedOnly: boolean
}) {
  const requested = Boolean(input.task || input.extra.length)
  const required = new Set<Requirement>([...(input.task ? agentTasks[input.task] : []), ...input.extra])
  if (input.roots > 1) required.add('additionalRoots')
  const matches = agents.map((agent) => {
    const unmet = [...required].filter((key) => {
      const result = agent.support(key)
      if (result === 'verified') return false
      // ACP declarations are a superset; loadSession/image depend on initialize for this connection.
      return result !== 'declared' || input.verifiedOnly || (agent.row.definition.transport === 'acp' &&
        (key === 'imageInput' || key === 'nativeResume'))
    })
    const verified = [...required].filter((key) => agent.support(key) === 'verified')
    return { agent, unmet, verified, eligible: requested && input.roots > 0 && agent.state === 'ready' && !unmet.length }
  })
  const eligible = matches.filter((item) => item.eligible).sort((a, b) => b.verified.length - a.verified.length)
  return { requested, required: [...required], matches, eligible }
}

export function unsupportedReason(agent: AgentComparison, key: HarnessCapabilityKey) {
  const status = agent.caps?.statuses[key]
  return status?.supported === false ? status.reason : undefined
}
