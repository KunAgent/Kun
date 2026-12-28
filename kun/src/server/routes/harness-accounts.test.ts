import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createHarnessComposition } from '../../harness/harness-runtime.js'
import { ExtensionCredentialStore } from '../../services/extension-credential-store.js'
import { emptyDocument, ModelConnectionRegistry, StoredProfileSchema } from '../../services/model-connection-registry-core.js'
import { AgentSdkModelProbe } from '../../harness/agent-sdk-model-probe.js'
import * as native from '../../services/native-provider-model-catalog.js'
import { resolveCursorTurnCredentials, type CursorSdkRuntimeDeps } from '../../runtime/cursor/cursor-sdk-runtime-support.js'
import type { ThreadRecord } from '../../contracts/threads.js'
import type { Turn } from '../../contracts/turns.js'
import { buildRouter } from './index.js'
import type { ServerRuntime } from './server-runtime.js'

const roots: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'kun-agent-accounts-'))
  roots.push(dir)
  const credentials = new ExtensionCredentialStore({ dataDir: dir, profileId: 'test' })
  const registry = new ModelConnectionRegistry({ dataDir: dir, credentials })
  const store = registry.harnessAccounts
  const router = buildRouter({ runtimeToken: 'test', insecure: false, modelConnections: registry, harnessAccounts: store } as ServerRuntime)
  const call = async (path: string, method = 'GET', data?: object, token = 'test') => {
    const req = new Request(`http://localhost/v1/${path}`, { method, headers: { authorization: `Bearer ${token}` },
      ...(data ? { body: JSON.stringify(data) } : {}) })
    const match = router.match(method, new URL(req.url).pathname)!
    const response = await match.handler(req, { params: match.params })
    const text = response instanceof Response ? await response.text() : response.body
    return { status: response.status, data: JSON.parse(text), text }
  }
  return { dir, credentials, registry, store, call }
}

it('keeps account CRUD and SDK model discovery out of the provider API, including with zero providers', async () => {
  const { call, registry, store } = await fixture()
  await registry.initialize()
  const cursor = 'harnesses/cursor/accounts', claude = 'harnesses/claude-code/accounts'
  expect((await call(cursor, 'GET', undefined, 'wrong')).status).toBe(401)
  const created = await call(cursor, 'POST', { expectedRevision: 0, name: 'Design', credential: 'test-cursor-key' })
  expect(created.status).toBe(201)
  expect(created.text).not.toContain('test-cursor-key')
  const id: string = created.data.createdId
  const line = `${cursor}/${id}`
  const revision = () => store.snapshot().then((s) => s.revision)
  expect((await call('model-connections')).data.providers).toEqual([])
  expect((await call(claude)).data.accounts).toEqual([])
  expect((await call(`${claude}/${id}`, 'PATCH', { name: 'other', expectedRevision: await revision() })).status).toBe(404)
  expect((await call(line, 'PATCH', { name: 'outdated', expectedRevision: 0 })).status).toBe(409)
  expect((await call(line, 'PATCH', { name: 'Work', expectedRevision: await revision() })).data.accounts[0].name).toBe('Work')
  const before = (await store.materialize()).providers.get(id)!
  expect(before.accountId).toBeTruthy()
  expect(created.data.accounts[0].accountId).toBe(before.accountId)
  const rotated = await call(line, 'PATCH', { credential: 'rotated-cursor-key', expectedRevision: await revision() })
  expect(rotated.status).toBe(200)
  expect(rotated.data.accounts[0].accountId).not.toBe(before.accountId)
  // A stale SDK configuration must not pick up another identity's live secret.
  expect(await store.resolveApiKey(before.credentialSourceId!, before.accountId)).toBeNull()
  expect(await store.resolveApiKey(before.credentialSourceId!, rotated.data.accounts[0].accountId))
    .toEqual({ apiKey: 'rotated-cursor-key' })
  const discovery = vi.spyOn(native, 'discoverCursorSdkModels').mockResolvedValue({
    models: ['cursor-model'], source: 'provider', lastAttemptStatus: 'success', modelProfiles: {} })
  expect((await call(`${line}/models?expected_revision=${await revision()}`, 'POST')).data.accounts[0].models).toEqual(['auto', 'cursor-model'])
  expect(discovery).toHaveBeenCalledWith(expect.objectContaining({ apiKey: 'rotated-cursor-key' }))
  discovery.mockRejectedValue(new Error('upstream rejected rotated-cursor-key'))
  const failed = await call(`${line}/models?expected_revision=${await revision()}`, 'POST')
  expect(failed.status).toBe(503)
  expect(failed.text).not.toContain('rotated-cursor-key')
  expect((await call(claude, 'POST', { name: 'Claude', credential: 'wrong-token', expectedRevision: await revision() })).status).toBe(400)
  const token = 'sk-ant-oat01-synthetic-test-token'
  const addedClaude = await call(claude, 'POST', { name: 'Claude', credential: token, expectedRevision: await revision() })
  expect(addedClaude.status).toBe(201)
  const modelInfo = [{ id: 'claude-work-model', reasoningEfforts: ['xhigh', 'max', 'ultracode'] }]
  const listClaude = vi.spyOn(AgentSdkModelProbe.prototype, 'probeAccountCatalog').mockResolvedValue({
    models: ['claude-work-model'], modelInfo })
  const refreshed = await call(`${claude}/${addedClaude.data.createdId}/models?expected_revision=${await revision()}`, 'POST')
  expect(refreshed.data.accounts[0].models).toEqual(['claude-work-model'])
  expect(refreshed.data.accounts[0].modelInfo).toEqual(modelInfo)
  const details = await call(`${claude}/${addedClaude.data.createdId}/models`)
  expect(details.data.accounts[0].modelInfo).toEqual(modelInfo)
  expect(details.data.revision).toBe(refreshed.data.revision)
  expect(listClaude).toHaveBeenCalledWith(expect.objectContaining({ id: 'claude-code' }), token, expect.any(AbortSignal))
  expect((await registry.materialize()).providers.size).toBe(0)
  expect((await call(`${line}?expected_revision=${await revision()}`, 'DELETE')).status).toBe(200)
  expect((await call(cursor)).data.accounts).toEqual([])
  expect((await call(claude)).data.accounts).toHaveLength(1)
})

