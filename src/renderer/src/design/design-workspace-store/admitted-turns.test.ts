import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseArtifactMeta, serializeArtifactMeta } from '../design-artifact-persistence'
import type { DesignArtifact, DesignDocument } from '../design-types'
import { clearDesignWorkspaceRegistry, markDesignArtifactRemoved, markDesignDocumentRemoved } from '../design-workspace-registry'
import type { DesignWorkspaceState } from '../design-workspace-store-types'
import { listUntrackedDesignSnapshots, loadArtifactsForDoc, rehydrateDesignWorkspaceArtifacts } from './helpers'
import { reserveTurnVersion } from './turn-reservation'

const root = '/f3-test'
const dir = '.kun-design/doc/page'
const meta = `${dir}/meta.json`
const createdAt = '2026-12-04T12:00:00Z'
const ids = (a: DesignArtifact) => a.versions.map(v => v.id)

afterEach(() => {
  clearDesignWorkspaceRegistry(root)
  vi.unstubAllGlobals()
})

function fixture(kind: 'html' | 'svg' = 'html', initial = false) {
  const path = (n: number) => `${dir}/v${n}.${kind}`
  const version = (n: number) => ({ id: `page-v${n}`, createdAt, relativePath: path(n), summary: `v${n}` })
  const before: DesignArtifact = {
    id: 'page', kind, title: 'Home', relativePath: path(initial ? 1 : 2), createdAt, updatedAt: createdAt,
    versions: (initial ? [1] : [2, 1]).map(version), previewStatus: initial ? 'pending' : 'ready',
    node: { x: 10, y: 12, width: 500, height: 300 }
  }
  const doc: DesignDocument = {
    id: 'doc', title: 'Doc', createdAt, updatedAt: createdAt, order: 0, artifacts: [before], activeArtifactId: before.id
  }
  const files = new Map([[meta, serializeArtifactMeta(before)], [path(1), 'first'],
    ['.kun-design/documents.json', JSON.stringify({ version: 1, activeDocumentId: 'doc', documents: [doc] })]])
  if (!initial) files.set(path(2), 'second')
  const storage = new Map<string, string>()
  const localStorage = {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => { storage.set(k, v) },
    removeItem: (k: string) => { storage.delete(k) }
  }
  let state = { workspaceRoot: root, documents: [doc], artifacts: doc.artifacts, activeDocumentId: doc.id,
    activeArtifactId: 'page' } as DesignWorkspaceState
  const get = () => state
  const set = vi.fn((update: Partial<DesignWorkspaceState> | ((s: DesignWorkspaceState) => Partial<DesignWorkspaceState>)) => {
    state = { ...state, ...(typeof update === 'function' ? update(state) : update) }
  })
  const persistIndex = vi.fn()
  const mode = { fail: false }
  const api = {
    listWorkspaceDirectory: vi.fn(async ({ path }: { path: string }) => ({ ok: true,
      entries: path === '.kun-design' ? [{ name: 'doc', type: 'directory' }]
        : path === '.kun-design/doc' ? [{ name: 'page', type: 'directory' }]
          : [...files.keys()].filter(p => p.startsWith(`${path}/`)).map(p => ({ name: p.slice(path.length + 1), type: 'file' }))
    })),
    readWorkspaceFile: vi.fn(async ({ path, workspaceRoot }: { path: string; workspaceRoot: string }) =>
      files.has(path) && workspaceRoot === root ? { ok: true, content: files.get(path), path, mtimeMs: 7, truncated: false }
        : { ok: false, code: 'not_found', message: 'missing' }),
    writeWorkspaceFile: vi.fn(async ({ path, content }: { path: string; content: string; workspaceRoot: string }) => {
      if (mode.fail) return { ok: false, message: 'read only' }
      files.set(path, content)
      return { ok: true }
    }),
    createWorkspaceFile: vi.fn(async ({ path, content }: { path: string; content: string }) => {
      if (files.has(path)) return { ok: false, code: 'already_exists' }
      files.set(path, content)
      return { ok: true }
    })
  }
  vi.stubGlobal('window', { kunGui: api, localStorage })
  function reserve(n: number) {
    const next = { ...version(n), summary: 'Admitted edit', ...(initial ? { initialClaimed: true } : { baseVersionId: 'page-v1' }) }
    const after: DesignArtifact = { ...before, versions: initial ? [next] : [next, ...before.versions],
      relativePath: path(n), previewStatus: 'pending' }
    if (!initial) files.set(path(n), 'private copy')
    return reserveTurnVersion({ before, after, get, set, activate: false, persistIndex,
      context: { documentId: 'doc', workspaceRoot: root }, content: files.get(path(n))! })
  }
  async function reopen() {
    set({ workspaceRoot: root, documents: [], artifacts: [], activeDocumentId: null, activeArtifactId: null })
    await rehydrateDesignWorkspaceArtifacts({ get, set, persistIndex })
    return get().artifacts[0]
  }
  function replace(a: DesignArtifact) { set({ documents: [{ ...doc, artifacts: [a] }], artifacts: [a] }) }
  const disk = () => parseArtifactMeta(files.get(meta)!, 'page', dir)!
  return { api, before, disk, files, get, mode, path, persistIndex, reopen, replace, reserve, set, storage }
}

