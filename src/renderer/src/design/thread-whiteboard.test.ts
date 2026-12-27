import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DesignOpenRequestMetadata } from '../agent/design-open-request'
import type { ChatBlock } from '../agent/types'
import { useChatStore } from '../store/chat-store'
import { openAgentDesignCanvas } from './agent-design-ingest'
import { canvasDocPath, parseCanvasDocument, serializeCanvasDocument } from './canvas/canvas-persistence'
import { createDefaultShape, createEmptyDocument } from './canvas/canvas-types'
import { snapshotCodeCanvasForPrompt } from './canvas/code-canvas'
import { useCodeCanvasDesignSurface } from './code-canvas-design-surface'
import { syncDesignArtifactsToBoardDocument } from './design-board-svg'
import { useDesignWorkspaceStore } from './design-workspace-store'
import { reconstructArtifact } from './design-artifact-persistence'
import { migrateCodeWhiteboard } from './legacy-thread-whiteboard'
import { legacyDesignId, threadBoardId, threadDocumentId, threadScreenId } from './thread-whiteboard'
import { activateThreadWhiteboard, prepareThreadWhiteboardForPrompt, writableThreadBoard } from './thread-whiteboard-runtime'

const workspaceRoot = '/project'
const threadId = 'thread-mixed'
const documentId = threadDocumentId(threadId)
const boardId = threadBoardId(documentId)
const path = canvasDocPath(boardId, `.kun-design/${documentId}`)
const oldPath = `.kun-canvas/code-${threadId}/canvas.json`
const store = useDesignWorkspaceStore.getState
const savedDesign = store()
const savedChat = useChatStore.getState()
const savedSurface = useCodeCanvasDesignSurface.getState()

afterEach(() => {
  useChatStore.setState(savedChat, true)
  useDesignWorkspaceStore.setState(savedDesign, true)
  useCodeCanvasDesignSurface.setState(savedSurface, true)
  vi.unstubAllGlobals()
})

function design(title: string, name: string, from = documentId): DesignOpenRequestMetadata {
  const artifactId = threadScreenId(from, name)
  return {
    title, status: 'ready', requestId: `design_${from}${artifactId}`, documentId: from, screenCount: 1,
    screens: [{ artifactId, name, width: 1280, height: 800, relativePath: `.kun-design/${from}/${artifactId}/v1.html` }]
  }
}

function setup(requests: DesignOpenRequestMetadata[] = []) {
  const files = new Map<string, string>()
  const blocks = requests.map((request, i): ChatBlock => ({
    id: `block-${i}`, kind: 'tool', summary: 'design_open', status: 'success',
    meta: { toolName: 'design_open', designOpenRequest: request }
  }))
  const readWorkspaceFile = vi.fn(async ({ path }: { path: string }) => files.has(path)
    ? { ok: true, content: files.get(path)! } : { ok: false, code: 'not_found' })
  const createWorkspaceFile = vi.fn(async ({ path, content }: { path: string; content: string }) => {
    if (files.has(path)) return { ok: false, code: 'already_exists' }
    files.set(path, content)
    return { ok: true }
  })
  vi.stubGlobal('window', {
    dispatchEvent: vi.fn(),
    kunGui: { readWorkspaceFile, createWorkspaceFile, writeWorkspaceFile: vi.fn(async () => ({ ok: true })) }
  })
  useChatStore.setState({ blocks, activeThreadId: threadId, threadLoadingId: null, threads: [] })
  useDesignWorkspaceStore.setState({ workspaceRoot, settingsLoaded: true, documents: [], activeDocumentId: null, artifacts: [] })
  useCodeCanvasDesignSurface.setState({ surface: null })
  return { files, readWorkspaceFile, createWorkspaceFile }
}