it('migrates named accounts in place and keeps a queued Cursor turn bound across provider changes and restart', async () => {
  const { dir, credentials, registry } = await fixture()
  const original = emptyDocument()
  const id = 'old-custom-name'
  const credentialRef = await credentials.create({ apiKey: 'private-cursor-test' })
  original.profiles[id] = StoredProfileSchema.parse({ id, accountId: 'existing-billing-id', name: 'Legacy',
    credentialRef, kind: 'cursor-sdk', authType: 'subscription', configured: true, models: ['auto', 'saved-model'],
    selectedModel: 'saved-model', endpointFormat: 'custom_endpoint', useProxy: false })
  original.defaultProviderId = id
  original.defaultModel = 'saved-model'
  const path = join(dir, 'model-connections.v2.json')
  await writeFile(path, JSON.stringify(original))
  const providers = await registry.initialize()
  expect(providers).toMatchObject({ providers: [] })
  expect(providers.defaultProviderId).toBeUndefined()
  const accountRevision = (await registry.harnessAccounts.snapshot()).revision
  const saved = JSON.parse(await readFile(path, 'utf8'))
  expect(saved.profiles[id]).toBeUndefined()
  expect(saved.harnessAccounts.profiles[id]).toMatchObject({ id, credentialRef, accountId: 'existing-billing-id' })
  const actingModelRoute = { providerId: id, accountId: 'existing-billing-id', model: 'saved-model' }
  const thread = { id: 'thread', providerId: id } as ThreadRecord
  const check = async (current: ModelConnectionRegistry) => {
    const accounts = current.harnessAccounts
    const configs = Object.fromEntries((await accounts.materialize()).providers)
    const resolve = (source: string) => accounts.resolveApiKey(source)
    const turn = await resolveCursorTurnCredentials({ thread, turn: { actingModelRoute } as Turn,
      threadId: 'thread', turnId: 'queued', providerId: 'ordinary', deps: { providerConfigs: configs,
        defaultIsCursor: false, defaultApiKey: 'unrelated', resolveCredentialSource: resolve, turns: {} as CursorSdkRuntimeDeps['turns'] } })
    expect(turn).toMatchObject({ apiKey: 'private-cursor-test', actingModelRoute, credentialSourceId: `model-connection:${id}` })
    const harness = createHarnessComposition(() => ({ providers: {}, harnessAccounts: configs, model: 'unrelated', apiKey: '', baseUrl: '', dataDir: dir }),
      { resolveHarnessCredential: resolve })
    const lookup = vi.spyOn(native, 'discoverCursorSdkModels').mockResolvedValue({ models: ['saved-model'], source: 'provider',
      lastAttemptStatus: 'success', modelProfiles: {} })
    expect((await harness.cursorModels.list({ providerId: id, refresh: true }))?.map((m) => m.id)).toEqual(['saved-model'])
    expect(lookup).toHaveBeenCalledWith(expect.objectContaining({ apiKey: 'private-cursor-test' }))
  }
  await check(registry)
  const added = await registry.connect({ expectedRevision: providers.revision, id: 'ordinary', name: 'Ordinary', kind: 'http',
    authType: 'none', baseUrl: 'http://localhost:1234', models: ['provider-only'], probe: false, select: true })
  await check(registry)
  const removal = await registry.previewConfiguration({ expectedRevision: added.revision, operations: [
    { kind: 'set-default-selection' }, { kind: 'remove-connection', connectionId: 'ordinary' }] })
  await registry.commitConfiguration({ expectedRevision: added.revision, previewId: removal.previewId, idempotencyKey: 'remove-ordinary' })
  const restarted = new ModelConnectionRegistry({ dataDir: dir, credentials })
  await restarted.initialize([{ expectedRevision: 0, id, name: 'Stale settings', kind: 'http', authType: 'none', models: ['wrong'],
    baseUrl: 'http://localhost:1234', endpointFormat: 'chat_completions', probe: false, select: true }])
  expect((await restarted.snapshot()).providers).toEqual([])
  expect((await restarted.harnessAccounts.snapshot()).revision).toBe(accountRevision)
  await check(restarted)
})