describe.each(['html', 'svg'] as const)('admitted %s history', kind => {
  it('persists to the old workspace after admission, never the new store or index', async () => {
    const f = fixture(kind)
    const turn = f.reserve(3)
    f.set({ workspaceRoot: '/other' }) // deliberately identical document and artifact IDs
    const other = f.get()
    f.files.set(f.path(3), 'already edited by the runtime')
    f.files.set(meta, serializeArtifactMeta({ ...f.before, title: 'Renamed' }))
    await turn.commit()
    expect(f.get()).toBe(other)
    expect(f.persistIndex).not.toHaveBeenCalled()
    expect(f.api.writeWorkspaceFile).toHaveBeenCalledWith(expect.objectContaining({ workspaceRoot: root, path: meta, expectedMtimeMs: 7 }))
    expect(f.disk()).toMatchObject({ title: 'Renamed', relativePath: f.path(3) })
    expect((await f.reopen()).versions[0]).toMatchObject({ id: 'page-v3', baseVersionId: 'page-v1' })
  })

  it('retains a receipt across repeated failures and repairs once, ignoring private and unrelated files', async () => {
    const f = fixture(kind)
    const turn = f.reserve(3)
    f.mode.fail = true
    await expect(turn.commit()).rejects.toThrow('read only')
    await turn.rollback()
    expect(f.storage.size).toBe(1)
    f.files.set(f.path(3), 'generated')
    const rejected = f.reserve(4)
    f.files.set(f.path(4), 'externally edited')
    await rejected.rollback()
    const pending = f.reserve(5)
    f.files.set(f.path(77), 'user file')
    expect(ids(await f.reopen())).toEqual(['page-v3', 'page-v2', 'page-v1'])
    expect(f.disk().relativePath).toBe(f.path(2))
    f.mode.fail = false
    expect((await f.reopen()).relativePath).toBe(f.path(3))
    expect(ids(f.disk())).toEqual(['page-v3', 'page-v2', 'page-v1'])
    expect(f.storage.size).toBe(0)
    f.api.writeWorkspaceFile.mockClear()
    f.api.readWorkspaceFile.mockClear()
    f.api.listWorkspaceDirectory.mockClear()
    expect(ids((await loadArtifactsForDoc(root, 'doc'))[0])).toEqual(ids(f.disk()))
    expect(f.api.readWorkspaceFile).toHaveBeenCalledTimes(1)
    expect(f.api.listWorkspaceDirectory).toHaveBeenCalledTimes(1)
    expect(f.api.writeWorkspaceFile).not.toHaveBeenCalled()
    expect(await listUntrackedDesignSnapshots(root, dir)).toEqual([f.path(4), f.path(5), f.path(77)])
    f.files.set(f.path(5), 'changed')
    await pending.rollback()
  })

  it('replays only the latest admission for a reused path after repeated save failures', async () => {
    const f = fixture(kind)
    f.mode.fail = true
    await expect(f.reserve(3).commit()).rejects.toThrow('read only')
    // The folder was restored from a backup without V3. The same filename
    // was subsequently allocated again before the earlier receipt was read.
    f.replace(f.before)
    f.files.delete(f.path(3))
    const [key, raw] = [...f.storage][0]
    const newer = f.reserve(3)
    const latest = { createdAt: '2026-12-05T12:00:00Z', summary: 'Replacement' }
    Object.assign(newer.preparedArtifact.versions[0], latest)
    await expect(newer.commit()).rejects.toThrow('read only')
    const stored = JSON.parse(f.storage.get(key)!)
    expect(stored.admissions).toHaveLength(1)
    // Also migrate an earlier journal that already contained both receipts.
    stored.admissions.unshift(...JSON.parse(raw).admissions)
    f.storage.set(key, JSON.stringify(stored))
    f.mode.fail = false
    const reopened = await f.reopen()
    expect(ids(reopened)).toEqual(['page-v3', 'page-v2', 'page-v1'])
    expect(reopened.versions[0]).toMatchObject(latest)
    expect(f.disk().versions[0]).toMatchObject(latest)
    expect(f.storage.size).toBe(0)
    expect((await f.reopen()).versions[0]).toMatchObject(latest)
  })

  it('does not attach a stale receipt to a private replacement, even before reopening', async () => {
    const f = fixture(kind)
    f.mode.fail = true
    await expect(f.reserve(3).commit()).rejects.toThrow('read only')
    f.replace(f.before)
    f.files.delete(f.path(3))
    const pending = f.reserve(3)
    f.files.set(f.path(3), 'changed by the user')
    f.mode.fail = false
    expect(ids(await f.reopen())).toEqual(['page-v2', 'page-v1'])
    await pending.rollback()
    expect(f.files.get(f.path(3))).toBe('changed by the user')
    expect(f.storage.size).toBe(0)
  })

  it('merges queued admissions in either order and keeps newest current', async () => {
    for (const reverse of [false, true]) {
      const f = fixture(kind)
      const turns = [f.reserve(3), f.reserve(4)]
      if (reverse) turns.reverse()
      await Promise.all(turns.map(t => t.commit()))
      expect(ids(f.get().artifacts[0])).toEqual(['page-v4', 'page-v3', 'page-v2', 'page-v1'])
      expect(f.get().artifacts[0].relativePath).toBe(f.path(4))
      expect(ids(f.disk())).toEqual(ids(f.get().artifacts[0]))
      expect(f.disk().relativePath).toBe(f.path(4))
    }
  })

  it('keeps an explicit selection, summary and rename while adding both versions', async () => {
    const f = fixture(kind)
    const third = f.reserve(3), fourth = f.reserve(4)
    await third.commit()
    const live = f.get().artifacts[0]
    f.replace({ ...live, title: 'Mine', relativePath: f.path(1), versions: live.versions.map(v => ({ ...v, summary: 'Edited' })) })
    await fourth.commit()
    expect(f.disk()).toMatchObject({ title: 'Mine', relativePath: f.path(1) })
    expect(f.disk().versions[1]).toMatchObject({ id: 'page-v3', summary: 'Edited' })
  })

  it('recovers a claimed V1 in place, without losing its token or duplicating the snapshot', async () => {
    const f = fixture(kind, true)
    f.mode.fail = true
    await expect(f.reserve(1).commit()).rejects.toThrow('read only')
    f.mode.fail = false
    expect((await f.reopen()).versions).toEqual([expect.objectContaining({ initialClaimed: true, summary: 'Admitted edit' })])
    expect(f.disk().versions[0]).toMatchObject({ initialClaimed: true })
  })
})

