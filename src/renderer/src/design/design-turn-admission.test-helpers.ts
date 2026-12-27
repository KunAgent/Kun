import { vi } from 'vitest'
import { createEmptyDocument, createHtmlFrameShape, createSvgFrameShape } from './canvas/canvas-types'
import { submitDesignTurn, type DesignTurnSubmitSendMessage, type SubmitDesignTurnOptions } from './design-turn-submit'
import type { DesignArtifact, DesignDocument } from './design-types'
import { useDesignWorkspaceStore as store } from './design-workspace-store'

export const workspaceRoot = '/turn-admission-test'
const createdAt = '2026-12-01T00:00:00.000Z'

/** Real target, store, preview, notes, prompt and admission. Only the file and
 * transport boundaries are in memory. All source and destination paths differ. */
export function designTurnFixture(kind: 'html' | 'svg' = 'html', pending = false) {
  const dir = '.kun-design/doc/page'
  const path = (n: number) => `${dir}/v${n}.${kind}`
  const notes = `${dir}/DESIGN.md`
  const meta = `${dir}/meta.json`
  const board: DesignArtifact = {
    id: 'board', title: 'Board', kind: 'canvas', createdAt, updatedAt: createdAt,
    relativePath: '.kun-design/doc/board/canvas.json', versions: []
  }
  const page: DesignArtifact = {
    id: 'page', title: 'Home', kind, createdAt, updatedAt: createdAt,
    relativePath: path(pending ? 1 : 2), previewStatus: pending ? 'pending' : 'ready',
    versions: (pending ? [1] : [2, 1]).map(n => ({
      id: `page-v${n}`, relativePath: path(n), createdAt, summary: `original ${n}`
    }))
  }
  const document: DesignDocument = {
    id: 'doc', title: 'Doc', createdAt, updatedAt: createdAt, order: 0,
    artifacts: [board, page], activeArtifactId: board.id
  }
  const canvas = createEmptyDocument()
  const frame = kind === 'html' ? createHtmlFrameShape('Home', 0, 0, page.id) : createSvgFrameShape('Home', 0, 0, page.id)
  frame.embeddedArtifact!.versionId = 'page-v1'
  frame.parentId = canvas.rootId
  canvas.objects[frame.id] = frame
  canvas.objects[canvas.rootId].children.push(frame.id)
  const source = kind === 'html' ? '<html><body>Original</body></html>' : '<svg><path d="M0 0"/></svg>'
  const files = new Map([[path(1), source], [meta, 'old metadata']])
  if (!pending) files.set(path(2), 'second revision')
  const truncated = new Set<string>()
  const modified = new Map<string, number>()
  const api = {
    readWorkspaceFile: async ({ path }: { path: string }) => files.has(path)
      ? { ok: true, path, mtimeMs: modified.get(path) ?? 1, content: files.get(path), truncated: truncated.has(path) }
      : { ok: false, code: 'not_found', message: 'not found' },
    listWorkspaceDirectory: async () => ({ ok: true, entries: [] }),
    createWorkspaceFile: vi.fn(async ({ path, content }: { path: string; content: string }) => {
      if (files.has(path)) return { ok: false, code: 'already_exists', message: 'File already exists.' }
      files.set(path, content)
      return { ok: true, path, createdAt }
    }),
    writeWorkspaceFile: vi.fn(async ({ path, content }: { path: string; content: string }) => {
      files.set(path, content)
      return { ok: true, path, savedAt: createdAt }
    }),
    deleteWorkspaceEntry: vi.fn(async ({ path }: { path: string }) => ({ ok: files.delete(path) }))
  }
  vi.stubGlobal('window', { kunGui: api })
  store.setState({
    workspaceRoot, activeDocumentId: document.id, documents: [document], artifacts: document.artifacts,
    activeArtifactId: board.id, designContext: { designTarget: 'web' }, fileError: null
  })
  const live = () => store.getState().artifacts.find(a => a.id === page.id)!
  const send = (sendMessage: DesignTurnSubmitSendMessage, hooks: Partial<SubmitDesignTurnOptions> = {}) => submitDesignTurn({
    workspaceRoot, source: 'user', promptText: 'Adjust the layout', displayText: 'Edit', sendMessage,
    resolveProviderId: () => 'test', getCanvasShapeState: () => ({ document: canvas }) as never,
    getCanvasSelectionState: () => ({ selectedIds: new Set([frame.id]) }) as never, ...hooks
  })
  return { files, modified, truncated, api, source, page, path, meta, notes, send, live, frame, canvas }
}