describe('one conversation whiteboard', () => {
  it('combines the old graph and title-scoped screens before first paint, with the same ids in the next prompt', async () => {
    const first = design('First design', 'Home', legacyDesignId(threadId, 'First design'))
    const second = design('Second design', 'Search', legacyDesignId(threadId, 'Second design'))
    const { files } = setup([first, second])
    files.set(first.screens[0].relativePath, 'first screen')
    files.set(second.screens[0].relativePath, 'second screen')
    const graph = createEmptyDocument()
    const rect = createDefaultShape('rect', 0, 0)
    graph.objects[rect.id] = { ...rect, parentId: graph.rootId, name: 'Hand drawn' }
    graph.objects[graph.rootId].children = [rect.id]
    graph.rendererReplayKeys = ['already-applied']
    const source = serializeCanvasDocument(graph)
    files.set(oldPath, source)
    const board = await prepareThreadWhiteboardForPrompt(workspaceRoot, threadId)
    expect(board.artifactId).toBe(boardId)
    expect(store().documents.map((doc) => doc.id)).toEqual([documentId])
    expect(store().artifacts.filter((item) => item.kind === 'canvas')).toHaveLength(1)
    const copy = parseCanvasDocument(files.get(path)!)!
    expect(copy.rendererReplayKeys).toEqual(['already-applied'])
    expect(files.get(oldPath)).toBe(source)
    const screen = store().artifacts.find((item) => item.id === threadScreenId(documentId, 'Home'))!
    expect(files.get(screen.relativePath)).toBe('first screen')
    const snapshot = await snapshotCodeCanvasForPrompt({
      workspaceRoot, threadId, currentDocument: createEmptyDocument(), currentDocumentKey: 'another-board',
      selectedIds: new Set(['another-shape']), viewBox: { x: 0, y: 0, width: 100, height: 100 },
      defaultScreenSize: { width: 1280, height: 800 }
    })
    const rendered = syncDesignArtifactsToBoardDocument(copy, store().artifacts).document
    expect(snapshot?.shapes.map((shape) => shape.id).sort()).toEqual([...rendered.objects[rendered.rootId].children].sort())
    expect(snapshot?.shapes.map((shape) => shape.name).sort()).toEqual(['Hand drawn', 'Home', 'Search'])
    expect(snapshot?.shapes.find((shape) => shape.name === 'Home')?.y).toBeGreaterThanOrEqual(rect.height)

    files.set(screen.relativePath, 'edited by user')
    const moved = { ...screen, node: { ...screen.node!, x: 3100 } }
    store().upsertArtifact(moved)
    await openAgentDesignCanvas({ workspaceRoot, threadId, request: first })
    expect(files.get(screen.relativePath)).toBe('edited by user')
    expect(store().artifacts.find((item) => item.id === screen.id)?.node?.x).toBe(3100)
    expect(store().activeDocumentId).toBe(documentId)
    expect(store().artifacts).toHaveLength(3)
  })

  it('keeps one graph through concurrent opens, title changes, a thread switch and a live refresh', async () => {
    setup()
    const first = design('A', 'Home')
    const options = { workspaceRoot, threadId, request: first, live: true }
    await Promise.all([openAgentDesignCanvas(options), prepareThreadWhiteboardForPrompt(workspaceRoot, threadId)])
    const original = store().artifacts.find((item) => item.id === first.screens[0].artifactId)!
    store().upsertArtifact({ ...original, node: { ...original.node!, x: 600 } })
    useChatStore.setState({ activeThreadId: 'other' })
    await prepareThreadWhiteboardForPrompt(workspaceRoot, 'other')
    expect(store().activeDocumentId).toBe(threadDocumentId('other'))
    expect(store().artifacts).toHaveLength(1)
    useChatStore.setState({ activeThreadId: threadId })
    await openAgentDesignCanvas({ ...options, request: design('B', 'Home') })
    await openAgentDesignCanvas({ ...options, request: design('C', 'Details') })
    expect(store().documents).toHaveLength(2)
    expect(store().activeDocumentId).toBe(documentId)
    expect(store().artifacts.map((item) => item.id).sort()).toEqual([
      boardId, original.id, threadScreenId(documentId, 'Details')
    ].sort())
    expect(store().artifacts.find((item) => item.id === original.id)?.node?.x).toBe(600)
  })

  it('recovers missing sidecars from the current thread only and never resets a later manual layout', async () => {
    const first = design('App', 'Inbox')
    const next = design('Renamed', 'Details')
    first.screens[0].section = '01 Inbox'
    next.screens[0].section = '02 Details'
    const foreign = design('Wrong', 'Ghost', threadDocumentId('other'))
    setup([first, next, foreign])
    store().createDocument('User title', { id: documentId, titleOrigin: 'user' })
    for (const { screens: [screen] } of [first, next]) {
      store().upsertArtifact(reconstructArtifact(`.kun-design/${documentId}/${screen.artifactId}`, [
        { type: 'file', name: 'v1.html', path: screen.relativePath, ext: '.html' }
      ])!)
    }
    await prepareThreadWhiteboardForPrompt(workspaceRoot, threadId)
    expect(store().documents[0].title).toBe('User title')
    const restored = store().artifacts.filter((a) => a.kind === 'html')
    expect(restored.map(a => a.title).sort()).toEqual(['Details', 'Inbox'])
    const inbox = restored.find(a => a.title === 'Inbox')!
    expect(inbox.node).toMatchObject({ x: 0, y: 0, width: 1280, height: 800 })
    expect(restored.find(a => a.title === 'Details')?.node?.y).toBeGreaterThan(800)
    store().upsertArtifact({ ...inbox, title: 'Edited', node: { ...inbox.node!, x: 1234 } })
    await openAgentDesignCanvas({ threadId, workspaceRoot, request: first })
    expect(store().artifacts.find(a => a.id === inbox.id)).toMatchObject({ title: 'Edited', node: { x: 1234 } })
  })

  it('cannot replay a delayed legacy read into another thread or overwrite a deliberately cleared board', async () => {
    const { files, readWorkspaceFile } = setup()
    const old = createEmptyDocument()
    old.rendererReplayKeys = ['old']
    files.set(oldPath, serializeCanvasDocument(old))
    const clean = serializeCanvasDocument(createEmptyDocument())
    files.set(path, clean)
    await migrateCodeWhiteboard(workspaceRoot, threadId)
    expect(files.get(path)).toBe(clean)
    const target = writableThreadBoard(workspaceRoot, threadId)
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    readWorkspaceFile.mockImplementationOnce(async () => {
      await gate
      return { ok: false, code: 'not_found' }
    })
    const pending = activateThreadWhiteboard(target, () => useChatStore.getState().activeThreadId === threadId)
    await vi.waitFor(() => expect(readWorkspaceFile.mock.calls.length).toBeGreaterThan(3))
    useChatStore.setState({ activeThreadId: 'other' })
    await prepareThreadWhiteboardForPrompt(workspaceRoot, 'other')
    release()
    expect(await pending).toBe(false)
    expect(store().activeDocumentId).toBe(threadDocumentId('other'))
    expect(store().documents).toHaveLength(1)
    expect(files.get(path)).toBe(clean)
  })
})
