import { randomUUID } from 'node:crypto'
import { appendFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { InMemoryEventBus } from '../../adapters/in-memory-event-bus.js'
import { InMemorySessionStore } from '../../adapters/in-memory-session-store.js'
import { InMemoryThreadStore } from '../../adapters/in-memory-thread-store.js'
import { HistoryReferenceService } from '../../history/history-reference-service.js'
import { SequentialIdGenerator } from '../../ports/id-generator.js'
import { delegatedCredentialIdentity } from '../../runtime/delegated-session-binding.js'
import { RuntimeEventRecorder } from '../../services/runtime-event-recorder.js'
import { ThreadService } from '../../services/thread-service.js'
import { Router } from '../router.js'
import type { JsonResponse } from '../response.js'
import type { ServerRuntime } from './server-runtime.js'
import { registerAgentHistoryRoutes } from './register-agent-history-routes.js'

const roots: string[] = []
afterEach(async () => {
  vi.unstubAllEnvs()
  await Promise.all(roots.splice(0).map(path => rm(path, { recursive: true, force: true })))
})

async function fixture(provider: 'codex' | 'claude-code') {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'kun-cli-handoff-')))
  roots.push(root)
  for (const key of ['KUN_RUNTIME_PROVIDER_KIND', 'KUN_CLAUDE_BINARY', 'KUN_CODEX_BINARY', 'OPENAI_API_KEY', 'OPENAI_BASE_URL', 'CODEX_API_KEY', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR',
    'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY',
    'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN']) vi.stubEnv(key, undefined)
  vi.stubEnv('HOME', root); vi.stubEnv('USERPROFILE', root)
  expect(homedir()).toBe(root)
  const workspace = join(root, 'project with spaces')
  const codex = provider === 'codex'
  const sessionId = randomUUID()
  const directory = codex ? join(root, '.codex', 'sessions', '2026') : join(root, '.claude', 'projects', 'project')
  await mkdir(workspace); await mkdir(directory, { recursive: true })
  const path = join(directory, codex ? `rollout-test-${sessionId}.jsonl` : `${sessionId}.jsonl`)
  const nowIso = () => new Date().toISOString()
  const lines = codex ? [
    { type: 'session_meta', payload: { id: sessionId, cwd: workspace, timestamp: nowIso() } },
    { type: 'event_msg', payload: { type: 'task_started', turn_id: 'one' } },
    { type: 'turn_context', payload: { turn_id: 'one', cwd: workspace } },
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Test question' }] } },
    { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Private answer' }] } },
    { type: 'event_msg', payload: { type: 'task_complete', turn_id: 'one' } }
  ] : [
    { type: 'user', sessionId, cwd: workspace, uuid: 'u', parentUuid: null, message: { role: 'user', content: 'Test question' } },
    { type: 'assistant', sessionId, cwd: workspace, uuid: 'a', parentUuid: 'u', message: { role: 'assistant',
      content: [{ type: 'text', text: 'Private answer' }], stop_reason: 'end_turn' } }
  ]
  const text = lines.map(line => JSON.stringify({ timestamp: nowIso(), ...line })).join('\n') + '\n'
  await writeFile(path, text)
  const threadStore = new InMemoryThreadStore(), sessionStore = new InMemorySessionStore(), eventBus = new InMemoryEventBus()
  const threadService = new ThreadService({ threadStore, sessionStore, ids: new SequentialIdGenerator(), nowIso,
    events: new RuntimeEventRecorder({ eventBus, sessionStore, allocateSeq: id => eventBus.allocateSeq(id), nowIso }) })
  const history = new HistoryReferenceService({ dataDir: join(root, 'data'), threadService, threadStore,
    enabled: () => true, enabledFor: id => id === provider, defaultModel: () => { throw new Error('Never inherit a gateway account') } })
  const thread = { id: 'old', harnessId: provider, workspace, relation: 'primary', status: 'idle',
    turns: [{ id: 't', status: 'completed', harnessId: provider, credentialMode: 'native-login' }] }
  const binding = { threadId: 'old', workspace, providerKind: codex ? 'codex-app-server' : 'agent-sdk',
    credentialIdentity: delegatedCredentialIdentity({ providerId: codex ? 'native-login:codex' : 'default' }),
    providerId: codex ? 'codex' : 'default', generation: 1, continuationMode: 'native', nativeSessionId: sessionId, lastCommittedTurnId: 't' }
  const peek = vi.fn().mockResolvedValue(binding)
  const profile = { harnessId: provider, credentialMode: 'native-login', readiness: { usable: true, authentication: 'verified', checkedAt: nowIso() },
    expiresAt: new Date(Date.now() + 60_000).toISOString() }
  const readyProfiles = vi.fn().mockResolvedValue([profile])
  const configurationSignature = vi.fn().mockReturnValue('profile-private')
  const router = new Router()
  registerAgentHistoryRoutes(router, { runtimeToken: 'local', agentHistory: { peek }, historyReferences: history,
    threadService: { getMetadata: async () => thread }, harnesses: {
      catalog: { get: () => ({ builtin: true, transport: codex ? 'codex-app-server' : 'agent-sdk' }) },
      readiness: { configurationSignature, readyProfiles }
    } } as unknown as ServerRuntime)
  const post = async (action: string, input: unknown) => {
    const url = `/v1/agent-history/${action}`
    const request = new Request(`http://localhost${url}`, { method: 'POST', body: JSON.stringify(input), headers: {
      authorization: 'Bearer local', 'content-type': 'application/json', 'x-kun-remote-address': '127.0.0.1'
    } })
    const response = await router.match('POST', url)!.handler(request, { params: {} }) as JsonResponse
    return { status: response.status, data: JSON.parse(response.body) }
  }
  const discover = () => post('discover', { source: provider, workspace })
  return { post, discover, path, workspace, text, thread, binding, peek, sessionId, readyProfiles, configurationSignature, history, threadService }
}

