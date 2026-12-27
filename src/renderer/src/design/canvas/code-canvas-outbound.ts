import { validateHtmlElementReference } from '../html-element-reference-validation'
import { defaultFrameSizeForDesignTarget, type DesignContext } from '../design-context'
import { buildCodeCanvasTurnPrompt } from '../design-turn-prompt'
import { formatHtmlElementContextLines } from '../design-turn-prompt/html-and-canvas'
import type { DesignHtmlElementContext } from '../design-composer-context'
import { peekLastCanvasOpErrors } from './apply-shape-ops'
import type { CanvasSnapshot } from './canvas-snapshot'
import type { CanvasDocument, ViewBox } from './canvas-types'
import {
  codeCanvasErrorKey,
  loadCodeCanvasDesignSystemForPrompt,
  resolveCodeCanvasEngine,
  snapshotCodeCanvasForPrompt
} from './code-canvas'
import { prepareThreadWhiteboardForPrompt } from '../thread-whiteboard-runtime'
import type { DesignSystem } from './design-system-types'
import type { OpError } from './shape-ops'
import { excalidrawScenePath, resolveExcalidrawSceneForPrompt } from '../../whiteboard/excalidraw-persistence'

export type CodeCanvasOutboundDeps = {
  snapshotForPrompt?: typeof snapshotCodeCanvasForPrompt
  loadDesignSystemForPrompt?: typeof loadCodeCanvasDesignSystemForPrompt
  takeLastErrors?: (key: string) => OpError[]
  peekLastErrors?: (key: string) => OpError[]
}

export type BuildCodeCanvasOutboundTextOptions = CodeCanvasOutboundDeps & {
  baseText: string
  canvasBrief: string
  workspaceRoot: string
  threadId?: string | null
  currentDocument: CanvasDocument
  currentDocumentKey?: string | null
  selectedIds: ReadonlySet<string>
  viewBox: ViewBox
  designContext: DesignContext
  htmlElementContext?: DesignHtmlElementContext | null
}

async function readCodeCanvasSnapshot(
  options: BuildCodeCanvasOutboundTextOptions
): Promise<CanvasSnapshot | undefined> {
  if (!options.threadId) return undefined
  const snapshotForPrompt = options.snapshotForPrompt ?? snapshotCodeCanvasForPrompt
  return snapshotForPrompt({
    workspaceRoot: options.workspaceRoot,
    threadId: options.threadId,
    currentDocument: options.currentDocument,
    currentDocumentKey: options.currentDocumentKey,
    selectedIds: options.selectedIds,
    viewBox: options.viewBox,
    defaultScreenSize: defaultFrameSizeForDesignTarget(options.designContext.designTarget)
  })
}

async function readCodeCanvasDesignSystem(
  options: BuildCodeCanvasOutboundTextOptions
): Promise<DesignSystem | undefined> {
  if (!options.threadId) return undefined
  const loadDesignSystemForPrompt =
    options.loadDesignSystemForPrompt ?? loadCodeCanvasDesignSystemForPrompt
  return loadDesignSystemForPrompt({
    workspaceRoot: options.workspaceRoot,
    threadId: options.threadId
  })
}

export async function buildCodeCanvasOutboundText(
  options: BuildCodeCanvasOutboundTextOptions
): Promise<string> {
  const board = options.threadId
    ? await prepareThreadWhiteboardForPrompt(options.workspaceRoot, options.threadId)
    : null
  const engine = options.threadId
    ? await resolveCodeCanvasEngine(options.workspaceRoot, options.threadId)
    : 'kun'
  if (engine === 'excalidraw') {
    const scene = board
      ? await resolveExcalidrawSceneForPrompt(board.workspaceRoot, board.documentId, '.kun-design')
      : null
    return `${options.baseText}\n\n${buildCodeCanvasTurnPrompt({
      workspaceRoot: options.workspaceRoot,
      text: options.canvasBrief,
      canvasEngine: 'excalidraw',
      ...(board
        ? { excalidrawScenePath: excalidrawScenePath(board.documentId, '.kun-design') }
        : {}),
      ...(scene ? { excalidrawScene: scene } : {})
    })}`
  }
  const snapshot = await readCodeCanvasSnapshot(options)
  const canvasFeedbackKey = options.threadId ? codeCanvasErrorKey(options.workspaceRoot, options.threadId) : undefined
  const canvasDesignSystem = await readCodeCanvasDesignSystem(options)
  const previousOpErrors = canvasFeedbackKey
    ? (options.peekLastErrors ?? options.takeLastErrors ?? peekLastCanvasOpErrors)(canvasFeedbackKey)
    : undefined
  const canvasPrompt = buildCodeCanvasTurnPrompt({
    workspaceRoot: options.workspaceRoot,
    text: options.canvasBrief,
    designContext: options.designContext,
    ...(previousOpErrors ? { previousOpErrors } : {}),
    ...(canvasFeedbackKey ? { canvasFeedbackKey } : {}),
    ...(canvasDesignSystem ? { canvasDesignSystem } : {}),
    ...(snapshot ? { canvasSnapshot: snapshot } : {})
  })
  await validateHtmlElementReference(options.htmlElementContext)
  const elementLines = formatHtmlElementContextLines(options.htmlElementContext ?? undefined)
  const elementBlock = elementLines.length > 0 ? `\n\n${elementLines.join('\n')}` : ''
  return `${options.baseText}\n\n${canvasPrompt}${elementBlock}`
}
