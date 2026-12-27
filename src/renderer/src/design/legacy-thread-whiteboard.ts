import { WORKSPACE_TEXT_PREVIEW_MAX_BYTES } from '@shared/workspace-file'
import { loadCanvasDocument, canvasDocPath, serializeCanvasDocument } from './canvas/canvas-persistence'
import { loadDesignSystem, designSystemPath, serializeDesignSystem } from './canvas/design-system-persistence'
import {
  CODE_CANVAS_ENGINE_FILE, excalidrawScenePath, loadExcalidrawScene,
  resolvePersistedCanvasEngine, serializeExcalidrawScene
} from '../whiteboard/excalidraw-persistence'
import type { DesignOpenRequestMetadata, DesignOpenScreenMetadata } from '../agent/design-open-request'
import { agentDesignArtifacts } from './agent-design-artifacts'
import { useDesignWorkspaceStore } from './design-workspace-store'
import { wasDesignArtifactRemoved } from './design-workspace-registry'
import { writeDesignWorkspaceFile } from './design-persistence-coordinator'
import { legacyDesignId, threadScreenId, threadBoardId, threadDocumentId } from './thread-whiteboard'
import type { CanvasEngine } from '../whiteboard/canvas-engine'

/** Read-only compatibility addresses. No live editor writes the old format. */
export const CODE_CANVAS_DIR = '.kun-canvas'
export const codeCanvasArtifactId = (threadId: string): string => `code-${threadId}`
export const codeCanvasThreadBaseDir = (threadId: string): string => `${CODE_CANVAS_DIR}/${codeCanvasArtifactId(threadId)}`
export const codeCanvasEnginePath = (threadId: string): string => `${codeCanvasThreadBaseDir(threadId)}/${CODE_CANVAS_ENGINE_FILE}`

/** Exclusive creation also protects an existing empty (intentionally cleared) board. */
export async function createMissingBoardFile(workspaceRoot: string, path: string, content: string): Promise<boolean> {
  const result = await window.kunGui.createWorkspaceFile({ workspaceRoot, path, content })
  if (result.ok) return true
  if (result.code === 'already_exists') return false
  throw new Error(result.message || `Cannot migrate ${path}`)
}

/** Copy the complete graph (including replay receipts, geometry and motion)
 * before the viewport can initialize an empty board. Leave the source intact. */
export async function migrateCodeWhiteboard(workspaceRoot: string, threadId: string): Promise<CanvasEngine> {
  if (!/^[\w.-]+$/.test(threadId) || typeof window === 'undefined' || !window.kunGui?.readWorkspaceFile) return 'kun'
  const documentId = threadDocumentId(threadId)
  const base = `.kun-design/${documentId}`
  const legacy = codeCanvasArtifactId(threadId)
  const [engine, canvas, system] = await Promise.all([
    resolvePersistedCanvasEngine(workspaceRoot, codeCanvasEnginePath(threadId)),
    loadCanvasDocument(workspaceRoot, legacy, CODE_CANVAS_DIR),
    loadDesignSystem(workspaceRoot, codeCanvasThreadBaseDir(threadId))
  ])
  if (system) await createMissingBoardFile(workspaceRoot, designSystemPath(base), serializeDesignSystem(system))
  if (engine === 'excalidraw') {
    const scene = await loadExcalidrawScene(workspaceRoot, legacy, CODE_CANVAS_DIR)
    if (scene) await createMissingBoardFile(workspaceRoot, excalidrawScenePath(documentId, '.kun-design'), serializeExcalidrawScene(scene))
  }
  if (canvas) await createMissingBoardFile(workspaceRoot, canvasDocPath(threadBoardId(documentId), base), serializeCanvasDocument(canvas))
  return engine
}

/** History is a source of missing *references*, not a stream of edits. Restrict
 * reads to files produced by this thread, even for a restored MCP transcript. */
export async function restoreThreadScreens(options: {
  root: string
  threadId: string
  documentId: string
  history: readonly DesignOpenRequestMetadata[]
  request?: DesignOpenRequestMetadata
  live: boolean
  active: () => boolean
}): Promise<void> {
  const { root, threadId, documentId, history, request, live, active } = options
  const store = useDesignWorkspaceStore.getState
  const sourceId = threadDocumentId(threadId)
  const screens = new Map<string, { screen: DesignOpenScreenMetadata; from: string; refresh: boolean }>()
  // Prefer the latest description but keep first insertion order. Clicking an
  // old card must not reapply old section labels, dimensions or revisions.
  const requests = request && (live || !history.some((item) => item.requestId === request.requestId))
    ? live ? [...history, request] : [request, ...history] : history
  for (const item of requests) {
    const from = item.documentId
    if (!from || (from !== sourceId && from !== legacyDesignId(threadId, item.title))) continue
    for (const screen of item.screens) {
      if (screen.artifactId !== threadScreenId(from, screen.name) ||
          screen.relativePath !== `.kun-design/${from}/${screen.artifactId}/v1.html`) continue
      const id = threadScreenId(documentId, screen.name)
      screens.set(id, { screen, from, refresh: live && item === request })
    }
  }
  for (const [id, { screen, from, refresh }] of screens) {
    if (!active()) return
    if (wasDesignArtifactRemoved(root, id)) continue
    const previous = store().artifacts.find((item) => item.id === id)
    if (previous && (previous.kind !== 'html' || (!refresh && !previous.reconstructed))) continue
    const relativePath = `.kun-design/${documentId}/${id}/v1.html`
    const legacy = from !== sourceId
    const old = store().documents.find((item) => item.id === from)?.artifacts.find((item) => item.id === screen.artifactId)
    if (relativePath !== screen.relativePath && (!previous || (refresh && !legacy))) {
      const read = await window.kunGui.readWorkspaceFile({
        workspaceRoot: root, path: screen.relativePath, maxBytes: WORKSPACE_TEXT_PREVIEW_MAX_BYTES
      })
      if (!active()) return
      if (!read.ok || read.truncated) continue
      if (legacy || !refresh) {
        await createMissingBoardFile(root, relativePath, read.content)
      } else {
        // An explicitly bound task may own a different document directory.
        const result = await writeDesignWorkspaceFile({ workspaceRoot: root, path: relativePath, content: read.content })
        if (!result.ok) throw new Error(result.message)
      }
    }
    if (!active()) return
    const existing = store().artifacts
    const current = existing.find((item) => item.id === id)
    if (current && (current.kind !== 'html' || (!refresh && !current.reconstructed))) continue
    // A crash can leave v1.html but no meta.json. Don't let a synthetic 420×340
    // tile with a hex title mask the real screen, or place later rows around it.
    const [artifact] = agentDesignArtifacts({
      documentId, title: screen.name, status: 'ready', screenCount: 1,
      screens: [{ ...screen, artifactId: id, relativePath }]
    }, existing.filter((item) => !item.reconstructed), new Date().toISOString())
    if (current?.reconstructed) {
      artifact.createdAt = current.createdAt
      artifact.versions = current.versions
      artifact.relativePath = current.relativePath
    }
    if (legacy && old?.node && !old.reconstructed && !previous) {
      // Preserve edited geometry unless another former document occupied it.
      const node = old.node
      const overlaps = existing.some((other) => other.kind !== 'canvas' && other.node &&
        node.x < other.node.x + other.node.width && other.node.x < node.x + node.width &&
        node.y < other.node.y + other.node.height && other.node.y < node.y + node.height)
      if (!overlaps) artifact.node = { ...node }
    }
    store().upsertArtifact(artifact)
  }
}
