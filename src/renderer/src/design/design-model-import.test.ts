import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildDesign3dBoardHtml, readDesign3dBoard } from '@shared/design-3d'
import { SCULTA_STARTER } from '@shared/design-sculta'
import { BLENDER_STARTER } from '@shared/design-blender'
import { canvasDocumentKey } from './canvas/canvas-persistence'
import { useCanvasShapeStore } from './canvas/canvas-shape-store'
import { createDefaultShape, createEmptyDocument } from './canvas/canvas-types'
import { useCanvasViewportStore } from './canvas/canvas-viewport-store'
import { syncHtmlArtifactsToBoardDocument } from './design-board'
import { documentsIndexPath, flushPendingDocumentsIndexes, parseDocumentsIndex, persistDocumentsIndex, serializeDocumentsIndex } from './design-document-persistence'
import { flushDesignPersistenceQueue } from './design-persistence-coordinator'
import { canImportDesignModel, importDesignModel } from './design-model-import'
import type { DesignArtifact, DesignDocument } from './design-types'
import { useDesignWorkspaceStore } from './design-workspace-store'

const indexPath = documentsIndexPath()
const target = { workspaceRoot: '/target', documentId: null, isCurrent: () => true }
const picked = { ok: true, path: '.kun/design-models/0123456789abcdef0123456789abcdef.obj', name: 'Teapot.obj', importToken: 'a'.repeat(32) }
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
  readDesignModel: vi.fn(),
  finishDesignModelImport: vi.fn(),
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
  api.readDesignModel.mockResolvedValue({
    ok: true, bytes: new TextEncoder().encode('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n').buffer
  })
  api.finishDesignModelImport.mockResolvedValue(true)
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
  it('writes a print starter to the dedicated thread, without adopting the active canvas', async () => {
    const printOwner = vi.fn(async (_artifactId: string) => ({ documentId: 'print123', workspaceRoot: '/worktree' }))
    const id = await importDesignModel({ ...target, starterTitle: 'Plate', scultaOnly: true, printOwner })
    expect(id).toBe('print123')
    const artifactId = printOwner.mock.calls[0][0]
    const path = `.kun-design/print123/${artifactId}/v1.html`
    expect(readDesign3dBoard(disk.get(path)!)).toEqual({ version: 1, sculta: SCULTA_STARTER })
    expect(useDesignWorkspaceStore.getState().activeDocumentId).toBe('drawing')
    expect(api.pickDesignModel).not.toHaveBeenCalled()
    expect(api.createWorkspaceDirectory).toHaveBeenCalledTimes(2)
    expect(api.writeWorkspaceFile).toHaveBeenCalledTimes(2)
    expect(api.createWorkspaceFile).toHaveBeenCalledWith(expect.objectContaining({ path: indexPath }))
    for (const op of [api.createWorkspaceDirectory, api.writeWorkspaceFile, api.readWorkspaceFile, api.createWorkspaceFile]) {
      for (const [input] of op.mock.calls) expect(input.workspaceRoot).toBe('/worktree')
    }
  })

  it('only rolls back the reserved worktree drawing after a switch during a print import', async () => {
    let current = true
    api.pickDesignModel.mockResolvedValueOnce({ ok: true, name: 'test.sculta', sculta: SCULTA_STARTER })
    api.writeWorkspaceFile.mockImplementationOnce(async input => {
      current = false
      return save(input)
    })
    const id = await importDesignModel({ ...target, isCurrent: () => current, scultaOnly: true,
      printOwner: async () => ({ documentId: 'print123', workspaceRoot: '/worktree' }) })
    expect(id).toBeNull()
    expect(api.writeWorkspaceFile).toHaveBeenCalledTimes(1)
    expect(api.writeWorkspaceFile).toHaveBeenCalledWith(expect.objectContaining({ workspaceRoot: '/worktree' }))
    expect(api.deleteWorkspaceEntry).toHaveBeenCalledWith({ workspaceRoot: '/worktree', path: '.kun-design/print123' })
    expect(api.createWorkspaceFile).not.toHaveBeenCalled()
  })

  it('does not create a thread on picker cancellation or an unexpected mesh', async () => {
    const printOwner = vi.fn(async () => null)
    api.pickDesignModel.mockResolvedValueOnce({ ok: false, cancelled: true })
    const request = { ...target, scultaOnly: true, printOwner }
    await expect(importDesignModel(request)).resolves.toBeNull()
    await expect(importDesignModel(request)).rejects.toThrow('.sculta')
    expect(api.pickDesignModel).toHaveBeenCalledWith({ workspaceRoot: '/target', scultaOnly: true })
    expect(printOwner).not.toHaveBeenCalled()
    expect(api.createWorkspaceDirectory).not.toHaveBeenCalled()
  })

  it('creates editable starter source on the canvas without picking, staging or installing anything', async () => {
    const id = await importDesignModel({ ...canvas, starterTitle: 'Plate' })
    expect(id).toBe(canvas.documentId)
    const screen = useDesignWorkspaceStore.getState().artifacts.find(item => item.kind === 'html')!
    expect(screen.title).toBe('Plate')
    expect(readDesign3dBoard(disk.get(screen.relativePath)!)).toEqual({ version: 1, sculta: SCULTA_STARTER })
    expect(api.pickDesignModel).not.toHaveBeenCalled()
    expect(api.readDesignModel).not.toHaveBeenCalled()
    expect(api.finishDesignModelImport).not.toHaveBeenCalled()
  })

  it('creates a Blender presentation in the library with the scene intact even without a renderer', async () => {
    const id = await importDesignModel({ ...target, presentation: true, starterTitle: 'Halo lamp' })
    expect(id).toBeTruthy()
    const path = [...disk.keys()].find(key => key.startsWith(`.kun-design/${id}/`) && key.endsWith('/v1.html'))!
    expect(readDesign3dBoard(disk.get(path)!)).toEqual(BLENDER_STARTER)
    expect(api.pickDesignModel).not.toHaveBeenCalled()
    expect(api.readDesignModel).not.toHaveBeenCalled()
    expect(api.finishDesignModelImport).not.toHaveBeenCalled()
  })

  it('round trips picked .sculta source into a library drawing without a managed mesh', async () => {
    const sculta = 'part=box(8,6,3)\n# </script>'
    api.pickDesignModel.mockResolvedValueOnce({ ok: true, name: 'Part.sculta', sculta })
    const id = await importDesignModel(target)
    expect(id).toBeTruthy()
    const path = [...disk.keys()].find(key => key.startsWith(`.kun-design/${id}/`) && key.endsWith('/v1.html'))!
    expect(readDesign3dBoard(disk.get(path)!)).toEqual({ version: 1, sculta })
    expect(api.readDesignModel).not.toHaveBeenCalled()
    expect(api.finishDesignModelImport).not.toHaveBeenCalled()
  })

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
    expect(api.finishDesignModelImport).toHaveBeenCalledWith({ importToken: picked.importToken, committed: true })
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

  it('preserves a second window’s drawing across a pending save, import, rename and reopen', async () => {
    const { workspaceRoot } = canvas
    const folder = { id: 'room', name: 'Room', parentId: null }
    const second = { ...drawing, id: 'other', title: 'B', folderId: folder.id, order: 1 }
    disk.set(indexPath, serializeDocumentsIndex([drawing, second], second.id, [folder]))
    const relativePath = '.kun-design/other/screen/v1.html'
    disk.set(relativePath, '<p>Second window</p>')
    disk.set('.kun-design/other/screen/meta.json', JSON.stringify({ id: 'screen', kind: 'html', relativePath }))
    persistDocumentsIndex(workspaceRoot, [drawing], drawing.id)
    const id = await importDesignModel({ ...target, workspaceRoot })
    const state = useDesignWorkspaceStore.getState()
    expect(state.activeDocumentId).toBe(drawing.id)
    expect(state.artifacts).toBe(drawing.artifacts)
    expect(state.workspaceFolders).toEqual([folder])
    expect(state.documents.map(doc => doc.id)).toEqual([drawing.id, second.id, id])
    expect(state.documents[1].artifacts[0]?.relativePath).toBe('.kun-design/other/screen/v1.html')
    state.renameDocument(id!, 'C renamed')
    await flushPendingDocumentsIndexes(workspaceRoot)
    await flushDesignPersistenceQueue(workspaceRoot)
    useDesignWorkspaceStore.setState({ documents: [], artifacts: [], activeDocumentId: null, workspaceFolders: [] })
    await useDesignWorkspaceStore.getState().rehydrateArtifacts()
    const reopened = useDesignWorkspaceStore.getState()
    expect(reopened.documents.map(doc => doc.title)).toEqual(['Original', 'B', 'C renamed'])
    expect(reopened.documents[1].folderId).toBe(folder.id)
    reopened.removeWorkspaceFolder(folder.id)
    await flushDesignPersistenceQueue(workspaceRoot)
    expect(parseDocumentsIndex(disk.get(indexPath)!)?.folders).toEqual([])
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

  it('fails before creating a drawing for an OBJ whose faces reference missing vertices', async () => {
    const bytes = new TextEncoder().encode('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 99\n').buffer
    api.readDesignModel.mockResolvedValueOnce({ ok: true, bytes })
    await expect(importDesignModel(target)).rejects.toMatchObject({ code: 'invalid' })
    expect(api.createWorkspaceDirectory).not.toHaveBeenCalled()
    expect(disk.size).toBe(0)
    expect(api.finishDesignModelImport).toHaveBeenCalledWith({ importToken: picked.importToken, committed: false })
  })

  it('rolls back the staged board before settling a failed model import', async () => {
    api.writeWorkspaceFile.mockImplementation(async request => {
      if (request.path.endsWith('/meta.json')) throw new Error('write failed')
      return save(request)
    })
    await expect(importDesignModel(canvas)).rejects.toThrow('write failed')
    expect(api.deleteWorkspaceEntry).toHaveBeenCalledBefore(api.finishDesignModelImport)
    expect(api.finishDesignModelImport).toHaveBeenCalledWith({ importToken: picked.importToken, committed: false })
    expect(useDesignWorkspaceStore.getState().artifacts).toEqual([board])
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
    expect(api.finishDesignModelImport).toHaveBeenCalledWith({ importToken: picked.importToken, committed: false })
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