it.each(['codex', 'claude-code'] as const)('branches a real %s JSONL prefix without binding, sending or inheriting credentials', async provider => {
  const f = await fixture(provider)
  const result = await f.discover()
  expect(result.data.sessions).toHaveLength(1)
  const [row] = result.data.sessions
  expect(row).toMatchObject({ sessionId: f.sessionId, workspace: f.workspace, harnessId: provider, canResume: false })
  expect(JSON.stringify(row)).not.toMatch(/profile-private|Private answer|jsonl/)
  const input = { nativeKey: row.nativeKey, workspace: f.workspace }
  expect((await f.post('continue', { ...input, path: f.path })).status).toBe(400)
  expect((await f.post('continue', { ...input, workspace: tmpdir() })).status).toBe(409)
  const { data, status } = await f.post('continue', input)
  expect(status).toBe(200)
  expect((await f.post('continue', input)).data).toEqual(data)
  const thread = await f.threadService.getMetadata(data.threadId)
  expect(thread).toMatchObject({ workspace: f.workspace, harnessId: provider, turns: [], executionConfig: {
    route: { model: 'default', credentialMode: 'native-login', harnessId: provider } } })
  expect(thread?.providerId).toBeUndefined(); expect(thread?.accountId).toBeUndefined()
  expect(f.peek).not.toHaveBeenCalled()
  expect(await readFile(f.path, 'utf8')).toBe(f.text)
  await appendFile(f.path, '{"type":"later"}\n')
  const page = await f.history.page(thread!.historyRefId!, { threadId: data.threadId })
  expect(page.turns).toHaveLength(1)
  expect(JSON.stringify(page.turns)).toContain('Private answer')
  expect((await f.post('continue', input)).status).toBe(409)
})