it('upgrades settings-only Claude credentials while preserving ordinary provider headers and selection', async () => {
  const { dir, credentials } = await fixture()
  const original = emptyDocument()
  const id = 'legacy-claude', source = `settings:provider:${id}`
  original.profiles[id] = StoredProfileSchema.parse({ id, accountId: 'old-account', name: 'Work',
    credentialSourceId: source, kind: 'agent-sdk', authType: 'subscription', models: ['sonnet'],
    selectedModel: 'sonnet', endpointFormat: 'messages', configured: true, useProxy: false })
  original.profiles.local = StoredProfileSchema.parse({ id: 'local', accountId: 'local-user', name: 'Local',
    kind: 'http', authType: 'none', baseUrl: 'http://localhost:1234', models: ['local-model'], selectedModel: 'local-model',
    configured: true, endpointFormat: 'chat_completions', useProxy: false, customHeaders: { 'X-Tenant': 'test-tenant' } })
  Object.assign(original, { defaultProviderId: 'local', defaultModel: 'local-model' })
  await writeFile(join(dir, 'model-connections.v1.json'), JSON.stringify({ ...original, schemaVersion: 1 }))
  const token = 'sk-ant-oat01-legacy-test'
  const lookup = vi.fn(async (key: string) => ({ apiKey: key === source ? token : '' }))
  const registry = new ModelConnectionRegistry({ dataDir: dir, credentials, resolveCredentialSource: lookup })
  const providers = await registry.initialize()
  expect(providers.defaultProviderId).toBe('local')
  expect(providers.providers.map((p) => p.id)).toEqual(['local'])
  expect(await registry.getCustomHeaders('local')).toEqual({ 'X-Tenant': 'test-tenant' })
  expect(await readFile(join(dir, 'model-connections.v2.json'), 'utf8')).not.toContain(token)
  const restarted = new ModelConnectionRegistry({ dataDir: dir, credentials })
  await restarted.initialize()
  expect((await restarted.harnessAccounts.materialize()).providers.get(id)?.credentialSourceId).toBe(`model-connection:${id}`)
  expect(await restarted.harnessAccounts.resolveApiKey(`model-connection:${id}`)).toEqual({ apiKey: token })
  expect(await restarted.resolveApiKey(`model-connection:${id}`)).toBeNull()
})