it.each(['document', 'artifact', 'directory', 'replacement'])('never resurrects a removed %s', async reason => {
  const f = fixture()
  const turn = f.reserve(3)
  f.set({ workspaceRoot: '/other' })
  if (reason === 'document') markDesignDocumentRemoved(root, 'doc')
  if (reason === 'artifact') markDesignArtifactRemoved(root, 'page')
  if (reason === 'directory') f.files.clear()
  if (reason === 'replacement') f.files.set(meta, serializeArtifactMeta({ ...f.before, createdAt: 'different' }))
  await turn.commit()
  expect(f.api.writeWorkspaceFile).not.toHaveBeenCalled()
  expect(f.api.createWorkspaceFile).not.toHaveBeenCalled()
})

it('re-reads a stale sidecar after a conflicting save and keeps the user selection', async () => {
  const f = fixture()
  const turn = f.reserve(3)
  f.set({ workspaceRoot: '/other' })
  f.api.writeWorkspaceFile.mockImplementationOnce(async () => {
    f.files.set(meta, serializeArtifactMeta({ ...f.before, title: 'Other window', relativePath: f.path(1) }))
    return { ok: false, code: 'modified_on_disk', message: 'conflict' }
  })
  await turn.commit()
  expect(f.disk()).toMatchObject({ title: 'Other window', relativePath: f.path(1) })
  expect(ids(f.disk())).toEqual(['page-v3', 'page-v2', 'page-v1'])
  expect(f.storage.size).toBe(0)
})

