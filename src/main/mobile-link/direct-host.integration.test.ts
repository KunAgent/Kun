import { expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import WebSocket from 'ws'
import { DirectApi, RemoteClient, pairDirect, parseDirectPairing, DIRECTORY_LIVE_CAPABILITY, type Frame, type Socket } from '@kun/remote-protocol'
import { remoteFixture } from '../../../kun/src/remote/testing/runtime.test-support'
import { registerRemoteRoutes } from '../../../kun/src/remote/routes'
import { ThreadActivityRegistry } from '../../../kun/src/services/thread-activity-registry'
import { startNodeHttpServer } from '../../../kun/src/server/node-http-server'
import { DirectHost } from './direct-host'
import { emptyDirectSettings, type DirectSettings } from './direct-registry'
import { directOwner, LOCAL_DIRECT_OWNER } from './direct-owner'
import type { LinkDependencies } from './service-dependencies'
import type { MobileLinkScope } from '../../shared/mobile-link-scopes'

const hostId = '11111111-1111-4111-8111-111111111111', phone = '22222222-2222-4222-8222-222222222222'
const socket = (url: string) => { const ws = new WebSocket(url); ws.on('error', () => {}); return ws as unknown as Socket }

async function fixture({ initialOwner = 'owner', scopes = ['personal'], iceServers = [] }: {
  initialOwner?: string; scopes?: MobileLinkScope[]; iceServers?: DirectSettings['iceServers']
} = {}) {
  const root = await mkdtemp(join(tmpdir(), 'kun-direct-test-')), runtime = await remoteFixture()
  const activity = new ThreadActivityRegistry(); runtime.runtime.threadActivity = activity; runtime.h.events.addObserver(activity)
  registerRemoteRoutes(runtime.router, runtime.runtime)
  const server = await startNodeHttpServer({ router: runtime.router, host: '127.0.0.1', port: 0 })
  const baseUrl = 'http://127.0.0.1:' + server.port
  const cloud = vi.fn(async () => { throw Error('CLOUD_MUST_NOT_BE_USED') })
  const terminal = { peerGone: vi.fn(), authorityChanged: vi.fn(), stopAll: async () => {}, descriptors: () => [], capabilities: () => [] }
  const fileBytes = Buffer.from('Attachment boundary fixture'), fileHash = createHash('sha256').update(fileBytes).digest('hex')
  const attachments = vi.fn(async (scope: any, call: any) => {
    let result: unknown
    if (call.method === 'attachment.receive') {
      const response = await scope.api.request('/transfers/' + call.params.transferId + '/content', 'GET', undefined, true)
      expect(Buffer.from(await response.arrayBuffer())).toEqual(fileBytes)
      await scope.api.request('/transfers/' + call.params.transferId + '/received', 'POST')
      result = { attachment: { id: 'fixture-attachment' } }
    } else {
      const transfer = await scope.api.request('/transfers', 'POST', { recipientId: scope.peer, size: fileBytes.length, sha256: fileHash })
      await scope.api.request('/transfers/' + transfer.id + '/content', 'PUT', fileBytes, true)
      result = { transferId: transfer.id, name: 'fixture.txt', mimeType: 'text/plain', size: fileBytes.length, sha256: fileHash }
    }
    return { receipt: { status: 'applied', result } }
  })
  const deps = { name: 'Test computer', platform: 'macos', origin: 'https://cloud.invalid', account: {} as any,
    requireMembership: cloud, identity: async () => ({ id: hostId, credential: 'a'.repeat(64) }), socket: () => { throw Error('CLOUD_MUST_NOT_BE_USED') }, terminal: terminal as any, files: attachments,
    fetch: async (input: any, init: any) => { if (!String(input).startsWith(baseUrl)) return cloud(); return fetch(input, init) },
    lease: async () => ({ baseUrl, runtimeToken: 'token', request: async (path: string, method: string, body?: string) => {
      const response = await fetch(baseUrl + path, { method, body, headers: { Authorization: 'Bearer token', 'Content-Type': 'application/json' } })
      return { ok: response.ok, status: response.status, body: await response.text() }
    } }) } as LinkDependencies
  let owner: string | null = initialOwner
  const stores = new Map<string, DirectSettings>()
  const direct = new DirectHost({ root, owner: () => owner, link: deps, read: async id => structuredClone(stores.get(id) ?? emptyDirectSettings()),
    write: async (id, value) => { stores.set(id, structuredClone(value)) }, validate: input => input as any })
  await direct.configure({ enabled: true, bind: 'loopback', port: 0, addresses: [], iceServers })
  await direct.configure({ enabled: true, bind: 'loopback', port: direct.status().port, addresses: direct.status().localAddresses })
  const pairing = parseDirectPairing((await direct.pair(scopes)).link)
  const profile = await pairDirect(pairing, phone, socket, { name: 'Test phone' })
  const api = new DirectApi(profile, { socket })
  const frames: Frame[] = []
  const client = new RemoteClient({ ticket: () => api.ticket(), renew: signal => api.renew(signal), socket: url => api.open(url), frame: frame => frames.push(frame) })
  client.start(); await vi.waitFor(() => expect(client.online).toBe(true))
  const invoke = (method: string, params: Record<string, unknown> = {}) => client.invoke<any>(hostId, { method, params, requestId: randomUUID(), expiresAt: Date.now() + 30000 })
  return { ...runtime, deps, direct, api, client, profile, pairing, frames, invoke, cloud, terminal, attachments, fileBytes, fileHash, owner: (value: string | null) => { owner = value },
    close: async () => { client.stop(); await direct.endSession(); await runtime.close(); await server.close(); await rm(root, { recursive: true, force: true }) } }
}

it('pairs once, uses real encrypted sockets for catalog/history and pushes, and revokes the live phone without cloud calls', async () => {
  const f = await fixture()
  try {
    await expect(f.api.request('/desktop/ice', 'POST')).rejects.toThrow()
    await expect(pairDirect(f.pairing, 'other-phone', socket)).rejects.toThrow()
    const catalog = await f.invoke('catalog.get')
    expect(catalog.capabilities).toContain(DIRECTORY_LIVE_CAPABILITY)
    const code = await f.code('Private direct session')
    const list = await f.invoke('code.list')
    expect(list.threads.some((row: any) => row.id === code.id)).toBe(true)
    expect((await f.invoke('code.history', { threadId: code.id })).error).toBeUndefined()
    f.client.send({ kind: 'subscribe', dst: hostId, id: randomUUID(), payload: { kind: 'directory', id: 'all', active: true } })
    await vi.waitFor(() => expect(f.frames.some(frame => frame.payload?.kind === 'subscribed')).toBe(true))
    await f.code('Created while subscribed')
    await vi.waitFor(() => expect(f.frames.some(frame => frame.payload?.kind === 'directory_changed')).toBe(true))
    await f.direct.revoke(f.profile.id)
    await vi.waitFor(() => expect(f.client.online).toBe(false))
    expect(f.cloud).not.toHaveBeenCalled()
    expect(f.direct.status().grants).toEqual([])
    expect(f.terminal.authorityChanged).toHaveBeenCalledWith(phone)
  } finally { await f.close() }
}, 20000)

it('runs Code and Work for a guest and isolates its live connection and grants across desktop sign-in', async () => {
  expect(directOwner({ status: 'loading', error: null, user: null })).toBeNull()
  const guest = directOwner({ status: 'anonymous', error: null, user: null })
  expect(guest).toBe(LOCAL_DIRECT_OWNER)
  const iceServers = [{ urls: 'turns:turn.example.org:5349', username: 'test-phone', credential: 'test-only' }]
  const f = await fixture({ initialOwner: guest!, scopes: ['personal', 'desktop.view'], iceServers })
  try {
    await expect(f.direct.pair(['personal'], true)).rejects.toThrow('LOGIN_REQUIRED')
    const code = await f.code('Guest code')
    const work = await f.h.threads.create({ workspace: f.root, title: 'Guest work', model: 'fake', agentSurface: 'write', mode: 'agent' })
    expect((await f.invoke('code.list')).threads.map((thread: { id: string }) => thread.id)).toContain(code.id)
    const { spaces } = await f.invoke('work.spaces.list')
    const { threads } = await f.invoke('work.sessions.list', { spaceId: spaces[0].id })
    expect(threads.map((thread: { id: string }) => thread.id)).toContain(work.id)
    const created = await f.invoke('code.create', { projectId: spaces[0].id, title: 'Paired phone draft', surface: 'work' })
    expect(created.thread ?? created.receipt?.result?.thread).toMatchObject({ agentSurface: 'write' })
    expect(await f.api.request('/desktop/ice', 'POST')).toMatchObject({ schemaVersion: 1, iceServers })
    const account = directOwner({ status: 'authenticated', error: null, user: { id: 'account', name: '', email: '', avatarUrl: null } })
    f.owner(account)
    await f.direct.endSession(); await f.direct.restore()
    await vi.waitFor(() => expect(f.client.online).toBe(false))
    expect(f.direct.status()).toMatchObject({ ready: true, running: false, grants: [] })
    f.owner(guest)
    await f.direct.endSession(); await f.direct.restore()
    expect(f.direct.status()).toMatchObject({ running: true, grants: [{ id: f.profile.id }] })
    expect(f.cloud).not.toHaveBeenCalled()
  } finally { await f.close() }
}, 20000)

it('upload chunks survive a socket replacement and remain private to the paired phone', async () => {
  const f = await fixture()
  try {
    const bytes = new Uint8Array(200000).fill(37), sha256 = createHash('sha256').update(bytes).digest('hex')
    const created = await f.api.request('/transfers', 'POST', { recipientId: hostId, size: bytes.length, sha256 })
    await f.api.request('/transfers/' + created.id + '/chunk', 'PUT', { offset: 0, data: Buffer.from(bytes.subarray(0, 65536)).toString('base64') })
    f.client.reconnect()
    await vi.waitFor(() => expect(f.client.online).toBe(true))
    expect((await f.api.request('/transfers/' + created.id)).offset).toBe(65536)
    await f.api.request('/transfers/' + created.id + '/content', 'PUT', bytes, true)
    expect((await f.api.request('/transfers/' + created.id)).complete).toBe(true)
    await expect(f.api.request('/transfers/' + created.id + '/chunk', 'POST', { offset: 0 })).rejects.toThrow('INVALID_TRANSFER')
    expect(f.cloud).not.toHaveBeenCalled()
  } finally { await f.close() }
}, 20000)

it('tries the next configured address when the first connection is refused', async () => {
  const f = await fixture()
  try {
    f.client.stop()
    const api = new DirectApi({ ...f.profile, addresses: ['http://127.0.0.1:1', ...f.profile.addresses] }, { socket })
    const client = new RemoteClient({ ticket: () => api.ticket(), renew: () => api.renew(), socket: url => api.open(url) })
    try {
      client.start(); await vi.waitFor(() => expect(client.online).toBe(true), { timeout: 8000 })
      const result = await client.invoke<any>(hostId, { method: 'catalog.get', params: {}, requestId: randomUUID(), expiresAt: Date.now() + 30000 })
      expect(result.capabilities).toBeDefined()
    } finally { client.stop() }
  } finally { await f.close() }
}, 20000)

it('transfers upload and download bytes through the existing attachment dispatcher without using a cloud API', async () => {
  const f = await fixture()
  try {
    const transfer = await f.api.request('/transfers', 'POST', { recipientId: hostId, size: f.fileBytes.length, sha256: f.fileHash })
    await f.api.request('/transfers/' + transfer.id + '/content', 'PUT', f.fileBytes, true)
    const uploaded = await f.invoke('attachment.receive', { transferId: transfer.id, name: 'fixture.txt', mimeType: 'text/plain', size: f.fileBytes.length, sha256: f.fileHash })
    expect(uploaded.receipt.result.attachment.id).toBe('fixture-attachment')
    const exported = await f.invoke('attachment.export', { attachmentId: 'fixture-attachment', threadId: 'thread' })
    const content = await f.api.request<Response>('/transfers/' + exported.receipt.result.transferId + '/content', 'GET', undefined, true)
    expect(Buffer.from(await content.arrayBuffer())).toEqual(f.fileBytes)
    expect(f.attachments).toHaveBeenCalledTimes(2); expect(f.cloud).not.toHaveBeenCalled()
  } finally { await f.close() }
}, 20000)
it('acknowledges self-revocation only after the grant is removed and fences queued work on an account switch', async () => {
  const f = await fixture()
  try {
    expect(await f.api.request('/grants/' + f.profile.id, 'DELETE')).toEqual({ ok: true })
    expect(f.direct.status().grants).toEqual([])
    const configuration = f.direct.configure({ enabled: true, bind: 'loopback', port: 0, addresses: [] })
    f.owner('other')
    await expect(configuration).rejects.toThrow('ACCOUNT_CHANGED')
    expect(f.direct.status()).toMatchObject({ ready: false, grants: [], addresses: [] })
  } finally { await f.close() }
}, 20000)

// Optional cross-repository integration: run with a locally compiled Kunserve fixture.
it.skipIf(!process.env.KUN_BRIDGE_FIXTURE)('pairs, invokes and revokes over the compiled Kun bridge without phone login', async () => {
  const { phoneWorker } = await import(/* @vite-ignore */ process.env.KUN_BRIDGE_FIXTURE!)
  const owner = '83a5b9d1-8f3a-4b98-8b61-6ed9f8af7689'
  const mf = phoneWorker(owner, () => true)
  const f = await fixture({ initialOwner: owner })
  const base = await mf.ready
  const connect = (url: string, headers = {}) => {
    const ws = new WebSocket(new URL(new URL(url).pathname, base), { headers })
    ws.on('error', () => {})
    return ws as unknown as Socket
  }
  let remote: RemoteClient | undefined
  try {
    f.deps.origin = 'https://api-kun-server.com'
    f.deps.socket = connect
    f.deps.requireMembership = vi.fn(async () => {})
    f.deps.account.accessToken = async () => 'member-token'
    const { link } = await f.direct.pair(['personal'], true)
    expect(link).not.toContain('member-token')
    const code = parseDirectPairing(link)
    expect(code.addresses).toHaveLength(1)
    const profile = await pairDirect(code, 'remote-phone', connect)
    const api = new DirectApi(profile, { socket: connect })
    const client = remote = new RemoteClient({ ticket: () => api.ticket(), renew: signal => api.renew(signal), socket: url => api.open(url), frame: () => {} })
    client.start()
    await vi.waitFor(() => expect(client.online).toBe(true), { timeout: 5000 })
    const catalog = await client.invoke<any>(hostId, { method: 'catalog.get', params: {}, requestId: randomUUID(), expiresAt: Date.now() + 30000 })
    expect(catalog.capabilities).toContain(DIRECTORY_LIVE_CAPABILITY)
    await f.direct.revoke(profile.id)
    await vi.waitFor(() => expect(client.online).toBe(false))
    expect(f.direct.status().bridgeOnline).toBe(false)
    expect(f.client.online).toBe(true)
  } finally { remote?.stop(); await f.close(); await mf.dispose() }
}, 30000)
