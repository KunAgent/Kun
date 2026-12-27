import type { Server } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ExtensionCredentialStore } from './extension-credential-store.js'
import { ModelConnectionRegistry } from './model-connection-registry.js'
import { ModelConnectionOAuthService } from './model-connection-oauth.js'

const roots: string[] = []
beforeEach(() => {
  vi.stubEnv('KUN_MANAGER_BASE_URL', '')
  vi.stubEnv('KUN_MANAGER_TOKEN', '')
  vi.stubEnv('KUN_MANAGER_DATA_DIR', '')
})
afterEach(async () => {
  vi.unstubAllEnvs()
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

function dispatchCallback(
  server: Server,
  input: { method: string; url: string; host?: string }
): Promise<{ status: number; headers: Record<string, string>; body: string }> {
  return new Promise((resolve) => {
    let status = 200
    const headers: Record<string, string> = {}
    const response = {
      writeHead(code: number, nextHeaders?: Record<string, string>) {
        status = code
        for (const [key, value] of Object.entries(nextHeaders ?? {})) {
          headers[key.toLowerCase()] = value
        }
        return response
      },
      end(body = '') {
        resolve({ status, headers, body: String(body) })
      }
    }
    server.emit('request', {
      method: input.method,
      url: input.url,
      headers: input.host !== undefined ? { host: input.host } : {}
    } as never, response as never)
  })
}

function jwt(claims: Record<string, unknown>): string {
  return `x.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.x`
}

describe('ModelConnectionOAuthService', () => {
  it('completes ChatGPT device auth without returning tokens to the caller', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'kun-oauth-'))
    roots.push(dataDir)
    const registry = new ModelConnectionRegistry({
      dataDir,
      credentials: new ExtensionCredentialStore({ dataDir, profileId: 'oauth-test' })
    })
    await registry.initialize()
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ device_auth_id: 'device-1', user_code: 'ABCD', interval: 1 }))
      .mockResolvedValueOnce(Response.json({ authorization_code: 'auth-1', code_verifier: 'verifier-1' }))
      .mockResolvedValueOnce(Response.json({
        access_token: jwt({ chatgpt_account_id: 'account-1', email: 'test@example.com' }),
        refresh_token: 'refresh-secret',
        expires_in: 3600
      }))
    const service = new ModelConnectionOAuthService({ registry, fetch: fetchMock })

    const started = await service.start({ expectedRevision: 0, provider: 'chatgpt' })
    expect(started).toMatchObject({ status: 'pending', userCode: 'ABCD' })
    const completed = await service.status(started.sessionId)

    expect(completed.status).toBe('connected')
    expect(completed.snapshot?.defaultProviderId).toBe('codex')
    expect(JSON.stringify(completed)).not.toContain('refresh-secret')
    expect(JSON.stringify(completed)).not.toContain('access_token')
    service.close()
  })

  it('keeps independent device logins, rotates only the matching subject, and retires old grants', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'kun-oauth-accounts-'))
    roots.push(dataDir)
    const registry = new ModelConnectionRegistry({ dataDir,
      credentials: new ExtensionCredentialStore({ dataDir, profileId: 'oauth-accounts' }) })
    await registry.initialize()
    const fetchMock = vi.fn<typeof fetch>()
    const service = new ModelConnectionOAuthService({ registry, fetch: fetchMock })
    const login = async (account: string, subject: string, token: string) => {
      fetchMock.mockResolvedValueOnce(Response.json({ device_auth_id: 'device', user_code: 'CODE', interval: 1 }))
        .mockResolvedValueOnce(Response.json({ authorization_code: 'auth', code_verifier: 'verifier' }))
        .mockResolvedValueOnce(Response.json({ refresh_token: token, expires_in: 3600,
          access_token: jwt({ chatgpt_account_id: account, sub: subject }) }))
      const session = await service.start({ expectedRevision: (await registry.snapshot()).revision, provider: 'chatgpt' })
      const result = await service.status(session.sessionId)
      expect(result.status).toBe('connected')
      expect(JSON.stringify(result)).not.toContain(subject)
      return result.snapshot!
    }
    try {
      const a = await login('workspace-A', 'user-private-A', 'first-secret')
      const b = await login('workspace-B', 'user-private-B', 'second-secret')
      expect(b.providers).toHaveLength(2)
      expect(b.defaultProviderId).not.toBe(a.defaultProviderId)
      expect(b.defaultAccountId).not.toBe(a.defaultAccountId)
      const c = await login('workspace-B', 'user-private-C', 'third-secret')
      expect(c.providers).toHaveLength(3)
      const renewed = await login('workspace-B', 'user-private-B', 'renewed-secret')
      expect(renewed.providers).toHaveLength(3)
      expect(renewed.defaultProviderId).toBe(b.defaultProviderId)
      expect(renewed.defaultAccountId).toBe(b.defaultAccountId)
      const configs = (await registry.materialize()).providers
      const saved = async (id: string) => (await registry.resolveApiKey(configs.get(id)!.credentialSourceId!))?.apiKey
      expect(await saved(a.defaultProviderId!)).toContain('first-secret')
      expect(await saved(b.defaultProviderId!)).toContain('renewed-secret')
      expect(await saved(c.defaultProviderId!)).toContain('third-secret')
      const replaced = await registry.replaceCredential(b.defaultProviderId!, {
        expectedRevision: renewed.revision, credential: 'other-login' })
      expect(replaced.defaultAccountId).not.toBe(b.defaultAccountId)
      expect(replaced.providers.find((p) => p.id === b.defaultProviderId)?.accountId).toBe(replaced.defaultAccountId)
      await registry.delete(a.defaultProviderId!, replaced.revision)
      const rebuilt = await login('workspace-D', 'user-private-D', 'last-secret')
      expect(rebuilt.defaultProviderId).toBe(a.defaultProviderId)
      expect(rebuilt.defaultAccountId).not.toBe(a.defaultAccountId)
    } finally { service.close() }
  })

  it('reconnects an existing ChatGPT profile without allocating a duplicate provider', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'kun-oauth-reconnect-'))
    roots.push(dataDir)
    const registry = new ModelConnectionRegistry({
      dataDir,
      credentials: new ExtensionCredentialStore({ dataDir, profileId: 'oauth-test' })
    })
    const existing = await registry.connectAuthenticated({
      expectedRevision: 0,
      id: 'codex',
      name: 'ChatGPT subscription',
      presetSource: 'codex',
      kind: 'http',
      authType: 'oauth',
      baseUrl: 'https://chatgpt.com/backend-api/codex/responses',
      endpointFormat: 'custom_endpoint',
      credential: JSON.stringify({
        kind: 'codex-oauth',
        accessToken: 'expired-access',
        refreshToken: 'expired-refresh',
        expiresAt: 1,
        accountId: 'account-1'
      }),
      models: ['gpt-5.6-sol'],
      selectedModel: 'gpt-5.6-sol',
      select: true
    })
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ device_auth_id: 'device-2', user_code: 'EFGH', interval: 1 }))
      .mockResolvedValueOnce(Response.json({ authorization_code: 'auth-2', code_verifier: 'verifier-2' }))
      .mockResolvedValueOnce(Response.json({
        access_token: jwt({ chatgpt_account_id: 'account-1', email: 'test@example.com' }),
        refresh_token: 'rotated-refresh-secret',
        expires_in: 3600
      }))
    const service = new ModelConnectionOAuthService({ registry, fetch: fetchMock })

    const started = await service.start({
      expectedRevision: existing.revision,
      provider: 'chatgpt'
    })
    const completed = await service.status(started.sessionId)

    expect(completed.status).toBe('connected')
    expect(completed.snapshot?.providers).toHaveLength(1)
    expect(completed.snapshot?.providers[0]).toMatchObject({
      id: 'codex',
      accountId: 'account:codex'
    })
    expect(JSON.stringify(completed)).not.toContain('rotated-refresh-secret')
    service.close()
  })

  it('rejects an OAuth start against a stale registry revision', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'kun-oauth-conflict-'))
    roots.push(dataDir)
    const registry = new ModelConnectionRegistry({
      dataDir,
      credentials: new ExtensionCredentialStore({ dataDir, profileId: 'oauth-test' })
    })
    await registry.initialize()
    await registry.connect({
      expectedRevision: 0, name: 'API', kind: 'http', authType: 'api-key',
      baseUrl: 'https://example.com/v1', credential: 'secret', models: ['m'],
      selectedModel: 'm', probe: false
    })
    const service = new ModelConnectionOAuthService({ registry })
    await expect(service.start({ expectedRevision: 0, provider: 'chatgpt' }))
      .rejects.toThrow('registry revision changed')
  })

  it('fails closed before OAuth discovery when the selected proxy is invalid', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'kun-oauth-invalid-proxy-'))
    roots.push(dataDir)
    const registry = new ModelConnectionRegistry({
      dataDir,
      credentials: new ExtensionCredentialStore({ dataDir, profileId: 'oauth-test' })
    })
    const snapshot = await registry.initialize([], {
      proxy: { enabled: true, url: 'invalid-proxy' }
    })
    const fetchMock = vi.fn<typeof fetch>()
    const service = new ModelConnectionOAuthService({ registry, fetch: fetchMock })

    await expect(service.start({
      expectedRevision: snapshot.revision,
      provider: 'chatgpt',
      useProxy: true
    })).rejects.toMatchObject({ code: 'provider_proxy_invalid' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('accepts a pasted Grok callback URL and commits the shared GUI catalog without exposing tokens', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'kun-oauth-grok-'))
    roots.push(dataDir)
    const registry = new ModelConnectionRegistry({
      dataDir,
      credentials: new ExtensionCredentialStore({ dataDir, profileId: 'oauth-test' })
    })
    await registry.initialize()
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({
        authorization_endpoint: 'https://auth.x.ai/authorize',
        token_endpoint: 'https://auth.x.ai/oauth/token'
      }))
      .mockResolvedValueOnce(Response.json({
        access_token: jwt({ sub: 'grok-user', email: 'grok@example.com' }),
        refresh_token: 'grok-refresh-secret',
        expires_in: 3600
      }))
    const service = new ModelConnectionOAuthService({ registry, fetch: fetchMock })

    const started = await service.start({ expectedRevision: 0, provider: 'grok' })
    const state = new URL(started.url!).searchParams.get('state')
    expect(state).toBeTruthy()
    const completed = await service.submit(
      started.sessionId,
      `http://127.0.0.1:65535/callback?code=browser-code-secret&state=${state}`
    )

    expect(completed).toMatchObject({
      status: 'connected',
      snapshot: {
        defaultProviderId: 'grok-subscription',
        defaultModel: 'grok-4.5',
        providers: [expect.objectContaining({
          id: 'grok-subscription',
          name: 'Grok 订阅',
          baseUrl: 'https://cli-chat-proxy.grok.com/v1',
          endpointFormat: 'responses',
          models: [
            'grok-4.5',
            'grok-4-1-fast-reasoning',
            'grok-4-1-fast-non-reasoning',
            'grok-code-fast-1'
          ]
        })]
      }
    })
    expect(JSON.stringify(completed)).not.toContain('browser-code-secret')
    expect(JSON.stringify(completed)).not.toContain('grok-refresh-secret')
    service.close()
  })

  it('rejects off-origin Grok OIDC endpoints and requires redirect:error on OAuth fetches', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'kun-oauth-grok-origin-'))
    roots.push(dataDir)
    const registry = new ModelConnectionRegistry({
      dataDir,
      credentials: new ExtensionCredentialStore({ dataDir, profileId: 'oauth-test' })
    })
    await registry.initialize()
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({
        authorization_endpoint: 'https://evil.example/authorize',
        token_endpoint: 'https://auth.x.ai/oauth/token'
      }))
      .mockResolvedValueOnce(Response.json({
        authorization_endpoint: 'https://auth.x.ai/authorize',
        token_endpoint: 'http://auth.x.ai/oauth/token'
      }))
    const service = new ModelConnectionOAuthService({ registry, fetch: fetchMock })

    await expect(service.start({ expectedRevision: 0, provider: 'grok' }))
      .rejects.toThrow('https://auth.x.ai')
    await expect(service.start({ expectedRevision: 0, provider: 'grok' }))
      .rejects.toThrow('https://auth.x.ai')
    expect(fetchMock.mock.calls[0]?.[1]?.redirect).toBe('error')
    service.close()
  })

  it('requires matching state on pasted callback URLs while allowing raw code paste and rejects expired submit', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'kun-oauth-grok-submit-'))
    roots.push(dataDir)
    const registry = new ModelConnectionRegistry({
      dataDir,
      credentials: new ExtensionCredentialStore({ dataDir, profileId: 'oauth-test' })
    })
    await registry.initialize()
    let now = 1_000_000
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({
        authorization_endpoint: 'https://auth.x.ai/authorize',
        token_endpoint: 'https://auth.x.ai/oauth/token'
      }))
      .mockResolvedValueOnce(Response.json({
        access_token: jwt({ sub: 'grok-user' }),
        refresh_token: 'grok-refresh',
        expires_in: 3600
      }))
      .mockResolvedValueOnce(Response.json({
        authorization_endpoint: 'https://auth.x.ai/authorize',
        token_endpoint: 'https://auth.x.ai/oauth/token'
      }))
    const service = new ModelConnectionOAuthService({ registry, fetch: fetchMock, now: () => now })

    const started = await service.start({ expectedRevision: 0, provider: 'grok' })
    await expect(service.submit(started.sessionId, 'http://127.0.0.1:65535/callback?code=abc'))
      .rejects.toThrow('state mismatch')
    await expect(service.submit(started.sessionId, '?code=abc&state=wrong'))
      .rejects.toThrow('state mismatch')
    const rawCompleted = await service.submit(started.sessionId, 'raw-auth-code')
    expect(rawCompleted.status).toBe('connected')

    const second = await service.start({ expectedRevision: rawCompleted.snapshot!.revision, provider: 'grok' })
    now += 11 * 60 * 1000
    await expect(service.submit(second.sessionId, 'raw-code-after-expiry'))
      .rejects.toThrow('expired')

    // Expired/terminal sessions are pruned when starting a new session.
    const thirdFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({
      device_auth_id: 'd1', user_code: 'WXYZ', interval: 1
    }))
    fetchMock.mockImplementationOnce(thirdFetch)
    await service.start({ expectedRevision: rawCompleted.snapshot!.revision, provider: 'chatgpt' })
    await expect(service.status(started.sessionId)).rejects.toThrow('not found')
    await expect(service.status(second.sessionId)).rejects.toThrow('not found')
    service.close()
  })

  it('hardens the Grok loopback callback server and deduplicates concurrent status commits', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'kun-oauth-grok-cb-'))
    roots.push(dataDir)
    const registry = new ModelConnectionRegistry({
      dataDir,
      credentials: new ExtensionCredentialStore({ dataDir, profileId: 'oauth-test' })
    })
    await registry.initialize()
    const connectSpy = vi.spyOn(registry, 'connectAuthenticated')
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({
        authorization_endpoint: 'https://auth.x.ai/authorize',
        token_endpoint: 'https://auth.x.ai/oauth/token'
      }))
      .mockResolvedValueOnce(Response.json({
        access_token: jwt({ sub: 'grok-user', email: 'grok@example.com' }),
        refresh_token: 'grok-refresh-secret',
        expires_in: 3600
      }))
    const service = new ModelConnectionOAuthService({ registry, fetch: fetchMock })
    try {
      const started = await service.start({ expectedRevision: 0, provider: 'grok' })
      const authUrl = new URL(started.url!)
      const redirectUrl = new URL(authUrl.searchParams.get('redirect_uri')!)
      const state = authUrl.searchParams.get('state')!
      const server = (service as unknown as {
        sessions: Map<string, { server?: Server }>
      }).sessions.get(started.sessionId)!.server!

      // Non-GET rejected with 405 and security headers.
      const postResp = await dispatchCallback(server, {
        method: 'POST',
        url: '/callback',
        host: redirectUrl.host
      })
      expect(postResp.status).toBe(405)
      expect(postResp.headers['cache-control']).toBe('no-store')
      expect(postResp.headers['referrer-policy']).toBe('no-referrer')
      expect(postResp.headers['content-security-policy']).toBe("default-src 'none'")

      // DNS-rebinding / mismatched Host header is rejected with 400.
      const badHostResp = await dispatchCallback(server, {
        method: 'GET',
        url: `/callback?code=cb-code&state=${state}`,
        host: `evil.example:${redirectUrl.port}`
      })
      expect(badHostResp.status).toBe(400)

      // Wrong state is rejected without consuming the transaction.
      const badStateResp = await dispatchCallback(server, {
        method: 'GET',
        url: '/callback?code=cb-code&state=wrong-state',
        host: redirectUrl.host
      })
      expect(badStateResp.status).toBe(400)

      // Unknown path returns 404 with security headers.
      const notFoundResp = await dispatchCallback(server, {
        method: 'GET',
        url: '/other',
        host: redirectUrl.host
      })
      expect(notFoundResp.status).toBe(404)
      expect(notFoundResp.headers['cache-control']).toBe('no-store')

      // Valid callback succeeds once and rejects replay with 409.
      const okResp = await dispatchCallback(server, {
        method: 'GET',
        url: `/callback?code=cb-code&state=${state}`,
        host: redirectUrl.host
      })
      expect(okResp.status).toBe(200)
      expect(okResp.headers['cache-control']).toBe('no-store')
      expect(okResp.headers['referrer-policy']).toBe('no-referrer')
      expect(okResp.headers['content-security-policy']).toBe("default-src 'none'")

      const replayResp = await dispatchCallback(server, {
        method: 'GET',
        url: `/callback?code=cb-code&state=${state}`,
        host: redirectUrl.host
      })
      expect(replayResp.status).toBe(409)

      // Concurrent status() calls share a single commit and both see 'connected'.
      const [first, second] = await Promise.all([
        service.status(started.sessionId),
        service.status(started.sessionId)
      ])
      expect(first.status).toBe('connected')
      expect(second.status).toBe('connected')
      expect(connectSpy).toHaveBeenCalledTimes(1)
    } finally {
      service.close()
    }
  })

  it('rejects oversized OAuth JSON responses', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'kun-oauth-oversized-'))
    roots.push(dataDir)
    const registry = new ModelConnectionRegistry({
      dataDir,
      credentials: new ExtensionCredentialStore({ dataDir, profileId: 'oauth-test' })
    })
    await registry.initialize()
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response('x'.repeat(1024 * 1024 + 16), { status: 200 })
    )
    const service = new ModelConnectionOAuthService({ registry, fetch: fetchMock })
    await expect(service.start({ expectedRevision: 0, provider: 'grok' }))
      .rejects.toThrow(/maximum allowed size/i)
    service.close()
  })

  it('finishes failed Grok callback sessions, unlocks submit on exchange errors, and aborts pending Claude sessions on close', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'kun-oauth-lifecycle-'))
    roots.push(dataDir)
    const registry = new ModelConnectionRegistry({
      dataDir,
      credentials: new ExtensionCredentialStore({ dataDir, profileId: 'oauth-test' })
    })
    await registry.initialize()

    const fetchMock = vi.fn<typeof fetch>()
      // 1. Grok callback failure finishes session.
      .mockResolvedValueOnce(Response.json({
        authorization_endpoint: 'https://auth.x.ai/authorize',
        token_endpoint: 'https://auth.x.ai/oauth/token'
      }))
      .mockResolvedValueOnce(new Response('bad grant', { status: 400 }))
      // 2. Grok submit failure resets exchanging lock so user can retry.
      .mockResolvedValueOnce(Response.json({
        authorization_endpoint: 'https://auth.x.ai/authorize',
        token_endpoint: 'https://auth.x.ai/oauth/token'
      }))
      .mockResolvedValueOnce(new Response('invalid_grant', { status: 400 }))
      .mockResolvedValueOnce(Response.json({
        access_token: jwt({ sub: 'grok-retry' }),
        refresh_token: 'grok-refresh-retry',
        expires_in: 3600
      }))

    let resolveLateToken!: (token: string) => void
    let capturedSignal: AbortSignal | undefined
    const claude = {
      status: vi.fn(async () => ({ installed: true, status: 'done' as const, receivedBytes: 0, totalBytes: 0 })),
      install: vi.fn(),
      setupToken: vi.fn((_timeoutMs?: number, signal?: AbortSignal) => {
        capturedSignal = signal
        return new Promise<string>((resolve) => { resolveLateToken = resolve })
      })
    }
    const service = new ModelConnectionOAuthService({ registry, fetch: fetchMock, claude: claude as never })
    try {
      const cbSession = await service.start({ expectedRevision: 0, provider: 'grok' })
      const authUrl = new URL(cbSession.url!)
      const redirectUrl = new URL(authUrl.searchParams.get('redirect_uri')!)
      const state = authUrl.searchParams.get('state')!
      const server = (service as unknown as {
        sessions: Map<string, { server?: Server }>
      }).sessions.get(cbSession.sessionId)!.server!

      const failResp = await dispatchCallback(server, {
        method: 'GET',
        url: `/callback?code=bad-code&state=${state}`,
        host: redirectUrl.host
      })
      expect(failResp.status).toBe(400)
      expect((await service.status(cbSession.sessionId)).status).toBe('failed')

      const submitSession = await service.start({ expectedRevision: 0, provider: 'grok' })
      await expect(service.submit(submitSession.sessionId, 'typo-code')).rejects.toThrow('HTTP 400')
      const retried = await service.submit(submitSession.sessionId, 'good-code')
      expect(retried.status).toBe('connected')

      const claudeSession = await service.start({ expectedRevision: retried.snapshot!.revision, provider: 'claude' })
      expect(capturedSignal?.aborted).toBe(false)
      const internalClaude = (service as unknown as {
        sessions: Map<string, { claudeToken?: string; status: string }>
      }).sessions.get(claudeSession.sessionId)!
      service.close()
      expect(capturedSignal?.aborted).toBe(true)
      expect(internalClaude.status).toBe('cancelled')
      resolveLateToken('sk-ant-oat-late-token')
      await Promise.resolve()
      expect(internalClaude.claudeToken).toBeUndefined()
    } finally {
      service.close()
    }
  })
})
