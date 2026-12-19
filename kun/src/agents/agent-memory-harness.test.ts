import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeUserItem } from '../domain/item.js'
import { CLAUDE_CODE_DEFINITION } from '../harness/providers/claude-code.js'
import { CODEX_DEFINITION } from '../harness/providers/codex.js'
import type { MemoryExtractionHarnessTarget as Target } from '../contracts/agent-memory-extraction.js'
import type { ModelClient, ModelRequest } from '../ports/model-client.js'
import type { SdkQueryInput } from '../runtime/agent-sdk/sdk-protocol.js'
import { createMemoryHarnessClientFactory } from './agent-memory-harness.js'

const mocks = vi.hoisted(() => ({ query: vi.fn(), profile: vi.fn() }))
vi.mock('@anthropic-ai/claude-agent-sdk', () => ({ query: mocks.query }))
vi.mock('../services/native-composer-subscription-quota.js', () => ({ nativeComposerSubscriptionProfile: mocks.profile }))
vi.mock('../harness/claude-code-executable.js', () => ({ claudeCodeSdkExecutable: () => '/fake/claude' }))

const claude: Target = { kind: 'harness', harnessId: 'claude-code', model: 'claude-sonnet-4-6', reasoningEffort: 'high' }
const named = { ...claude, accountId: 'work' }
const codex: Target = { kind: 'harness', harnessId: 'codex', model: 'gpt-5.4', reasoningEffort: 'xhigh', serviceTier: 'priority' }
const denied = 'Memory extraction route unavailable'

function fixture(target: Target) {
  const definition = { ...(target.harnessId === 'codex' ? CODEX_DEFINITION : CLAUDE_CODE_DEFINITION) }
  const profile = { harnessId: target.harnessId, credentialMode: 'native-login', providerId: target.accountId,
    expiresAt: new Date(Date.now() + 60_000).toISOString() }
  const models = [target.model]
  const modelInfo = [{ id: target.model, reasoningEfforts: [target.reasoningEffort], serviceTiers: [{ id: 'priority' }] }]
  const probeAccountCatalog = vi.fn(async () => ({ models, modelInfo }))
  const peekInfo = vi.fn(() => modelInfo)
  const catalog = { get: () => definition, isDisabled: () => false, isProfileEnabled: () => true }
  const account = { id: 'work', kind: 'agent-sdk', enabled: true, configured: true, credentialStatus: 'ready', models }
  const resolveHarnessCredential = vi.fn(async (_source: string): Promise<{ apiKey: string } | null> => ({ apiKey: 'sk-ant-oat01-work' }))
  const input = {
    harnesses: { catalog, readiness: { readyProfiles: async () => [profile] }, probedModels: () => models,
      codexModels: { peekInfo }, agentSdkModels: { peekInfo, probeAccountCatalog } },
    accountSnapshot: async () => ({ providers: [account] }), resolveHarnessCredential,
    options: () => ({ harnessAccounts: { work: { kind: 'agent-sdk', credentialSourceId: 'source', apiKey: 'sk-ant-oat01-other' } } })
  }
  const factory = createMemoryHarnessClientFactory(input as unknown as Parameters<typeof createMemoryHarnessClientFactory>[0])
  const controller = new AbortController()
  return { create: (choice = target) => factory(choice, controller.signal), controller, profile, definition, account,
    catalog, peekInfo, probeAccountCatalog, resolveHarnessCredential }
}

async function run(client: ModelClient, target: Target, extra: Partial<ModelRequest> = {}) {
  const ids = { threadId: 'thread', turnId: 'turn' }
  const chunks = []
  for await (const chunk of client.stream({ ...ids, privateModelUtility: true, model: target.model,
    reasoningEffort: target.reasoningEffort, serviceTier: target.serviceTier, tools: [], stream: true,
    prefix: [], systemPrompt: 'extract', history: [makeUserItem({ ...ids, id: 'data', text: 'private' })],
    abortSignal: new AbortController().signal, ...extra })) chunks.push(chunk)
  return chunks
}

afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks() })