it.each(['codex', 'claude-code'] as const)('exposes only a checked %s fork and refuses stale, gateway or alternate identities', async provider => {
  const f = await fixture(provider)
  const input = { threadId: 'old', workspace: f.workspace }
  const { data } = await f.post('terminal', input)
  expect(data).toEqual({ forkOnly: true, harnessId: provider, sessionId: f.sessionId, workspace: f.workspace, revision: expect.stringMatching(/^[a-f0-9]{64}$/) })
  expect((await f.post('terminal', input)).data).toEqual(data)
  f.configurationSignature.mockReturnValue('different-profile')
  expect((await f.post('terminal', input)).data).toEqual({ ...data, revision: expect.not.stringMatching(data.revision) })
  expect((await f.post('terminal', { ...input, workspace: tmpdir() })).status).toBe(409)
  for (const invalid of [{ credentialIdentity: 'other' }, { providerKind: 'acp' }, { nativeSessionId: '--last' }]) {
    f.peek.mockResolvedValueOnce({ ...f.binding, ...invalid })
    // An ACP binding with providerId=default no longer identifies the Claude harness at all.
    expect((await f.post('terminal', input)).status).toBe(invalid.providerKind && provider === 'claude-code' ? 404 : 409)
  }
  f.peek.mockResolvedValueOnce(f.binding).mockResolvedValueOnce({ ...f.binding, generation: 2 })
  expect((await f.post('terminal', input)).status).toBe(409)
  f.thread.turns[0]!.credentialMode = 'kun-gateway'
  expect((await f.post('terminal', input)).status).toBe(409)
  f.thread.status = 'running'
  expect((await f.post('terminal', input)).status).toBe(404)
})

it.each(['codex', 'claude-code'] as const)('rejects mixed workspaces and incomplete %s history in both directions', async provider => {
  const f = await fixture(provider)
  const records = f.text.trim().split('\n').map(line => JSON.parse(line))
  if (provider === 'codex') records.splice(2, 0, { type: 'turn_context', payload: { cwd: tmpdir(), turn_id: 'one' } })
  else records[0].cwd = tmpdir()
  for (const text of [records.map(line => JSON.stringify(line)).join('\n'), f.text.trim().split('\n').slice(0, -1).join('\n')]) {
    await writeFile(f.path, text + '\n')
    const { nativeKey } = (await f.discover()).data.sessions[0]
    expect((await f.post('continue', { nativeKey, workspace: f.workspace })).status).toBe(409)
    expect((await f.post('terminal', { threadId: 'old', workspace: f.workspace })).status).toBe(409)
  }
})

it('does not use a default Claude subscription route as evidence for the local CLI', async () => {
  const f = await fixture('claude-code')
  vi.stubEnv('KUN_RUNTIME_PROVIDER_KIND', 'agent-sdk')
  expect((await f.discover()).data).toEqual({ blocked: 'profile', sessions: [] })
  expect((await f.post('terminal', { threadId: 'old', workspace: f.workspace })).status).toBe(409)
  expect(f.readyProfiles).not.toHaveBeenCalled()
})

it('does not issue an ambiguous Codex fork when the same ID occurs in two rollouts', async () => {
  const f = await fixture('codex')
  await writeFile(f.path.replace('rollout-test-', 'rollout-other-'), f.text)
  expect((await f.post('terminal', { threadId: 'old', workspace: f.workspace })).status).toBe(409)
})

it('fails closed on profile changes, missing login evidence, incomplete turns and restricted environments', async () => {
  const f = await fixture('codex')
  const pick = async () => ({ nativeKey: (await f.discover()).data.sessions[0].nativeKey, workspace: f.workspace })
  const input = await pick()
  f.configurationSignature.mockReturnValue('changed')
  expect((await f.post('continue', input)).status).toBe(409)
  f.readyProfiles.mockResolvedValueOnce([])
  expect((await f.discover()).data).toEqual({ blocked: 'profile', sessions: [] })
  expect((await f.post('discover', { source: 'claude-code', workspace: f.workspace })).data.blocked).toBe('labs')
  await writeFile(f.path, f.text.split('\n').slice(0, -2).join('\n') + '\n')
  expect((await f.post('continue', await pick())).status).toBe(409)
  vi.stubEnv('CODEX_HOME', join(f.workspace, 'different'))
  expect((await f.discover()).data.blocked).toBe('profile')
})
