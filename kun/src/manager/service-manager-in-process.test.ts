import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AttachmentsCapabilityConfig } from '../contracts/capabilities.js'
import { createThreadRecord } from '../domain/thread.js'
import { makeAssistantTextItem } from '../domain/item.js'
import { AtomicJsonFile } from '../extensions/atomic-json.js'
import { withManagerDataMutex } from './data-mutex.js'
import { requestManagerJson } from './manager-client-support.js'
import {
  decodeBinaryAttachmentBuffer,
  encodeBinaryAttachmentFrame,
  resolveInProcessManager
} from './in-process-manager-transport.js'
import type { ServiceManagerConnection } from './manager-client.js'
import { callManagerStore } from './remote-data-store-request.js'
import { ManagerRemoteAttachmentStore } from './remote-data-stores.js'
import { startServiceManager } from './service-manager-startup.js'
import { ATTACHMENT_BINARY_CAPABILITY } from './service-manager-router-attachments.js'
import { runWithTurnMutationFence } from './turn-mutation-context.js'
import { ServiceManagerHttpError } from './usage-errors.js'

const roots: string[] = []
const attachmentConfig = AttachmentsCapabilityConfig.parse({})

afterEach(async () => {
  vi.restoreAllMocks()
  delete process.env.KUN_MANAGER_BASE_URL
  delete process.env.KUN_MANAGER_TOKEN
  delete process.env.KUN_MANAGER_DATA_DIR
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('phase 2 in-process transport and binary attachment framing', () => {
  it('encodes and decodes binary attachment frames without corrupting raw bytes', () => {
    const payload = Buffer.from([0x00, 0x01, 0x89, 0x50, 0x4e, 0x47, 0xff, 0xfe])
    const frame = encodeBinaryAttachmentFrame({ name: 'sample.png', size: payload.byteLength }, payload)
    const decoded = decodeBinaryAttachmentBuffer(frame)
    expect(decoded.meta).toEqual({ name: 'sample.png', size: payload.byteLength })
    expect(Buffer.compare(decoded.data, payload)).toBe(0)
    expect(() => decodeBinaryAttachmentBuffer(Buffer.alloc(2))).toThrow(/truncated/u)
    expect(() => decodeBinaryAttachmentBuffer(frame.subarray(0, 6))).toThrow(/invalid/u)
  })

  it('dispatches stores, attachments, fenced atomic JSON, leases and heartbeats in-process without fetch', async () => {
    const root = await mkdtemp(join(tmpdir(), 'kun-in-process-'))
    roots.push(root)
    const dataDir = join(root, 'data')
    const manager = await startServiceManager({
      controlDir: join(root, 'control'),
      dataDir,
      settingsPath: join(root, 'settings.json'),
      managerToken: 'token-secret-123',
      instanceId: 'mgr-inproc-1',
      startedAt: new Date().toISOString()
    })
    const unregister = manager.registerInProcessTransport!()
    const connection: ServiceManagerConnection = { discovery: manager.discovery }
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
      throw new Error('fetch must not be called on the in-process transport')
    })
    try {
      expect(resolveInProcessManager({
        ...manager.discovery,
        managerToken: 'wrong-token'
      })).toBeNull()
      const endpoint = resolveInProcessManager(manager.discovery)!
      expect(endpoint).not.toBeNull()

      manager.state.register({
        flavor: 'production',
        instanceId: 'rt-1',
        pid: process.pid,
        startedAt: new Date().toISOString(),
        host: '127.0.0.1',
        port: 18900,
        baseUrl: 'http://127.0.0.1:18900',
        runtimeToken: 'rt-token'
      })
      expect(await endpoint.heartbeat('production', 'rt-1')).toBe(true)

      const thread = createThreadRecord({ id: 'thread_inproc', title: 'direct', workspace: '/tmp', model: 'test' })
      await callManagerStore(connection, 'thread', 'upsert', { thread })
      const lease = manager.state.acquireLease({
        threadId: thread.id,
        turnId: 'turn_1',
        ownerFlavor: 'production',
        ownerInstanceId: 'rt-1'
      })
      const item = makeAssistantTextItem({ id: 'item_1', threadId: thread.id, turnId: 'turn_1', text: 'ok', status: 'completed' })
      await runWithTurnMutationFence(lease, () =>
        callManagerStore(connection, 'session', 'appendItem', { threadId: thread.id, item })
      )
      await expect(
        runWithTurnMutationFence({ ...lease, fencingToken: lease.fencingToken + 99 }, () =>
          callManagerStore(connection, 'session', 'appendItem', { threadId: thread.id, item })
        )
      ).rejects.toMatchObject({ status: 409, code: 'stale_turn_fence' } satisfies Partial<ServiceManagerHttpError>)

      const pngBytes = Buffer.from([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
        0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
        0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
        0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde
      ])
      const attachments = new ManagerRemoteAttachmentStore(connection, attachmentConfig)
      const created = await attachments.create({
        name: 'pixel.png',
        mimeType: 'image/png',
        threadId: thread.id,
        data: pngBytes
      })
      const resolved = await attachments.resolveContent(created.id, { threadId: thread.id })
      expect(Buffer.compare(resolved.data, pngBytes)).toBe(0)

      // Atomic JSON reads skip fetch and clone cached objects before returning.
      process.env.KUN_MANAGER_BASE_URL = manager.discovery.baseUrl
      process.env.KUN_MANAGER_TOKEN = manager.discovery.managerToken
      process.env.KUN_MANAGER_DATA_DIR = manager.discovery.dataDir
      const atomicFile = new AtomicJsonFile<{ items: string[] }>(
        join(dataDir, 'sample.json'),
        (value) => value as { items: string[] }
      )
      expect(await atomicFile.read(() => ({ items: [] }))).toEqual({ items: [] })
      await expect(requestManagerJson(connection, `/v1/leases/threads/${thread.id}`, {}))
        .resolves.toMatchObject({ lease: { fencingToken: lease.fencingToken } })
      const identity = {
        baseUrl: manager.discovery.baseUrl, token: manager.discovery.managerToken,
        flavor: 'production' as const, instanceId: 'rt-1'
      }
      const fence = await withManagerDataMutex('test-doc', async (context) => {
        await context.assertCurrent()
        await context.withCommit(() => atomicFile.write({ items: ['one'] }))
        await atomicFile.update(() => ({ items: [] }), (current) => ({ items: [...current.items, 'two'] }))
        return context.fence!
      }, identity)
      await expect(atomicFile.write({ items: ['stale'] }, { fence })).rejects.toMatchObject({
        details: { status: 409, detail: expect.stringContaining('resource_fence_stale') }
      })
      expect(await atomicFile.read(() => ({ items: [] }))).toEqual({ items: ['one', 'two'] })
      await withManagerDataMutex('test-doc', () => atomicFile.delete(), identity)
      expect(await atomicFile.read(() => ({ items: [] }))).toEqual({ items: [] })
      const unauthorized = await endpoint.dispatchDataRequest!(new Request(`${identity.baseUrl}/v1/leases/threads/${thread.id}`))
      expect(unauthorized.status).toBe(401)
      expect(fetchSpy).not.toHaveBeenCalled()

      unregister()
      expect(resolveInProcessManager(manager.discovery)).toBeNull()
    } finally {
      unregister()
      await manager.close()
    }
  })

  it('transfers raw binary attachments over HTTP without base64 when attachment-binary-v1 is advertised', async () => {
    const root = await mkdtemp(join(tmpdir(), 'kun-binary-http-'))
    roots.push(root)
    const manager = await startServiceManager({
      controlDir: join(root, 'control'),
      dataDir: join(root, 'data'),
      settingsPath: join(root, 'settings.json'),
      managerToken: 'token-http-123',
      instanceId: 'mgr-http-1',
      startedAt: new Date().toISOString()
    })
    try {
      expect(manager.discovery.capabilities).toContain(ATTACHMENT_BINARY_CAPABILITY)
      const fetchSpy = vi.spyOn(globalThis, 'fetch')
      const attachments = new ManagerRemoteAttachmentStore({ discovery: manager.discovery }, attachmentConfig)
      const raw = Buffer.from('hello raw binary attachment \x00\xff', 'binary')
      const created = await attachments.create({
        name: 'note.txt',
        mimeType: 'text/plain',
        workspace: '/tmp',
        data: raw
      })
      const loaded = await attachments.resolveContent(created.id, { workspace: '/tmp' })
      expect(Buffer.compare(loaded.data, raw)).toBe(0)
      expect(fetchSpy.mock.calls.map(([url]) => String(url))).toEqual([
        `${manager.discovery.baseUrl}/v1/data/attachment-binary/create`,
        `${manager.discovery.baseUrl}/v1/data/attachment-binary/resolve-content`
      ])
    } finally {
      await manager.close()
    }
  })
})
