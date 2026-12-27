import { afterEach, describe, expect, it, vi } from 'vitest'
import type { QueuedUserMessage, SendMessageOverrides } from '../store/chat-store-message-types'
import { canvasDocumentKey } from './canvas/canvas-persistence'
import { useCanvasShapeStore } from './canvas/canvas-shape-store'
import { createEmptyDocument, createHtmlFrameShape } from './canvas/canvas-types'
import { submitDesignTurn } from './design-turn-submit'
import type { DesignArtifact } from './design-types'
import { useDesignWorkspaceStore } from './design-workspace-store'
import { focusedBoardOwner } from './focused-board-turn'

const workspaceRoot = '/workspace'
const documentId = 'draw'
const documentKey = canvasDocumentKey(workspaceRoot, 'board', '.kun-design/draw')
const path = '.kun-design/draw/part/v1.html'
const next = '.kun-design/draw/part/v2.html'
const board: DesignArtifact = {
  kind: 'canvas', id: 'board', title: 'Board', relativePath: '.kun-design/draw/board/canvas.json',
  createdAt: '', updatedAt: '', versions: []
}
const part: DesignArtifact = {
  ...board, kind: 'html', id: 'part', title: 'Plate', relativePath: path,
  versions: [{ id: 'part-v1', relativePath: path, summary: '', createdAt: '' }]
}
function fixture() {
  const document = createEmptyDocument()
  const frame = createHtmlFrameShape('Plate', 0, 0, part.id, 'desktop', 'part-v1')
  document.objects[frame.id] = { ...frame, parentId: document.rootId }
  document.objects[document.rootId].children.push(frame.id)
  useCanvasShapeStore.getState().loadDocument(document, documentKey)
  const reservation = {
    preparedArtifact: { ...part, relativePath: next },
    validate: vi.fn(async () => {}), commit: vi.fn(async () => {}), rollback: vi.fn(async () => {})
  }
  const prepareHtmlTurn = vi.fn(async () => ({
    artifactId: part.id, relativePath: next, basePath: path,
    designMdPath: '.kun-design/draw/part/DESIGN.md', reservation
  }))
  useDesignWorkspaceStore.setState({ workspaceRoot, activeDocumentId: documentId, activeArtifactId: board.id,
    artifacts: [part, board], drawingCreationOpen: false, prepareHtmlTurn })
  const current = vi.fn(() => true)
  return { view: { documentId, documentKey, path, current, sculta: true }, frame, reservation, prepareHtmlTurn }
}

afterEach(() => {
  useCanvasShapeStore.getState().resetDocument()
  useDesignWorkspaceStore.setState(useDesignWorkspaceStore.getInitialState())
})

describe('focused assistant', () => {
  it('refuses a stale version, another canvas, a removed frame, and a read-only view', () => {
    const { view, frame } = fixture()
    expect(focusedBoardOwner(view, frame.id)).toBe('board')
    expect(focusedBoardOwner({ ...view, path: next }, frame.id)).toBeUndefined()
    expect(focusedBoardOwner({ ...view, documentKey: 'other' }, frame.id)).toBeUndefined()
    expect(focusedBoardOwner(view, 'missing')).toBeUndefined()
    expect(focusedBoardOwner({ ...view, current: () => false }, frame.id)).toBeUndefined()
    useDesignWorkspaceStore.setState({ artifacts: [board, { ...part, relativePath: next }] })
    expect(focusedBoardOwner(view, frame.id)).toBeUndefined()
  })

  it.each(['current', 'preparing', 'queued'])('reserves a new model version and checks focus at admission: %s', async stage => {
    const { view, frame, reservation, prepareHtmlTurn } = fixture()
    const sendMessage = vi.fn(async (_prompt: string, _mode?: string, options?: SendMessageOverrides) => {
      if (stage === 'queued') view.current.mockReturnValue(false)
      await options?.beforeRuntimeAdmission?.({ guiDesignArtifact: options.guiDesignArtifact } as QueuedUserMessage, workspaceRoot)
      return true
    })
    const result = await submitDesignTurn({
      source: 'user', promptText: 'Change the bore', displayText: 'Change the bore',
      workspaceRoot, boardArtifactId: board.id, explicitScreenShapeId: frame.id, focusedBoard: view,
      sendMessage, resolveProviderId: () => 'kun', focusError: 'stale',
      prepareTurnFiles: async () => {
        if (stage === 'preparing') view.current.mockReturnValue(false)
        return { ok: true, notesWritten: false }
      },
      buildPromptPayload: async options => ({ prompt: options.promptText, promptState: options.promptState })
    })
    expect(prepareHtmlTurn).toHaveBeenCalledWith('Change the bore', expect.objectContaining({
      artifactId: 'part', baseVersionId: 'part-v1', deferCommit: true
    }))
    if (stage === 'current') {
      expect(result.status).toBe('sent')
      expect(sendMessage).toHaveBeenCalledWith(expect.stringContaining('Sculta'), 'agent', expect.objectContaining({
        displayText: 'Change the bore', guiDesignArtifact: expect.objectContaining({ relativePath: next })
      }))
      expect(reservation.commit).toHaveBeenCalledOnce()
      expect(reservation.rollback).not.toHaveBeenCalled()
    } else {
      expect(result).toEqual({ status: 'file-error', message: 'stale' })
      expect(sendMessage).toHaveBeenCalledTimes(stage === 'queued' ? 1 : 0)
      expect(reservation.rollback).toHaveBeenCalledOnce()
      expect(reservation.commit).not.toHaveBeenCalled()
    }
  })
})
