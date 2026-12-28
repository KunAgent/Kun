import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isNativeDialogOpen } from '../lib/native-dialog-activity'
import { parseArtifactMeta, serializeArtifactMeta } from './design-artifact-persistence'
import { flushPendingDocumentsIndexes } from './design-document-persistence'
import { exportDesignModelGlb, saveDesignModelVersion } from './design-model-save'
import type { DesignArtifact, DesignDocument } from './design-types'
import { useDesignWorkspaceStore as store } from './design-workspace-store'

const root = '/workspace'
const dir = '.kun-design/doc/model'
const path = `${dir}/v1.html`
const now = '2026-01-01T00:00:00.000Z'
const bytes = new ArrayBuffer(48)
const board: DesignArtifact = {
  id: 'model', title: 'Original', kind: 'html', relativePath: path, createdAt: now, updatedAt: now,
  versions: [3, 1].map(n => ({ id: `model-v${n}`, relativePath: `${dir}/v${n}.html`, createdAt: now, summary: '' })),
  node: { x: 10, y: 10, width: 660, height: 440 }
}
const doc: DesignDocument = {
  id: 'doc', title: 'Drawing', createdAt: now, updatedAt: now, order: 0, activeArtifactId: null, artifacts: [board]
}
const original = serializeArtifactMeta(board)
const stage = vi.fn()
const finish = vi.fn()
const write = vi.fn()
const read = vi.fn()
const saveAs = vi.fn()
const receipt = { ok: true, version: 5, importToken: 'a'.repeat(32) }
const save = () => saveDesignModelVersion(root, path, bytes, 'Chair')

beforeEach(() => {
  vi.resetAllMocks()
  stage.mockResolvedValue(receipt)
  finish.mockResolvedValue(true)
  read.mockResolvedValue({ ok: true, mtimeMs: 10, content: original, truncated: false })
  write.mockResolvedValue({ ok: true, mtimeMs: 20 })
  vi.stubGlobal('window', { kunGui: {
    stageDesignModelVersion: stage, finishDesignModelImport: finish, readWorkspaceFile: read,
    writeWorkspaceFile: write, exportDesignModel: saveAs
  } })
  store.setState({ workspaceRoot: root, activeDocumentId: doc.id, documents: [doc], artifacts: doc.artifacts })
})

afterEach(async () => {
  await flushPendingDocumentsIndexes()
  store.setState(store.getInitialState())
  vi.unstubAllGlobals()
})

