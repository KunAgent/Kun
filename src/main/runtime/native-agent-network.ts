import {
  NATIVE_AGENT_NETWORK_ENV,
  NativeAgentNetworkSnapshot,
  type NativeAgentNetworkPolicy
} from '../../../kun/src/contracts/native-agent-network.js'
import { electronProxyRuleUrl, electronSystemProxyRules } from '../electron-system-proxy'
import { NATIVE_CLI_DESTINATIONS } from '../../../kun/src/contracts/native-agent-destinations.js'

const destinations = {
  installer: ['https://registry.npmjs.org/', 'https://github.com/', 'https://cli.devin.ai/install.sh',
    'https://static.devin.ai/', 'https://opencode.ai/install', 'https://claude.ai/install.sh',
    'https://formulae.brew.sh/', 'https://ghcr.io/', 'https://antigravity.google/cli/install.sh', 'https://storage.googleapis.com/',
    'https://x.ai/cli/'],
  codex: ['https://chatgpt.com/backend-api/codex/responses', 'https://api.openai.com/v1/responses'],
  antigravity: ['https://daily-cloudcode-pa.googleapis.com/', 'https://cloudcode-pa.googleapis.com/', 'https://oauth2.googleapis.com/'],
  'claude-code': ['https://api.anthropic.com/v1/messages']
} as const

/** URL-specific PAC decisions may only be collapsed when every known destination agrees. */
export async function resolveNativeAgentNetworkSnapshot(
  resolveRules: (url: string) => Promise<string> = electronSystemProxyRules
): Promise<NativeAgentNetworkSnapshot> {
  const result: NativeAgentNetworkSnapshot = {}
  // Multiple CLIs target the same APIs. Resolve each exact URL once in
  // this snapshot, then consult the system again on the next refresh.
  const lookups = new Map<string, Promise<string>>()
  const rulesFor = (url: string) => {
    const pending = lookups.get(url)
    if (pending) return pending
    const rules = resolveRules(url)
    lookups.set(url, rules)
    return rules
  }
  const policies = await Promise.all(Object.entries({ ...destinations, ...NATIVE_CLI_DESTINATIONS }).map(async ([id, urls]) => {
    let policy: NativeAgentNetworkPolicy
    try {
      const choices = await Promise.all(urls.map(async (url) => {
        const entries = (await rulesFor(url)).split(';').map((entry) => entry.trim()).filter(Boolean)
        if (!entries.length) throw new Error('Unsupported native Agent proxy policy')
        let sawUnsupportedSocks = false
        for (const entry of entries) {
          if (entry.toUpperCase() === 'DIRECT') {
            // Never downgrade a SOCKS-first rule to DIRECT.
            if (sawUnsupportedSocks) throw new Error('Unsupported native Agent proxy policy')
            return ''
          }
          const [kind = '', target = ''] = entry.split(/\s+/, 2)
          const proxyUrl = electronProxyRuleUrl(kind, target)
          if (!proxyUrl) throw new Error('Unsupported native Agent proxy policy')
          const upperKind = kind.toUpperCase()
          if (upperKind === 'SOCKS' || upperKind === 'SOCKS4' || upperKind === 'SOCKS5') {
            sawUnsupportedSocks = true
            continue
          }
          const parsed = NativeAgentNetworkSnapshot.safeParse({ codex: { source: 'system', proxyUrl } })
          if (!parsed.success) throw new Error('Unsupported native Agent proxy policy')
          return proxyUrl
        }
        throw new Error('Unsupported native Agent proxy policy')
      }))
      policy = choices.some((choice) => choice !== choices[0])
        ? { source: 'explicit-required' }
        : choices[0] ? { source: 'system', proxyUrl: choices[0] } : { source: 'direct' }
    } catch {
      policy = { source: 'explicit-required' }
    }
    return { id, policy }
  }))
  result.harnesses = {}
  for (const { id, policy } of policies) {
    if (id in destinations) result[id as keyof typeof destinations] = policy
    else result.harnesses[id] = policy
  }
  return result
}

export async function nativeAgentNetworkLaunchEnvironment(): Promise<NodeJS.ProcessEnv> {
  return { [NATIVE_AGENT_NETWORK_ENV]: JSON.stringify(await resolveNativeAgentNetworkSnapshot()) }
}

export const QUOTA_PASSIVE_NETWORK_REFRESH_TTL_MS = 30_000
let lastQuotaNetworkSyncAt = 0

export function resetQuotaNetworkRefreshThrottle(): void {
  lastQuotaNetworkSyncAt = 0
}

function classifyQuotaRoute(path: string, method: string): 'none' | 'passive' | 'explicit' {
  if (method === 'POST' && path === '/v1/quota-coordination') return 'passive'
  if (method !== 'GET') return 'none'
  const queryIndex = path.indexOf('?')
  const pathname = queryIndex >= 0 ? path.slice(0, queryIndex) : path
  if (pathname !== '/v1/provider-quotas' && !/^\/v1\/harnesses\/[^/]+\/subscription-quota$/u.test(pathname)) return 'none'
  if (queryIndex >= 0 && new URLSearchParams(path.slice(queryIndex + 1)).get('refresh') === '1') return 'explicit'
  return 'passive'
}

/** Explicit refresh shares the owned runtime endpoint; no proxy values reach its caller. */
export async function refreshNativeAgentNetworkBeforeProbe(
  path: string,
  method: string,
  send: (body: string) => Promise<{ ok: boolean; status: number }>,
  options?: { nowMs?: () => number; passiveTtlMs?: number }
): Promise<void> {
  const isHarnessAction = method === 'POST' &&
    /^\/v1\/harnesses\/[^/]+\/(?:probe|test|install|updates\/(?:check|start|activate|rollback))(?:\?|$)/u.test(path)
  const quotaRoute = isHarnessAction ? 'none' : classifyQuotaRoute(path, method)
  if (!isHarnessAction && quotaRoute === 'none') return
  const now = (options?.nowMs ?? Date.now)()
  const ttl = options?.passiveTtlMs ?? QUOTA_PASSIVE_NETWORK_REFRESH_TTL_MS
  if (quotaRoute === 'passive' && lastQuotaNetworkSyncAt > 0 && now - lastQuotaNetworkSyncAt < ttl) return
  // Test/old hosts without an Electron session have no desktop policy to refresh.
  const snapshot = await resolveNativeAgentNetworkSnapshot()
  const result = await send(JSON.stringify({ nativeAgentNetwork: snapshot }))
  if (result.status === 404 || result.status === 405) {
    lastQuotaNetworkSyncAt = now
    return
  }
  if (!result.ok) {
    if (quotaRoute === 'passive') return
    throw new Error('Native Agent network policy could not be refreshed. Retry the connection check.')
  }
  lastQuotaNetworkSyncAt = now
}