it('does not hide the drawing or discard the receipt after repeated conflicts', async () => {
  const f = fixture()
  const turn = f.reserve(3)
  f.set({ workspaceRoot: '/other' })
  const write = f.api.writeWorkspaceFile.getMockImplementation()!
  f.api.writeWorkspaceFile.mockImplementation(async () => ({ ok: false, code: 'modified_on_disk', message: 'conflict' }))
  await turn.commit()
  expect(f.api.writeWorkspaceFile).toHaveBeenCalledTimes(3)
  expect(f.api.writeWorkspaceFile).toHaveBeenCalledWith(expect.objectContaining({ expectedContent: f.files.get(meta) }))
  expect((await f.reopen()).relativePath).toBe(f.path(2))
  expect(f.storage.size).toBe(1)
  f.api.writeWorkspaceFile.mockImplementation(write)
  expect((await f.reopen()).relativePath).toBe(f.path(3))
  expect(f.storage.size).toBe(0)
})

it('retries a failed save immediately when browser storage is full', async () => {
  const f = fixture()
  window.localStorage.setItem = () => { throw new Error('quota') }
  f.api.writeWorkspaceFile.mockResolvedValueOnce({ ok: false, message: 'temporary failure' })
  await f.reserve(3).commit()
  expect(f.storage.size).toBe(0)
  expect(f.api.writeWorkspaceFile).toHaveBeenCalledTimes(2)
  expect(f.disk().relativePath).toBe(f.path(3))
})

it('handles admission after reading the old metadata but before installing the returning workspace', async () => {
  const f = fixture()
  const turn = f.reserve(3)
  f.set({ workspaceRoot: '/other' })
  const read = f.api.readWorkspaceFile.getMockImplementation()!
  f.api.readWorkspaceFile.mockImplementation(async request => {
    if (request.path === '.kun-design/doc/chat/meta.json') await turn.commit()
    return read(request)
  })
  expect((await f.reopen()).relativePath).toBe(f.path(3))
  expect(ids(f.disk())).toEqual(['page-v3', 'page-v2', 'page-v1'])
})

it('does not infer history from bare or rejected files without evidence', async () => {
  const f = fixture()
  const rejected = f.reserve(3)
  f.files.set(f.path(3), 'changed')
  await rejected.rollback()
  f.files.delete(meta)
  expect(await loadArtifactsForDoc(root, 'doc')).toEqual([])
  expect(f.storage.size).toBe(0)
  expect(f.api.writeWorkspaceFile).not.toHaveBeenCalled()
  expect(await listUntrackedDesignSnapshots(root, dir)).toEqual([f.path(1), f.path(2), f.path(3)])
})

it('retires the receipt if its snapshot was deleted before a private file reused the number', async () => {
  const f = fixture()
  f.mode.fail = true
  await expect(f.reserve(3).commit()).rejects.toThrow('read only')
  f.mode.fail = false
  f.files.delete(f.path(3))
  expect(ids(await f.reopen())).toEqual(['page-v2', 'page-v1'])
  expect(f.storage.size).toBe(0)
  const privateCopy = f.reserve(3)
  expect(ids(await f.reopen())).toEqual(['page-v2', 'page-v1'])
  f.files.set(f.path(3), 'edited')
  await privateCopy.rollback()
})

it('retains both detached admissions when the first save fails and the second retries', async () => {
  const f = fixture()
  const turns = [f.reserve(3), f.reserve(4)]
  f.set({ workspaceRoot: '/other' })
  f.mode.fail = true
  await turns[0].commit()
  expect(f.storage.size).toBe(1)
  f.mode.fail = false
  await turns[1].commit()
  expect(f.storage.size).toBe(0)
  expect(ids(f.disk())).toEqual(['page-v4', 'page-v3', 'page-v2', 'page-v1'])
  expect(f.disk().relativePath).toBe(f.path(4))
  expect(f.persistIndex).not.toHaveBeenCalled()
})

it('recovers a missing sidecar only from its admitted baseline, not from filenames', async () => {
  const f = fixture()
  f.files.delete(meta)
  f.mode.fail = true
  await expect(f.reserve(3).commit()).rejects.toThrow('read only')
  f.files.set(f.path(4), 'not a version')
  f.mode.fail = false
  expect(ids(await f.reopen())).toEqual(['page-v3', 'page-v2', 'page-v1'])
  expect(f.api.createWorkspaceFile).toHaveBeenCalledWith(expect.objectContaining({ path: meta, requireExistingParent: true }))
  expect(f.disk().relativePath).toBe(f.path(3))
})
