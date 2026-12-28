import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { artifactId } from '../artifacts/artifact-summary.js'
import { AttentionSnapshotSchema } from '../contracts/quota-coordination.js'
import type { TaskWorkspaceRecord } from '../contracts/task-workspace.js'
import type { JsonResponse } from '../server/response.js'
import { Router } from '../server/router.js'
import { registerQuotaCoordination } from '../server/routes/quota-coordination.js'
import type { ServerRuntime } from '../server/routes/server-runtime.js'
import { MergeAttention } from './merge-attention.js'

let dataDir: string
beforeEach(async () => { dataDir = await mkdtemp(join(tmpdir(), 'kun-merge-attention-')) })
afterEach(async () => { await rm(dataDir, { recursive: true, force: true }) })

function workspace(id: string, overrides: Partial<TaskWorkspaceRecord> = {}): TaskWorkspaceRecord {
  return { isolation: 'worktree', state: 'captured', ownerThreadId: 'parent', workspaceId: id,
    baseRevision: '1'.repeat(40), headRevision: '1'.repeat(40), patchArtifactId: artifactId('example'),
    changedFiles: ['private.ts'], ...overrides } as TaskWorkspaceRecord
}

function bridge(records: TaskWorkspaceRecord[]) {
  const router = new Router()
  registerQuotaCoordination(router, { runtimeToken: 'fixture', info: () => ({ dataDir }),
    taskWorkspaces: { list: () => records }, approvalGate: { pending: () => [{ threadId: 'parent' }] },
    userInputGate: { pending: () => [] }
  } as unknown as ServerRuntime)
  return async (body?: object, address = '127.0.0.1') => {
    const path = body ? '/v1/attention/merges' : '/v1/attention'
    const method = body ? 'POST' : 'GET'
    const request = new Request(`http://localhost${path}`, { method, body: body && JSON.stringify(body),
      headers: { authorization: 'Bearer fixture', 'content-type': 'application/json', 'x-kun-remote-address': address } })
    return await router.match(method, path)!.handler(request, { params: {} }) as JsonResponse
  }
}

it('ignores known empty patches, not commit-only, conflict or legacy artifact-only records', async () => {
  const empty = { changedFiles: [], patchArtifactId: artifactId('') }
  const entries = [workspace('empty', empty), workspace('old', { changedFiles: [] }),
    workspace('commit', { ...empty, headRevision: '2'.repeat(40) }), workspace('conflict', { ...empty, state: 'conflict' }),
    workspace('preserved', { state: 'preserved' }), workspace('local', { isolation: 'local' }),
    workspace('delivered', { delivery: { mode: 'apply-patch', baseRevision: '3'.repeat(40), patchDigest: '4'.repeat(64) } }),
    workspace('integrated', { state: 'integrated' })]
  const rows = await new MergeAttention(dataDir, () => entries).list()
  expect(rows.map(row => row.workspaceId)).toEqual(['old', 'commit', 'conflict', 'preserved'])
})

it('only dismisses the displayed revisions, survives restart and restores without touching delivery', async () => {
  const entries = [workspace('one'), workspace('two'), workspace('other', { ownerThreadId: 'other' })]
  const before = structuredClone(entries)
  const request = bridge(entries)
  const snapshot = async () => AttentionSnapshotSchema.parse(JSON.parse((await bridge(entries)()).body))
  const { merges } = await snapshot()
  const command = { action: 'dismiss', threadId: 'parent', revisions: merges.slice(0, 2).map(row => row.revision) }
  expect((await request(command, '192.0.2.15')).status).toBe(403)
  expect((await request({ ...command, revisions: [] })).status).toBe(400)
  expect((await request({ ...command, threadId: 'other' })).status).toBe(409)
  entries.push(workspace('added'))
  expect((await request(command)).status).toBe(200)
  expect(entries.slice(0, 3)).toEqual(before)
  const next = await snapshot()
  expect(next.approvals).toEqual(['parent'])
  expect(next.merges.map(row => row.workspaceId)).toEqual(['other', 'added'])
  const saved = await readFile(join(dataDir, 'ade', 'merge-attention.json'), 'utf8')
  expect(saved).not.toContain('private.ts')
  expect(saved).not.toContain('parent')
  entries[0] = workspace('one', { updatedAt: '2026-01-01T00:00:00Z' })
  expect((await snapshot()).merges).toEqual(next.merges)
  entries[0] = workspace('one', { patchArtifactId: artifactId('revised') })
  expect((await request(command)).status).toBe(409)
  expect((await snapshot()).merges.map(row => row.workspaceId)).toEqual(['one', 'other', 'added'])
  expect((await request({ ...command, action: 'restore' })).status).toBe(200)
  expect((await snapshot()).merges.map(row => row.workspaceId)).toEqual(['one', 'two', 'other', 'added'])
})

it('shows reviews and leaves corrupt preferences alone when persistence is unavailable', async () => {
  await mkdir(join(dataDir, 'ade'))
  const path = join(dataDir, 'ade', 'merge-attention.json')
  await writeFile(path, 'broken')
  const request = bridge([workspace('one')])
  const { merges } = AttentionSnapshotSchema.parse(JSON.parse((await request()).body))
  expect(merges).toHaveLength(1)
  expect((await request({ action: 'dismiss', threadId: 'parent', revisions: [merges[0].revision] })).status).toBe(503)
  expect(await readFile(path, 'utf8')).toBe('broken')
})
