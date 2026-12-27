import { describe, expect, it, vi } from 'vitest'
import { NATIVE_CLI_DESTINATIONS } from '../../../kun/src/contracts/native-agent-destinations.js'
const cliPolicy = (policy: Record<string, string>) => Object.fromEntries(Object.keys(NATIVE_CLI_DESTINATIONS).map((id) => [id, policy]))
import {
  resolveNativeAgentNetworkSnapshot,
  refreshNativeAgentNetworkBeforeProbe,
  resetQuotaNetworkRefreshThrottle
} from './native-agent-network'
import { NATIVE_AGENT_NETWORK_ENV, consumeNativeAgentNetworkEnvironment } from '../../../kun/src/contracts/native-agent-network.js'

vi.mock('electron', () => ({ session: { defaultSession: { resolveProxy: vi.fn(async () => 'DIRECT') } } }))

describe('desktop native Agent network policy', () => {
  it('uses known native destinations and preserves a uniform HTTP proxy', async () => {
    const resolver = vi.fn(async (_url: string) => 'PROXY 127.0.0.1:7890; DIRECT')
    expect(await resolveNativeAgentNetworkSnapshot(resolver)).toEqual({
      installer: { source: 'system', proxyUrl: 'http://127.0.0.1:7890/' },
      codex: { source: 'system', proxyUrl: 'http://127.0.0.1:7890/' },
      antigravity: { source: 'system', proxyUrl: 'http://127.0.0.1:7890/' },
      'claude-code': { source: 'system', proxyUrl: 'http://127.0.0.1:7890/' },
      harnesses: cliPolicy({ source: 'system', proxyUrl: 'http://127.0.0.1:7890/' })
    })
    expect(resolver.mock.calls).toHaveLength(17 + new Set(Object.values(NATIVE_CLI_DESTINATIONS).flat()).size)
    expect(resolver).toHaveBeenCalledWith('https://api.githubcopilot.com/')
  })

  it('shares a failed lookup only for identical URLs in one snapshot and retries next time', async () => {
    const url = 'https://api.openai.com/'
    let failed = true
    const resolver = vi.fn(async (target: string) => {
      if (target === url && failed) throw new Error('system proxy unavailable')
      return 'DIRECT'
    })
    const first = await resolveNativeAgentNetworkSnapshot(resolver)
    expect(first.harnesses?.goose).toEqual({ source: 'explicit-required' })
    expect(first.harnesses?.hermes).toEqual({ source: 'explicit-required' })
    expect(first.codex).toEqual({ source: 'direct' })
    expect(resolver.mock.calls.filter(([target]) => target === url)).toHaveLength(1)
    failed = false
    const second = await resolveNativeAgentNetworkSnapshot(resolver)
    expect(second.harnesses?.goose).toEqual({ source: 'direct' })
    expect(resolver.mock.calls.filter(([target]) => target === url)).toHaveLength(2)
  })

  it('refuses to flatten per-destination rules and leaves direct PAC first choices direct', async () => {
    expect(await resolveNativeAgentNetworkSnapshot(async (url) =>
      url.includes('chatgpt.com') ? 'PROXY 127.0.0.1:7890' : 'DIRECT; PROXY 127.0.0.1:7890'
    )).toEqual({ installer: { source: 'direct' }, codex: { source: 'explicit-required' }, antigravity: { source: 'direct' }, 'claude-code': { source: 'direct' }, harnesses: cliPolicy({ source: 'direct' }) })
  })

  it.each(['SOCKS5 127.0.0.1:1080', 'SOCKS5 127.0.0.1:1080; DIRECT', 'PROXY user:secret@proxy.invalid:8080', 'INVALID'])(
  'does not guess unsupported or authenticated system policy: %s', async (rule) => {
    const snapshot = await resolveNativeAgentNetworkSnapshot(async () => rule)
    expect(snapshot).toEqual({ installer: { source: 'explicit-required' }, codex: { source: 'explicit-required' },
      antigravity: { source: 'explicit-required' },
      'claude-code': { source: 'explicit-required' }, harnesses: cliPolicy({ source: 'explicit-required' }) })
    expect(JSON.stringify(snapshot)).not.toContain('secret')
  })

  it('uses an explicit HTTP fallback after a valid SOCKS entry in multi-entry PAC rules', async () => {
    const snapshot = await resolveNativeAgentNetworkSnapshot(async () => 'SOCKS5 127.0.0.1:1080; PROXY 127.0.0.1:7890; DIRECT')
    expect(snapshot.antigravity).toEqual({ source: 'system', proxyUrl: 'http://127.0.0.1:7890/' })
  })

  it('removes private startup data before other children can inherit it', () => {
    const env = { [NATIVE_AGENT_NETWORK_ENV]: JSON.stringify({ codex: { source: 'direct' } }), PATH: '/bin' }
    expect(consumeNativeAgentNetworkEnvironment(env)).toEqual({ codex: { source: 'direct' } })
    expect(env).toEqual({ PATH: '/bin' })
    const malformed = { [NATIVE_AGENT_NETWORK_ENV]: 'private-invalid-value' }
    expect(() => consumeNativeAgentNetworkEnvironment(malformed)).toThrow('Invalid native Agent network launch policy')
    expect(malformed).toEqual({})
  })

  it('refreshes explicit native connection actions and throttles passive quota network refreshes', async () => {
    resetQuotaNetworkRefreshThrottle()
    let clock = 1_000
    const opts = { nowMs: () => clock, passiveTtlMs: 30_000 }
    const send = vi.fn(async (_body: string) => ({ ok: true, status: 200 }))
    await refreshNativeAgentNetworkBeforeProbe('/v1/harnesses', 'GET', send, opts)
    await refreshNativeAgentNetworkBeforeProbe('/v1/harnesses/opencode/models', 'GET', send, opts)
    expect(send).not.toHaveBeenCalled()
    // First passive quota read refreshes stale startup policy, then stays throttled inside TTL.
    await refreshNativeAgentNetworkBeforeProbe('/v1/provider-quotas', 'GET', send, opts)
    await refreshNativeAgentNetworkBeforeProbe('/v1/harnesses/antigravity/subscription-quota?credential_mode=native-login', 'GET', send, opts)
    expect(send).toHaveBeenCalledTimes(1)
    clock += 31_000
    await refreshNativeAgentNetworkBeforeProbe('/v1/harnesses/antigravity/subscription-quota?credential_mode=native-login', 'GET', send, opts)
    expect(send).toHaveBeenCalledTimes(2)
    // Explicit actions always refresh regardless of TTL.
    await refreshNativeAgentNetworkBeforeProbe('/v1/harnesses/codex/probe', 'POST', send, opts)
    expect(JSON.parse(send.mock.calls[0]![0])).toEqual({ nativeAgentNetwork: {
      installer: { source: 'direct' }, codex: { source: 'direct' }, antigravity: { source: 'direct' }, 'claude-code': { source: 'direct' }, harnesses: cliPolicy({ source: 'direct' })
    } })
    await refreshNativeAgentNetworkBeforeProbe('/v1/harnesses/antigravity/test', 'POST', send, opts)
    await refreshNativeAgentNetworkBeforeProbe('/v1/harnesses/claude-code/updates/start', 'POST', send, opts)
    await refreshNativeAgentNetworkBeforeProbe('/v1/harnesses/kimi/test', 'POST', send, opts)
    await refreshNativeAgentNetworkBeforeProbe('/v1/provider-quotas?refresh=1', 'GET', send, opts)
    await refreshNativeAgentNetworkBeforeProbe('/v1/harnesses/antigravity/subscription-quota?credential_mode=native-login&refresh=1', 'GET', send, opts)
    expect(send).toHaveBeenCalledTimes(8)
  })

  it('fails a rejected refresh explicitly and keeps passive quota reads best-effort', async () => {
    resetQuotaNetworkRefreshThrottle()
    await expect(refreshNativeAgentNetworkBeforeProbe('/v1/provider-quotas', 'GET',
      async () => ({ ok: false, status: 500 }))).resolves.toBeUndefined()
    await expect(refreshNativeAgentNetworkBeforeProbe('/v1/harnesses/claude-code/test', 'POST',
      async () => ({ ok: false, status: 500 }))).rejects.toThrow('could not be refreshed')
    await expect(refreshNativeAgentNetworkBeforeProbe('/v1/harnesses/claude-code/test', 'POST',
      async () => ({ ok: false, status: 404 }))).resolves.toBeUndefined()
  })
})
