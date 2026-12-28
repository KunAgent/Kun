import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '../../../i18n'
import { useChatStore } from '../../../store/chat-store'
import { openAgentDesignCanvas } from '../../../design/agent-design-ingest'
import { useCodeCanvasDesignSurface } from '../../../design/code-canvas-design-surface'
import { threadBoardId, threadDocumentId, threadScreenId } from '../../../design/thread-whiteboard'
import { CodeCanvasPanel } from './CodeCanvasPanel'
import { useDesignWorkspaceStore } from '../../../design/design-workspace-store'
import type { DesignArtifact, DesignDocument } from '../../../design/design-types'
import {
  DesignDocumentCanvasSurface,
  canvasDocumentReadyForRuntime
} from './DesignDocumentCanvasSurface'

vi.mock('./CanvasViewport', () => ({
  CanvasViewport: (props: { artifactId?: string; surface?: string }) =>
    createElement('canvas-viewport-stub', {
      'data-artifact-id': props.artifactId ?? '',
      'data-surface': props.surface ?? ''
    })
}))

vi.mock('../../../whiteboard/excalidraw-surface', () => ({
  ExcalidrawSurface: (props: { identityId?: string }) =>
    createElement('excalidraw-stub', { 'data-mock-excalidraw': props.identityId ?? '' }),
  CanvasEngineSwitcher: () => createElement('engine-switcher-stub')
}))

vi.mock('./PropertiesPanel', () => ({
  PropertiesPanel: () => createElement('properties-stub')
}))

vi.mock('../../../design/svg/use-svg-artifact-status-monitor', () => ({
  useSvgArtifactStatusMonitor: () => undefined
}))

vi.mock('../../../whiteboard/use-apply-excalidraw-live', () => ({
  useApplyExcalidrawLive: () => undefined
}))

vi.mock('../../../design/canvas/use-apply-shape-ops-live', () => ({
  useApplyShapeOpsLive: () => undefined
}))

vi.mock('../../../design/canvas/screen-artifact-bridge', () => ({
  setScreenCreationFactory: () => undefined
}))

vi.mock('../../../design/canvas/canvas-export', () => ({
  exportActiveCanvasToWorkspace: async () => ({ ok: true })
}))

vi.mock('../../../design/design-board', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../design/design-board')>()
  return {
    ...actual,
    ensureDesignBoardArtifact: vi.fn(async () => null)
  }
})

const now = '2026-08-01T00:00:00.000Z'

function canvasArtifact(id: string, updatedAt: string): DesignArtifact {
  return {
    id,
    kind: 'canvas',
    title: `Board ${id}`,
    relativePath: `.kun-design/doc-a/${id}/canvas.json`,
    createdAt: now,
    updatedAt,
    versions: [{ id: `${id}-v1`, relativePath: `.kun-design/doc-a/${id}/canvas.json`, createdAt: now, summary: '' }]
  }
}

function setDocumentWithBoards(artifacts: DesignArtifact[], engine?: DesignDocument['engine']): void {
  const document: DesignDocument = {
    id: 'doc-a',
    title: 'Doc A',
    createdAt: now,
    updatedAt: now,
    order: 0,
    artifacts,
    activeArtifactId: null,
    ...(engine ? { engine } : {})
  }
  useDesignWorkspaceStore.setState({
    workspaceRoot: '/workspace',
    documents: [document],
    activeDocumentId: document.id,
    artifacts,
    activeArtifactId: null,
    settingsLoaded: true,
    drawingCreationOpen: false,
    drawingCreationDocumentId: null
  })
}

let mountedView: ReactTestRenderer | undefined

async function render(element: ReturnType<typeof createElement>): Promise<ReactTestRenderer> {
  await act(async () => {
    mountedView = create(element)
  })
  return mountedView!
}

