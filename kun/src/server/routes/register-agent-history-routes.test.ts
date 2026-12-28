import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { expect, it, vi } from 'vitest'
import { Router } from '../router.js'
import type { JsonResponse } from '../response.js'
import { registerHarnessRoutes } from './register-harness-routes.js'
import type { ServerRuntime } from './server-runtime.js'

const workspace = resolve('project')
const threadId = 'thr_test'
const thread = { id: threadId, workspace, status: 'idle', relation: 'primary', harnessId: 'pi', turns: [] }
const completed = { ...thread, turns: [{ id: 'turn1', status: 'completed', harnessId: 'pi' }] }
const binding = { threadId, workspace, providerKind: 'pi-rpc', providerId: 'pi', continuationMode: 'native',
  lastCommittedTurnId: 'turn1', nativeSessionId: '/local/Pi sessions/one.jsonl', credentialIdentity: 'not-for-client' }
function setup() {
  const router = new Router()
  const getMetadata = vi.fn().mockResolvedValue(thread)
  const peek = vi.fn().mockResolvedValue(null)
  const directory = { select: vi.fn().mockReturnValue(true), discover: vi.fn(async () => ({ sessions: [], failed: 0 })) }
  registerHarnessRoutes(router, { runtimeToken: 'local', insecure: true, threadService: { getMetadata },
    agentHistory: { directory, peek } } as unknown as ServerRuntime)
  const post = async (action: string, input: unknown, token = 'local', remote = '127.0.0.1') => {
    const path = `/v1/agent-history/${action}`
    const req = new Request(`http://localhost${path}`, { method: 'POST', body: JSON.stringify(input), headers: {
      authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-kun-remote-address': remote
    } })
    return await router.match('POST', path)!.handler(req, { params: {} }) as JsonResponse
  }
  return { post, directory, peek, getMetadata }
}

it('allows only local, authenticated discovery of named sources, never an arbitrary file or method', async () => {
  const { post, directory } = setup()
  const args = { source: 'acp', workspace }
  expect((await post('discover', args, 'wrong')).status).toBe(401)
  expect((await post('discover', args, 'local', '203.0.113.1')).status).toBe(403)
  for (const bad of [{ ...args, path: '/external' }, { ...args, source: 'constructor' }, { ...args, workspace: '../relative' },
    { ...args, workspace: '' }, { ...args, method: 'session/load' }]) expect((await post('discover', bad)).status).toBe(400)
  expect(directory.discover).not.toHaveBeenCalled()
  expect(JSON.parse((await post('discover', args)).body)).toEqual({ sessions: [], failed: 0 })
  expect(directory.discover).toHaveBeenCalledWith(workspace, expect.anything())
})

it('binds only a listed selection to a fresh idle chat without a prior provider state', async () => {
  const { post, peek, directory, getMetadata } = setup()
  const key = randomUUID(), input = { threadId, key }
  expect((await post('continue', { ...input, sessionId: 'elsewhere' })).status).toBe(400)
  expect((await post('continue', { ...input, key: 'elsewhere' })).status).toBe(400)
  for (const invalid of [{ ...thread, roomContext: {} }, { ...thread, status: 'running' }, { ...thread, additionalWorkspaces: ['other'] },
    { ...thread, executionUnit: {} }, { ...thread, historyRefId: 'external' }, { ...thread, relation: 'task' }]) {
    getMetadata.mockResolvedValueOnce(invalid)
    expect((await post('continue', input)).status).toBe(404)
  }
  getMetadata.mockResolvedValueOnce(completed)
  expect((await post('continue', input)).status).toBe(409)
  peek.mockResolvedValueOnce(binding)
  expect((await post('continue', input)).status).toBe(409)
  expect(directory.select).not.toHaveBeenCalled()
  getMetadata.mockResolvedValue({ ...thread, harnessId: 'cursor-cli' })
  expect(JSON.parse((await post('continue', input)).body)).toEqual({ ok: true })
  expect(directory.select).toHaveBeenCalledWith(key, threadId, workspace, 'cursor-cli')
  directory.select.mockReturnValueOnce(false)
  expect((await post('continue', input)).status).toBe(409)
})

it('returns just the current completed native session, including Pi paths, without exposing the account', async () => {
  const { post, peek, getMetadata } = setup()
  getMetadata.mockResolvedValue(completed)
  for (const changed of [{ lastCommittedTurnId: 'older' }, { continuationMode: 'portable' }, { workspace: '/other' },
    { additionalWorkspaceRoots: ['other'] }, { providerKind: 'agent-sdk' }, { threadId: 'another' }]) {
    peek.mockResolvedValueOnce({ ...binding, ...changed })
    expect((await post('terminal', { threadId })).status).toBe(404)
  }
  peek.mockResolvedValue(binding)
  for (const changed of [{ status: 'failed' }, { imContext: {} }]) {
    getMetadata.mockResolvedValueOnce({ ...completed, turns: [{ ...completed.turns[0], ...changed }] })
    expect((await post('terminal', { threadId })).status).toBe(404)
  }
  expect(JSON.parse((await post('terminal', { threadId })).body)).toEqual({ harnessId: 'pi', workspace, sessionId: binding.nativeSessionId })
})