describe('saved model versions', () => {
  it('branches from the selected version, publishes once and allows normal version selection', async () => {
    await save()
    expect(stage).toHaveBeenCalledWith({ workspaceRoot: root, relativePath: path, bytes, title: 'Chair', nextVersion: 4 })
    expect(write.mock.calls[0][0]).toMatchObject({ path: `${dir}/meta.json`, expectedMtimeMs: 10 })
    const saved = parseArtifactMeta(write.mock.calls[0][0].content, board.id)!
    const state = store.getState()
    expect(state.artifacts).toBe(state.documents[0].artifacts)
    expect(state.artifacts[0]).toMatchObject({ relativePath: `${dir}/v5.html`, title: board.title, node: board.node, previewStatus: 'ready' })
    expect(state.artifacts[0].versions).toEqual(saved.versions)
    expect(saved.versions[0]).toMatchObject({ id: 'model-v5', baseVersionId: 'model-v1' })
    expect(saved.versions.slice(1)).toEqual(board.versions)
    expect(finish).toHaveBeenCalledWith({ importToken: receipt.importToken, committed: true })
    state.selectArtifactVersion(board.id, 'model-v1')
    expect(store.getState().artifacts[0].relativePath).toBe(path)
  })

  it('saves only the parametric text and not preview bytes, with the same version history', async () => {
    const sculta = 'width=96\nplate=box(width,48,8)'
    const onSaved = vi.fn()
    await expect(saveDesignModelVersion(root, path, { sculta: 'p=load("model.obj")' }, 'Plate')).rejects.toThrow()
    expect(stage).not.toHaveBeenCalled()
    await saveDesignModelVersion(root, path, { sculta }, 'Plate', onSaved)
    expect(stage).toHaveBeenCalledWith({ workspaceRoot: root, relativePath: path, sculta, title: 'Plate', nextVersion: 4 })
    expect(onSaved).toHaveBeenCalledWith(`${dir}/v5.html`)
    expect(store.getState().artifacts[0].versions[0].baseVersionId).toBe('model-v1')
    expect(finish).toHaveBeenCalledWith({ importToken: receipt.importToken, committed: true })
  })

  it('refuses unrelated, historical, and changed metadata targets before staging', async () => {
    await expect(saveDesignModelVersion('/other', path, bytes, '')).rejects.toThrow()
    await expect(saveDesignModelVersion(root, `${dir}/v3.html`, bytes, '')).rejects.toThrow()
    read.mockResolvedValueOnce({ ok: true, mtimeMs: 20, content: serializeArtifactMeta({ ...board, versions: board.versions.slice(1) }) })
    await expect(save()).rejects.toThrow(/changed/)
    expect(stage).not.toHaveBeenCalled()
    expect(write).not.toHaveBeenCalled()
  })

  it('rejects overlapping saves and rolls back even if the drawing switches back', async () => {
    stage.mockImplementationOnce(async () => {
      store.setState({ activeDocumentId: 'other' })
      store.setState({ activeDocumentId: doc.id })
      return receipt
    })
    const first = save()
    await expect(save()).rejects.toThrow(/already/)
    await expect(first).rejects.toThrow(/changed/)
    expect(write).not.toHaveBeenCalled()
    expect(finish).toHaveBeenCalledWith({ importToken: receipt.importToken, committed: false })
  })

  it('restores only the revision we just wrote when the workspace changes mid-commit', async () => {
    write.mockImplementationOnce(async () => {
      store.setState({ workspaceRoot: '/other', artifacts: [], documents: [] })
      return { ok: true, mtimeMs: 21 }
    })
    await expect(save()).rejects.toThrow(/changed/)
    expect(write).toHaveBeenNthCalledWith(2, { workspaceRoot: root, path: `${dir}/meta.json`, content: original, expectedMtimeMs: 21 })
    expect(finish).toHaveBeenCalledWith({ importToken: receipt.importToken, committed: false })
    expect(store.getState().artifacts).toEqual([])
  })

  it('keeps the live board and releases staged files on write failure', async () => {
    write.mockResolvedValueOnce({ ok: false, message: 'modified on disk' })
    await expect(save()).rejects.toThrow(/modified on disk/)
    expect(store.getState().artifacts[0]).toBe(board)
    expect(write).toHaveBeenCalledTimes(1)
    expect(finish).toHaveBeenCalledWith({ importToken: receipt.importToken, committed: false })
  })
})

describe('local GLB export', () => {
  it('suggests only a basename and distinguishes cancellation from failure', async () => {
    saveAs.mockImplementationOnce(async () => {
      expect(isNativeDialogOpen()).toBe(true)
      return { ok: true }
    }).mockResolvedValueOnce({ ok: false, canceled: true }).mockResolvedValueOnce({ ok: false, message: 'failed' })
    await expect(exportDesignModelGlb(bytes, 'Chair/blue.obj')).resolves.toBe(true)
    expect(saveAs).toHaveBeenCalledWith({ bytes, filename: 'Chair-blue.glb' })
    await expect(exportDesignModelGlb(bytes, '')).resolves.toBe(false)
    await expect(exportDesignModelGlb(bytes, '')).rejects.toThrow('failed')
    await expect(exportDesignModelGlb(new ArrayBuffer(0), '')).rejects.toThrow()
    expect(isNativeDialogOpen()).toBe(false)
  })
})