describe('DesignDocumentCanvasSurface', () => {
  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  })

  afterEach(async () => {
    await act(async () => mountedView?.unmount())
    mountedView = undefined
    useDesignWorkspaceStore.getState().resetWorkspace()
  })

  it('keeps the same viewport across messages and old cards, and selects only the other thread’s board on navigation', async () => {
    const initialChat = useChatStore.getState()
    const initialSurface = useCodeCanvasDesignSurface.getState()
    const workspaceRoot = '/workspace'
    const documents = ['a', 'b'].map((threadId): DesignDocument => {
      const id = threadDocumentId(threadId)
      const board = canvasArtifact(threadBoardId(id), now)
      board.relativePath = `.kun-design/${id}/${board.id}/canvas.json`
      return { id, title: threadId, createdAt: now, updatedAt: now, order: 0, artifacts: [board], activeArtifactId: board.id }
    })
    const [a, b] = documents
    useChatStore.setState({ activeThreadId: 'a', blocks: [], threads: [], threadLoadingId: null })
    useDesignWorkspaceStore.setState({ workspaceRoot, settingsLoaded: true, documents,
      activeDocumentId: b.id, artifacts: b.artifacts, activeArtifactId: b.activeArtifactId })
    useCodeCanvasDesignSurface.setState({ surface: null })
    const panel = (activeThreadId: string, busy = false) => createElement(CodeCanvasPanel, {
      workspaceRoot, activeThreadId, busy, onCollapse: () => {}
    })
    const artifactId = threadScreenId(a.id, 'Inbox')
    const open = (title: string, live: boolean) => openAgentDesignCanvas({
      threadId: 'a', workspaceRoot, live,
      request: { status: 'ready', title, documentId: a.id, screenCount: 1, screens: [{
        name: 'Inbox', artifactId, width: 1280, height: 800, relativePath: `.kun-design/${a.id}/${artifactId}/v1.html`
      }] }
    })
    const view = await render(panel('a'))
    const viewport = () => view.root.findByProps({ 'data-surface': 'design' })
    try {
      expect(view.root.findAllByProps({ 'data-board-learning': true })).toHaveLength(0)
      const mounted = viewport()
      expect(mounted.props['data-artifact-id']).toBe(a.activeArtifactId)
      await act(async () => { await open('First', true) })
      await act(async () => {
        useChatStore.setState({ blocks: [{ kind: 'user', id: 'msg2', text: 'Revise this board' }] })
        view.update(panel('a', true))
        await open('New title', true)
      })
      await act(async () => { await open('First', false) })
      expect(viewport()).toBe(mounted)
      expect(useDesignWorkspaceStore.getState().artifacts.map(item => item.id).sort()).toEqual([a.activeArtifactId, artifactId].sort())
      for (const [threadId, expected] of [['b', b], ['a', a]] as const) {
        await act(async () => {
          useChatStore.setState({ activeThreadId: threadId, blocks: [] })
          view.update(panel(threadId))
        })
        expect(viewport().props['data-artifact-id']).toBe(expected.activeArtifactId)
        expect(useDesignWorkspaceStore.getState().activeDocumentId).toBe(expected.id)
      }
      expect(useDesignWorkspaceStore.getState().artifacts.some(item => item.id === artifactId)).toBe(true)
      expect(useDesignWorkspaceStore.getState().documents).toHaveLength(2)
    } finally {
      await act(async () => {
        useChatStore.setState(initialChat, true)
        useCodeCanvasDesignSurface.setState(initialSurface, true)
      })
    }
  })

  it('keeps canvas replay disabled until the authoritative document key loads', () => {
    expect(canvasDocumentReadyForRuntime('/workspace/doc/board', null)).toBe(false)
    expect(canvasDocumentReadyForRuntime('/workspace/doc/board', '/workspace/doc/other')).toBe(false)
    expect(canvasDocumentReadyForRuntime('/workspace/doc/board', '/workspace/doc/board')).toBe(true)
  })

  it('picks the most recently updated board when no board is pinned', async () => {
    setDocumentWithBoards([
      canvasArtifact('board-old', '2026-08-01T00:00:00.000Z'),
      canvasArtifact('board-new', '2026-08-02T00:00:00.000Z')
    ])
    const view = await render(createElement(DesignDocumentCanvasSurface, {
      workspaceRoot: '/workspace',
      documentId: 'doc-a',
      activeThreadId: null
    }))
    expect(view.root.findByProps({ 'data-artifact-id': 'board-new' })).toBeTruthy()
  })

  it('renders the pinned board when boardArtifactId is provided', async () => {
    setDocumentWithBoards([
      canvasArtifact('board-old', '2026-08-01T00:00:00.000Z'),
      canvasArtifact('board-new', '2026-08-02T00:00:00.000Z')
    ])
    const view = await render(createElement(DesignDocumentCanvasSurface, {
      workspaceRoot: '/workspace',
      documentId: 'doc-a',
      activeThreadId: null,
      boardArtifactId: 'board-old'
    }))
    expect(view.root.findByProps({ 'data-artifact-id': 'board-old' })).toBeTruthy()
    expect(view.root.findAllByProps({ 'data-artifact-id': 'board-new' })).toHaveLength(0)
  })

  it('shows an unavailable state instead of switching boards when the pinned board is missing', async () => {
    setDocumentWithBoards([canvasArtifact('board-new', '2026-08-02T00:00:00.000Z')])
    const view = await render(createElement(DesignDocumentCanvasSurface, {
      workspaceRoot: '/workspace',
      documentId: 'doc-a',
      activeThreadId: null,
      boardArtifactId: 'board-missing'
    }))
    expect(JSON.stringify(view.toJSON())).toContain('The whiteboard bound to this Design task is unavailable.')
    expect(view.root.findAllByProps({ 'data-artifact-id': 'board-new' })).toHaveLength(0)
  })

  it('hosts Excalidraw instead of ShapeOps when the drawing engine is excalidraw', async () => {
    setDocumentWithBoards([canvasArtifact('board-new', '2026-08-02T00:00:00.000Z')], 'excalidraw')
    const view = await render(createElement(DesignDocumentCanvasSurface, {
      workspaceRoot: '/workspace',
      documentId: 'doc-a',
      activeThreadId: 'main',
      conversation: true
    }))
    expect(view.root.findAllByProps({ 'data-board-learning': true })).toHaveLength(0)
    expect(view.root.findByProps({ 'data-mock-excalidraw': 'doc-a' })).toBeTruthy()
    expect(view.root.findByProps({ 'data-canvas-engine': 'excalidraw' })).toBeTruthy()
    expect(JSON.stringify(view.toJSON())).not.toContain('canvas-viewport-stub')
    expect(JSON.stringify(view.toJSON())).not.toContain('properties-stub')
  })
})
