import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildDesign3dBoardHtml } from '@shared/design-3d'
import { canvasDocumentKey } from './canvas/canvas-persistence'
import { useCanvasShapeStore } from './canvas/canvas-shape-store'
import { createDefaultShape, createEmptyDocument } from './canvas/canvas-types'
import { useCanvasViewportStore } from './canvas/canvas-viewport-store'
import { syncHtmlArtifactsToBoardDocument } from './design-board'
import { documentsIndexPath, flushPendingDocumentsIndexes, parseDocumentsIndex } from './design-document-persistence'
import { canImportDesignModel, importDesignModel } from './design-model-import'
import type { DesignArtifact, DesignDocument } from './design-types'
import { useDesignWorkspaceStore } from './design-workspace-store'

const indexPath = documentsIndexPath()
const target = { workspaceRoot: '/target', documentId: null, isCurrent: () => true }
const picked = { ok: true, path: '.kun/design-models/0123456789abcdef0123456789abcdef.glb', name: 'Teapot.glb' }
const now = '2026-01-01T00:00:00.000Z'
const board: DesignArtifact = {
  id: 'board', title: 'Board', relativePath: '.kun-design/drawing/board/canvas.json',
  kind: 'canvas', createdAt: now, updatedAt: now, versions: []
}
const drawing: DesignDocument = {
  id: 'drawing', title: 'Original', order: 0, createdAt: now, updatedAt: now,
  activeArtifactId: board.id, artifacts: [board]
}
const canvas = { ...target, workspaceRoot: '/canvas', documentId: drawing.id }
type Write = { path: string; content: string; workspaceRoot: string }
const disk = new Map<string, string>()
const save = async ({ path, content }: Write) => {
  disk.set(path, content)
  return { ok: true }
}
const api = {
  pickDesignModel: vi.fn(),
  createWorkspaceDirectory: vi.fn(),
  createWorkspaceFile: vi.fn(save),
  writeWorkspaceFile: vi.fn(save),
  deleteWorkspaceEntry: vi.fn(),
  readWorkspaceFile: vi.fn(),
  listWorkspaceDirectory: vi.fn(async ({ path }: { path: string }) => {
    const dirs = new Set([...disk.keys()].filter(key => key.startsWith(`${path}/`))
      .map(key => key.slice(path.length + 1).split('/')).filter(parts => parts.length > 1).map(parts => parts[0]))
    return { ok: true, entries: [...dirs].map(name => ({ type: 'directory', name })) }
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('window', { kunGui: api })
  disk.clear()
  api.writeWorkspaceFile.mockImplementation(save)
  api.pickDesignModel.mockResolvedValue(picked)
  api.createWorkspaceDirectory.mockResolvedValue({ ok: true })
  api.deleteWorkspaceEntry.mockResolvedValue({ ok: true })
  api.readWorkspaceFile.mockImplementation(async ({ path }: { path: string }) => disk.has(path)
    ? { ok: true, content: disk.get(path), mtimeMs: 42, truncated: false }
    : { ok: false, code: 'not_found', message: 'missing' })
  useDesignWorkspaceStore.setState({
    workspaceRoot: canvas.workspaceRoot, documents: [drawing], activeDocumentId: drawing.id,
    artifacts: drawing.artifacts, activeArtifactId: board.id, workspaceFolders: [], fileError: null
  })
  const doc = createEmptyDocument()
  const shape = createDefaultShape('frame', 0, 0)
  doc.objects[shape.id] = { ...shape, parentId: doc.rootId }
  doc.objects[doc.rootId].children.push(shape.id)
  useCanvasShapeStore.getState().loadDocument(doc, canvasDocumentKey(canvas.workspaceRoot, board.id, '.kun-design/drawing'))
  useCanvasViewportStore.getState().setVbox({ x: 0, y: 0, width: 1100, height: 750 })
})

afterEach(async () => {
  await flushPendingDocumentsIndexes()
  useDesignWorkspaceStore.setState(useDesignWorkspaceStore.getInitialState())
  useCanvasShapeStore.getState().resetDocument()
  useCanvasViewportStore.setState(useCanvasViewportStore.getInitialState())
  vi.unstubAllGlobals()
})

describe('local 3D design import', () => {
  it('does nothing without the optional picker or after cancellation', async () => {
    api.pickDesignModel.mockResolvedValueOnce({ ok: false, cancelled: true, message: '' })
    expect(await importDesignModel(target)).toBeNull()
    vi.stubGlobal('window', { kunGui: {} })
    expect(canImportDesignModel()).toBe(false)
    expect(await importDesignModel(target)).toBeNull()
    expect(api.createWorkspaceDirectory).not.toHaveBeenCalled()
    expect(disk.size).toBe(0)
  })

  it('publishes HTML and metadata in the chosen empty project and rehydrates the drawing', async () => {
    const id = await importDesignModel(target)
    expect(id).toBeTruthy()
    expect(api.pickDesignModel).toHaveBeenCalledWith({ workspaceRoot: target.workspaceRoot })
    expect(useDesignWorkspaceStore.getState().documents).toEqual([drawing])
    expect(api.createWorkspaceFile).toHaveBeenCalledWith(expect.objectContaining({ path: indexPath, workspaceRoot: '/target' }))
    for (const [request] of api.writeWorkspaceFile.mock.calls) expect(request.workspaceRoot).toBe('/target')
    useDesignWorkspaceStore.setState({ workspaceRoot: '/target', documents: [], artifacts: [], activeDocumentId: null })
    await useDesignWorkspaceStore.getState().rehydrateArtifacts()
    const reopened = useDesignWorkspaceStore.getState()
    expect(reopened.activeDocumentId).toBe(id)
    const screen = reopened.artifacts[0]
    expect(screen).toMatchObject({ title: 'Teapot', kind: 'html', node: { width: 1100, height: 750, sizeMode: 'manual' } })
    expect(screen.relativePath).toBe(`.kun-design/${id}/${screen.id}/v1.html`)
    expect(disk.get(screen.relativePath)).toBe(buildDesign3dBoardHtml({ version: 1, model: picked.path }, 'Teapot'))
    expect([...disk.keys()].every(path => path.startsWith('.kun-design/'))).toBe(true)
  })

  it('re-reads a conflicting index and preserves existing metadata and active pointers', async () => {
    const original = { version: 2, activeDocumentId: 'old', documents: [{ id: 'old', extra: true }], folders: [{ id: 'f' }] }
    disk.set(indexPath, JSON.stringify(original))
    const concurrent = { ...original, documents: [...original.documents, { id: 'also-new', order: 4 }] }
    const write = api.writeWorkspaceFile.mockImplementation(async request => {
      if (request.path === indexPath && disk.get(indexPath) === JSON.stringify(original)) {
        disk.set(indexPath, JSON.stringify(concurrent))
        return { ok: false, code: 'modified_on_disk', message: 'conflict' }
      }
      return save(request)
    })
    const id = await importDesignModel(target)
    expect(write).toHaveBeenCalledWith(expect.objectContaining({ path: indexPath, expectedMtimeMs: 42 }))
    expect(JSON.parse(disk.get(indexPath)!)).toEqual({ ...concurrent, documents: [
      ...concurrent.documents, expect.objectContaining({ id, order: 5, title: 'Teapot' })
    ] })
  })

  it('uses normal HTML frame sync without moving or covering the existing 2D shape', async () => {
    const doc = useCanvasShapeStore.getState().document
    const shapeId = doc.objects[doc.rootId].children[0]
    expect(await importDesignModel(canvas)).toBe(drawing.id)
    const { artifacts, documents } = useDesignWorkspaceStore.getState()
    expect(documents).toHaveLength(1)
    expect(artifacts).toContain(board)
    const synced = syncHtmlArtifactsToBoardDocument(doc, artifacts)
    expect(synced.addedFrameIds).toHaveLength(1)
    expect(synced.document.objects[shapeId]).toEqual(doc.objects[shapeId])
    const frame = synced.document.objects[synced.addedFrameIds[0]]
    expect(frame).toMatchObject({ width: 1100, height: 750 })
    expect(frame.x).toBeGreaterThan(doc.objects[shapeId].width)
    expect(syncHtmlArtifactsToBoardDocument(synced.document, artifacts).addedFrameIds).toEqual([])
    expect(parseDocumentsIndex(disk.get(indexPath)!)?.documents[0].id).toBe(drawing.id)
  })

  it('rejects picker errors, incomplete index reads and failed writes without publishing', async () => {
    api.pickDesignModel.mockResolvedValueOnce({ ok: false, message: 'unsupported model' })
    await expect(importDesignModel(target)).rejects.toThrow('unsupported model')
    expect(api.createWorkspaceDirectory).not.toHaveBeenCalled()
    api.readWorkspaceFile.mockResolvedValueOnce({ ok: true, truncated: true, content: '{"documents":[]}' })
    await expect(importDesignModel(target)).rejects.toThrow(/index/i)
    api.writeWorkspaceFile.mockRejectedValueOnce(new Error('disk full'))
    await expect(importDesignModel(canvas)).rejects.toThrow('disk full')
    expect(api.deleteWorkspaceEntry).toHaveBeenCalledTimes(2)
    for (const [request] of api.deleteWorkspaceEntry.mock.calls) expect(request.path).toMatch(/^\.kun-design\//)
    expect(disk.has(indexPath)).toBe(false)
    expect(useDesignWorkspaceStore.getState().documents).toEqual([drawing])
  })

  it('ignores stale UI, duplicate invocation and a document switch even when switched back', async () => {
    const pending = importDesignModel(canvas)
    const duplicate = importDesignModel(canvas)
    useDesignWorkspaceStore.setState({ activeDocumentId: 'another' })
    useDesignWorkspaceStore.setState({ activeDocumentId: drawing.id })
    expect(await duplicate).toBeNull()
    expect(await pending).toBeNull()
    expect(api.pickDesignModel).toHaveBeenCalledTimes(1)
    let current = true
    const library = importDesignModel({ ...target, isCurrent: () => current })
    current = false
    expect(await library).toBeNull()
    expect(api.createWorkspaceDirectory).not.toHaveBeenCalled()
  })

  it('discards a staged artifact if the workspace changed during disk I/O', async () => {
    api.writeWorkspaceFile.mockImplementationOnce(async request => {
      useDesignWorkspaceStore.setState({ workspaceRoot: '/new' })
      return save(request)
    })
    expect(await importDesignModel(canvas)).toBeNull()
    expect(api.deleteWorkspaceEntry).toHaveBeenCalledWith({ workspaceRoot: '/canvas', path: expect.stringMatching(/^\.kun-design\/drawing\//) })
    expect(useDesignWorkspaceStore.getState().artifacts).toEqual([board])
  })
})