describe('private memory harness', () => {
  it('sends only the exact Codex subscription Responses request without image or function tools', async () => {
    mocks.profile.mockResolvedValue({ configured: true, authType: 'oauth', baseUrl: 'https://chatgpt.com/backend-api/codex',
      apiKey: 'fixture', headers: { 'chatgpt-account-id': 'work' } })
    const http = vi.fn(async (_url: string, _init: RequestInit) => new Response(
      'data: {"type":"response.output_text.delta","delta":"ok"}\n\ndata: {"type":"response.completed","response":{"status":"completed","output":[]}}\n\n',
      { headers: { 'Content-Type': 'text/event-stream' } }))
    vi.stubGlobal('fetch', http)
    const f = fixture(codex)
    f.peekInfo.mockReturnValueOnce([{ id: codex.model, reasoningEfforts: [codex.reasoningEffort], serviceTiers: [{ id: 'fast' }] }])
    const client = await f.create()
    expect(await run(client, codex)).toContainEqual(expect.objectContaining({ kind: 'assistant_text_delta', text: 'ok' }))
    expect(http).toHaveBeenCalledTimes(1)
    const [url, init] = http.mock.calls[0]!
    expect(String(url)).toBe('https://chatgpt.com/backend-api/codex/responses')
    expect(new Headers(init.headers).get('chatgpt-account-id')).toBe('work')
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer fixture')
    const body = JSON.parse(String(init.body))
    expect(body).toMatchObject({ model: codex.model, reasoning: { effort: 'xhigh' }, service_tier: 'priority', store: false })
    expect(body).not.toHaveProperty('tools')
  })

  it.each([claude, named])('isolates the selected SDK login $accountId', async (target) => {
    mocks.query.mockImplementation(async function* () { yield { type: 'result', subtype: 'success', result: 'ok', num_turns: 1 } })
    const f = fixture(target)
    const client = await f.create()
    expect(await run(client, target)).toContainEqual({ kind: 'assistant_text_delta', text: 'ok' })
    const { options, prompt } = mocks.query.mock.calls[0]![0] as SdkQueryInput
    expect(prompt).toBe('private')
    expect(options).toMatchObject({ model: target.model, effort: 'high', thinking: { type: 'adaptive' },
      maxTurns: 1, persistSession: false, settingSources: [], strictMcpConfig: true, tools: [], allowedTools: [] })
    expect(options?.cwd).toContain('kun-memory-')
    expect(options).not.toHaveProperty('resume')
    expect(options).not.toHaveProperty('mcpServers')
    expect(options?.env?.CLAUDE_CODE_OAUTH_TOKEN).toBe(target.accountId ? 'sk-ant-oat01-work' : undefined)
    if (target.accountId) {
      expect(f.peekInfo).not.toHaveBeenCalled()
      expect(f.resolveHarnessCredential).toHaveBeenCalledWith('source')
      expect(f.probeAccountCatalog).toHaveBeenCalledWith(f.definition, 'sk-ant-oat01-work', expect.anything())
    } else expect(f.resolveHarnessCredential).not.toHaveBeenCalled()
    await expect(run(client, target)).rejects.toThrow(denied)
    expect(mocks.query).toHaveBeenCalledTimes(1)
  })

  it('does not substitute direct or ambient credentials for a missing named source', async () => {
    const f = fixture(named)
    f.resolveHarnessCredential.mockResolvedValue(null)
    await expect(f.create()).rejects.toThrow(denied)
    expect(f.probeAccountCatalog).not.toHaveBeenCalled()
    expect(mocks.query).not.toHaveBeenCalled()
  })

  it.each(['expired', 'disabled', 'gateway', 'acp', 'account', 'alias'])('rejects %s before resolving a credential', async (reason) => {
    const f = fixture(named)
    if (reason === 'expired') f.profile.expiresAt = new Date(0).toISOString()
    if (reason === 'disabled') f.catalog.isProfileEnabled = () => false
    if (reason === 'gateway') f.profile.credentialMode = 'kun-gateway'
    if (reason === 'acp') f.definition.transport = 'acp'
    if (reason === 'account') f.account.enabled = false
    if (reason === 'alias') f.definition.derivedFrom = 'claude-code'
    await expect(f.create()).rejects.toThrow(denied)
    expect(f.resolveHarnessCredential).not.toHaveBeenCalled()
  })

  it.each(['agent-sdk', 'acp'] as const)('does not infer Claude credentials from an unrelated %s harness', async transport => {
    const f = fixture(named)
    const harnessId = 'team-agent-2'
    Object.assign(f.definition, { id: harnessId, transport })
    Object.assign(f.profile, { harnessId })
    await expect(f.create(Object.assign({ ...named }, { harnessId }))).rejects.toThrow(denied)
    expect(f.resolveHarnessCredential).not.toHaveBeenCalled()
    expect(f.probeAccountCatalog).not.toHaveBeenCalled()
    expect(mocks.profile).not.toHaveBeenCalled()
    expect(mocks.query).not.toHaveBeenCalled()
  })

  it('does not substitute a system profile for a named login of the same model', async () => {
    const f = fixture(named)
    f.profile.providerId = 'default'
    await expect(f.create()).rejects.toThrow(denied)
    expect(f.resolveHarnessCredential).not.toHaveBeenCalled()
    expect(f.peekInfo).not.toHaveBeenCalled()
  })

  it('rejects unsupported model, tier and effort before reading Codex auth', async () => {
    const f = fixture(codex)
    for (const change of [{ model: 'gpt-other' }, { serviceTier: 'ultrafast' }, { reasoningEffort: 'max' }] as const) {
      await expect(f.create({ ...codex, ...change })).rejects.toThrow(denied)
    }
    expect(mocks.profile).not.toHaveBeenCalled()
  })

  it('blocks tool requests and cancellation before SDK dispatch', async () => {
    const f = fixture(claude)
    const client = await f.create()
    await expect(run(client, claude, { requiredToolName: 'Bash' })).rejects.toThrow(denied)
    f.controller.abort()
    await expect(run(client, claude)).rejects.toThrow(denied)
    expect(mocks.query).not.toHaveBeenCalled()
  })

  it('preserves a safe quota code without exposing SDK output', async () => {
    mocks.query.mockImplementation(async function* () { yield { type: 'result', subtype: 'error', result: 'quota exhausted, secret details' } })
    await expect(run(await fixture(claude).create(), claude)).rejects.toThrow(/^memory_quota_exhausted$/)
  })

  it('does not surface SDK error content', async () => {
    mocks.query.mockImplementation(async function* () { yield { type: 'result', subtype: 'error', result: 'secret' } })
    await expect(run(await fixture(named).create(), named)).rejects.toThrow(new Error(denied))
  })
})
