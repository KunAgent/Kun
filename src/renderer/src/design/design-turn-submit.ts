import { focusedBoardOwner, SCULTA_EDIT_CONTEXT, type FocusedBoard } from './focused-board-turn'
import { unavailableBoardFiles } from './canvas/board-files'
import { workspaceRootScopeKey } from '../lib/workspace-path'
import { validateHtmlElementReference } from './html-element-reference-validation'
import { bindPatternVersion } from './patterns/binding'
import { patternForBrief } from './design-turn-prompt/pattern'
import type { AttachmentReference } from '../agent/types'
import type { SendMessageOverrides } from '../store/chat-store-types'
import { canvasOpErrorKey, takeLastCanvasOpErrors } from './canvas/apply-shape-ops'
import { useCanvasSelectionStore } from './canvas/canvas-selection-store'
import { useCanvasShapeStore } from './canvas/canvas-shape-store'
import { useCanvasViewportStore } from './canvas/canvas-viewport-store'
import { resolveGeneratedImagePlacementTarget } from './canvas/canvas-generated-image-replay'
import { useDesignSystemStore } from './canvas/design-system-store'
import {
  ensureDesignBoardArtifact,
  findDesignBoardArtifact,
  findDesignBoardArtifactById
} from './design-board'
import type { DesignHtmlElementContext } from './design-composer-context'
import { useProjectDesignSystemStore } from './canvas/project-design-system-store'
import type { DesignArtifact } from './design-types'
import { designDocumentResolvedEngine } from './design-types'
import { resolveExcalidrawSceneForPrompt, excalidrawScenePath } from '../whiteboard/excalidraw-persistence'
import {
  buildDesignTurnSendOverrides,
  reservedHtmlArtifactContext,
  type DesignTurnPromptState
} from './design-turn-dispatch'
import {
  buildDesignTurnPromptPayload,
  type BuildDesignTurnPromptPayloadOptions,
  type DesignTurnPromptPayload
} from './design-turn-prompt/payload'
import {
  prepareDesignTurnFiles,
  type PrepareDesignTurnFilesOptions,
  type PrepareDesignTurnFilesResult
} from './design-turn-prompt/setup'
import {
  resolveDesignTurnTarget,
  type ResolvedDesignTurnTarget
} from './design-turn-prompt/target'
import { useDesignTokensStore } from './design-tokens-store'
import { useDesignWorkspaceStore } from './design-workspace-store'
import type { DesignWorkspaceState } from './design-workspace-store-types'
import type {
  DesignDocumentTarget,
  DesignTaskProfileInput
} from '../agent/design-task-profile'
import {
  applyDesignTaskProfileContract,
  designContextFromTaskProfile
} from './design-task-profile-input'

/** Where a design prompt came from; repairs keep their own source tag. */
export type DesignPromptSource = 'user' | 'auto-quality-repair' | 'manual-quality-repair'

export type DesignTurnSubmitSendMessage = (
  text: string,
  mode?: string,
  overrides?: SendMessageOverrides
) => Promise<boolean>

export type SubmitDesignTurnResult =
  | { status: 'sent'; target: ResolvedDesignTurnTarget['target']; clearAttachments: boolean }
  | { status: 'send-failed'; target: ResolvedDesignTurnTarget['target'] }
  | { status: 'missing-board' }
  | { status: 'file-error'; message: string }

type StoreGetter<T> = () => T

export type SubmitDesignTurnDeps = {
  getDesignState?: StoreGetter<DesignWorkspaceState>
  getCanvasShapeState?: typeof useCanvasShapeStore.getState
  getCanvasSelectionState?: typeof useCanvasSelectionStore.getState
  getCanvasViewportState?: typeof useCanvasViewportStore.getState
  getDesignSystemState?: typeof useDesignSystemStore.getState
  getDesignTokensState?: typeof useDesignTokensStore.getState
  ensureBoardArtifact?: typeof ensureDesignBoardArtifact
  resolveTarget?: typeof resolveDesignTurnTarget
  prepareTurnFiles?: (options: PrepareDesignTurnFilesOptions) => Promise<PrepareDesignTurnFilesResult>
  buildPromptPayload?: (options: BuildDesignTurnPromptPayloadOptions) => Promise<DesignTurnPromptPayload>
  takeLastCanvasErrors?: typeof takeLastCanvasOpErrors
}

export type SubmitDesignTurnOptions = SubmitDesignTurnDeps & {
  promptText: string
  displayText: string
  workspaceRoot: string
  source: DesignPromptSource
  sendMessage: DesignTurnSubmitSendMessage
  resolveProviderId: (model: string) => string
  model?: string
  providerId?: string
  reasoningEffort?: string
  serviceTier?: 'priority' | 'ultrafast'
  expectedThreadId?: string
  attachmentIds?: string[]
  attachments?: AttachmentReference[]
  suppressedIds?: ReadonlySet<string>
  htmlElementContext?: DesignHtmlElementContext | null
  focusedBoard?: FocusedBoard
  focusError?: string
  explicitScreenShapeId?: string | null
  explicitSvgArtifactId?: string | null
  imageEditReferencePath?: string
  designTaskProfileForTarget?: (target: DesignDocumentTarget) => DesignTaskProfileInput
  /**
   * When a locked task cannot rebuild an identity profile, omit both
   * designProfile and designDocumentTarget so admission reuses the lock.
   */
  omitDesignProfileWhenUnavailable?: boolean
  /**
   * Board pinned by a locked task target. When present the board is resolved by
   * id and a missing board is reported instead of re-selecting the most
   * recently updated canvas artifact.
   */
  boardArtifactId?: string
  waitForRuntimeAdmission?: boolean
  /** Agent-started passes render as a notice instead of a user bubble. */
  messageSource?: 'design_continuation'
  /** Called after local preparation but immediately before the runtime request. */
  onBeforeSend?: () => void | Promise<void>
}

export async function submitDesignTurn(
  options: SubmitDesignTurnOptions
): Promise<SubmitDesignTurnResult> {
  const getDesignState = options.getDesignState ?? useDesignWorkspaceStore.getState
  const getCanvasShapeState = options.getCanvasShapeState ?? useCanvasShapeStore.getState
  const getCanvasSelectionState = options.getCanvasSelectionState ?? useCanvasSelectionStore.getState
  const getCanvasViewportState = options.getCanvasViewportState ?? useCanvasViewportStore.getState
  const getDesignSystemState = options.getDesignSystemState ?? useDesignSystemStore.getState
  const getDesignTokensState = options.getDesignTokensState ?? useDesignTokensStore.getState
  const ensureBoard = options.ensureBoardArtifact ?? ensureDesignBoardArtifact
  const resolveTarget = options.resolveTarget ?? resolveDesignTurnTarget
  const prepareTurn = options.prepareTurnFiles ?? prepareDesignTurnFiles
  const buildPayload = options.buildPromptPayload ?? buildDesignTurnPromptPayload
  const takeCanvasErrors = options.takeLastCanvasErrors ?? takeLastCanvasOpErrors

  const initialDesignState = getDesignState()
  const turnContext = {
    workspaceRoot: initialDesignState.workspaceRoot || options.workspaceRoot,
    documentId: initialDesignState.activeDocumentId,
    boardArtifactId: options.boardArtifactId
  }
  const fail = (message: string): SubmitDesignTurnResult => {
    if ((getDesignState().workspaceRoot || options.workspaceRoot) === options.workspaceRoot) getDesignState().setFileError(message)
    return { status: 'file-error', message }
  }
  let boardArtifact: (DesignArtifact & { kind: 'canvas' }) | null = null
  const contextMatches = (boardId?: string): boolean => {
    const state = getDesignState()
    if (
      !turnContext.documentId ||
      (state.workspaceRoot || options.workspaceRoot) !== turnContext.workspaceRoot ||
      state.activeDocumentId !== turnContext.documentId
    ) {
      return false
    }
    if (!boardId) return true
    // A locked board compares against the resolved target id; an unlocked
    // target re-selects the current board so a board swap during the async
    // ensure step is still detected.
    if (turnContext.boardArtifactId) return boardArtifact?.id === boardId
    return findDesignBoardArtifact(state.artifacts)?.id === boardId
  }
  const contextError = 'Design turn was cancelled because the active workspace or drawing changed.'
  if (!turnContext.documentId || !contextMatches()) return fail(contextError)

  let latestDesignState = initialDesignState
  boardArtifact = turnContext.boardArtifactId
    ? findDesignBoardArtifactById(latestDesignState.artifacts, turnContext.boardArtifactId)
    : findDesignBoardArtifact(latestDesignState.artifacts)
  try {
    if (!boardArtifact) {
      // A locked board that no longer exists must fail loudly instead of
      // silently retargeting the task to a different whiteboard.
      if (turnContext.boardArtifactId) return { status: 'missing-board' }
      boardArtifact = await ensureBoard(options.workspaceRoot, turnContext.documentId)
      if (!contextMatches(boardArtifact?.id)) return fail(contextError)
      latestDesignState = getDesignState()
    }
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error))
  }
  if (!boardArtifact) return { status: 'missing-board' }
  const activeDocument = latestDesignState.documents.find((item) => item.id === turnContext.documentId)
  const canvasEngine = activeDocument ? designDocumentResolvedEngine(activeDocument) : 'kun'
  const designDocumentTarget = {
    documentId: turnContext.documentId,
    boardArtifactId: boardArtifact.id
  }
  const designProfile = options.designTaskProfileForTarget?.(designDocumentTarget)
  const omitLockedProfile = Boolean(options.omitDesignProfileWhenUnavailable && !designProfile)
  const turnDesignContext = designProfile
    ? designContextFromTaskProfile(designProfile)
    : latestDesignState.designContext
  const targetWorkspaceState = designProfile
    ? { ...latestDesignState, designContext: turnDesignContext }
    : latestDesignState

  const canvasDoc = getCanvasShapeState().document
  const view = options.focusedBoard
  const focusError = options.focusError || contextError
  const stillFocused = () => !view || focusedBoardOwner(view, options.explicitScreenShapeId ?? undefined) === boardArtifact?.id
  if (!stillFocused()) return fail(focusError)
  const selectedShapeIds = view && options.explicitScreenShapeId ? new Set([options.explicitScreenShapeId]) : getCanvasSelectionState().selectedIds
  const designImagePlacementTarget = canvasEngine !== 'excalidraw' && designProfile?.outputMedium === 'image'
    ? resolveGeneratedImagePlacementTarget({
        document: canvasDoc,
        selectedIds: selectedShapeIds,
        userText: options.displayText || options.promptText
      })
    : null
  let resolvedTarget: ResolvedDesignTurnTarget
  try {
    resolvedTarget = canvasEngine === 'excalidraw' ? {
      target: 'canvas', artifactRelativePath: boardArtifact.relativePath, visibleTargets: [], targetAutoRepairKey: ''
    } : await resolveTarget({
      promptText: options.promptText,
      workspaceState: view ? { ...targetWorkspaceState, activeArtifactId: boardArtifact.id } : targetWorkspaceState,
      boardArtifact,
      canvasDocument: canvasDoc,
      selectedShapeIds,
      suppressedIds: options.suppressedIds,
      htmlElementContext: options.htmlElementContext,
      explicitScreenShapeId: options.explicitScreenShapeId,
      explicitSvgArtifactId: options.explicitSvgArtifactId,
      viewBox: getCanvasViewportState().vbox
    })
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error))
  }
  const { reservation } = resolvedTarget
  const turnArtifacts = () => getDesignState().artifacts.map(item =>
    reservation && item.id === reservation.preparedArtifact.id ? reservation.preparedArtifact : item)
  const failAfterResolve = async (message: string): Promise<SubmitDesignTurnResult> => {
    try {
      if (reservation) await reservation.rollback()
      else await resolvedTarget.rollbackPreparedVersion?.()
    } catch (rollbackError) {
      const detail = rollbackError instanceof Error ? rollbackError.message : String(rollbackError)
      return fail(`${message} Rollback failed: ${detail}`)
    }
    return fail(message)
  }
  if (!contextMatches(boardArtifact.id)) return failAfterResolve(contextError)

  if (view && (!stillFocused() || !reservation || resolvedTarget.target !== 'screen' ||
      resolvedTarget.basePath !== view.path || resolvedTarget.artifactRelativePath === view.path)) {
    return failAfterResolve(focusError)
  }
  let turnFiles: PrepareDesignTurnFilesResult
  try {
    turnFiles = await prepareTurn({
      workspaceRoot: options.workspaceRoot,
      promptText: options.promptText,
      resolvedTarget,
      artifacts: turnArtifacts(),
      designContext: turnDesignContext
    })
  } catch (error) {
    return failAfterResolve(error instanceof Error ? error.message : String(error))
  }
  if (!contextMatches(boardArtifact.id)) return failAfterResolve(contextError)
  if (!turnFiles.ok) {
    return failAfterResolve(turnFiles.message)
  }

  const livePromptState = { ...getDesignState(), artifacts: turnArtifacts() }
  const snapshot = designProfile && !resolvedTarget.svgArtifactId &&
    (resolvedTarget.target === 'html' || resolvedTarget.target === 'screen')
    ? patternForBrief(turnDesignContext.patternSnapshot, options.promptText)
    : undefined
  const promptState = designProfile
    ? {
        ...livePromptState,
        designContext: { ...turnDesignContext, patternSnapshot: snapshot },
        // This mutable workspace preference is intentionally not allowed to
        // restyle an already profiled task.
        generationPrompt: ''
      }
    : livePromptState.designContext.patternSnapshot
      ? { ...livePromptState, designContext: { ...livePromptState.designContext, patternSnapshot: undefined } }
      : livePromptState
  const projectDesignMd = useProjectDesignSystemStore.getState()
  const canvasErrorKey = canvasOpErrorKey(options.workspaceRoot, promptState.activeDocumentId, boardArtifact.id)
  const excalidrawScene = canvasEngine === 'excalidraw' && turnContext.documentId
    ? await resolveExcalidrawSceneForPrompt(
        options.workspaceRoot,
        turnContext.documentId,
        '.kun-design'
      )
    : null
  // Kun attaches the stable page rules to reserved HTML page turns and the
  // canvas reference to Design canvas turns, so those prompts stay short.
  const reservedHtml = !resolvedTarget.svgArtifactId &&
    (resolvedTarget.target === 'screen' || resolvedTarget.target === 'html')
    ? reservedHtmlArtifactContext(resolvedTarget)
    : undefined
  const runtimeModePolicy = Boolean(reservedHtml) ||
    (resolvedTarget.target === 'canvas' && canvasEngine !== 'excalidraw')
  let promptPayload: DesignTurnPromptPayload
  try {
    promptPayload = await buildPayload({
      target: resolvedTarget.target,
      mode: (options.attachmentIds?.length ?? 0) > 0 ? 'image' : 'text',
      ...(runtimeModePolicy ? { runtimeModePolicy: true } : {}),
      promptText: view?.sculta ? `${SCULTA_EDIT_CONTEXT}\n${options.promptText}` : options.promptText,
      artifactRelativePath: resolvedTarget.artifactRelativePath,
      workspaceRoot: options.workspaceRoot,
      promptState,
      boardArtifact,
      visibleTargets: resolvedTarget.visibleTargets,
      canvasDocument: canvasDoc,
      designSystem: getDesignSystemState().system,
      ...(projectDesignMd.workspaceRoot === options.workspaceRoot && projectDesignMd.status === 'ready' && projectDesignMd.sourceHash
        ? { projectDesignMdSourceHash: projectDesignMd.sourceHash }
        : {}),
      tokensByArtifact: getDesignTokensState().byArtifact,
      ...(resolvedTarget.designNotesPath ? { designNotesPath: resolvedTarget.designNotesPath } : {}),
      ...(resolvedTarget.basePath ? { basePath: resolvedTarget.basePath } : {}),
      ...(resolvedTarget.htmlArtifactId ? { htmlArtifactId: resolvedTarget.htmlArtifactId } : {}),
      ...(resolvedTarget.htmlElementContext ? { htmlElementContext: resolvedTarget.htmlElementContext } : {}),
      ...(canvasEngine === 'excalidraw'
        ? {
            canvasEngine: 'excalidraw' as const,
            ...(turnContext.documentId
              ? { excalidrawScenePath: excalidrawScenePath(turnContext.documentId, '.kun-design') }
              : {}),
            ...(excalidrawScene ? { excalidrawScene } : {})
          }
        : {
            ...(resolvedTarget.canvasSnapshot ? { canvasSnapshot: resolvedTarget.canvasSnapshot } : {}),
            ...(resolvedTarget.target === 'canvas' ? { previousOpErrors: takeCanvasErrors(canvasErrorKey) } : {})
          }),
      ...(resolvedTarget.htmlFrameContext ? { frameContext: resolvedTarget.htmlFrameContext } : {}),
      ...(resolvedTarget.selectedFrame ? { selectedFrame: resolvedTarget.selectedFrame } : {}),
      ...(options.imageEditReferencePath
        ? { imageEditReferencePath: options.imageEditReferencePath }
        : {})
    })
  } catch (error) {
    return failAfterResolve(error instanceof Error ? error.message : String(error))
  }
  if (!contextMatches(boardArtifact.id)) return failAfterResolve(contextError)
  const hasReferences = Boolean(promptPayload.referencePaths?.length)
  const validateReferences = async () => {
    if (!promptPayload.referencePaths?.length) return
    const missing = await unavailableBoardFiles(options.workspaceRoot, promptPayload.referencePaths)
    if (missing.size) throw new Error(`A design reference is unavailable: ${[...missing].join(', ')}. Please retry.`)
  }
  let admissionError: string | undefined
  const beforeRuntimeAdmission: SendMessageOverrides['beforeRuntimeAdmission'] = async (message, workspace) => {
    try {
      const target = message.guiDesignArtifact
      if ((workspace && workspaceRootScopeKey(workspace) !== workspaceRootScopeKey(options.workspaceRoot)) ||
          (reservation && (!target || target.relativePath !== reservation.preparedArtifact.relativePath ||
            target.artifactId !== reservation.preparedArtifact.id || target.kind !== reservation.preparedArtifact.kind))) {
        throw new Error('The queued design target changed. Please retry.')
      }
      await validateReferences()
      await reservation?.validate(true)
      // A queued turn can outlive its editor. Never apply a stale board draft.
      if (view && (!contextMatches(boardArtifact.id) || !stillFocused())) throw new Error(focusError)
    } catch (error) {
      admissionError = error instanceof Error ? error.message : String(error)
      throw error
    }
  }
  let sent: boolean
  try {
    await options.onBeforeSend?.()
    await validateReferences()
    await validateHtmlElementReference(resolvedTarget.htmlElementContext)
    await reservation?.validate()
    if (!contextMatches(boardArtifact.id)) return failAfterResolve(contextError)
    if (!stillFocused()) return failAfterResolve(focusError)
    sent = await options.sendMessage(
      designProfile
        ? applyDesignTaskProfileContract(promptPayload.prompt, designProfile)
        : promptPayload.prompt,
      'agent',
      buildDesignTurnSendOverrides({
        displayText: options.displayText,
        promptState: promptState as DesignTurnPromptState,
        resolveProviderId: options.resolveProviderId,
        ...(options.model ? { model: options.model } : {}),
        ...(options.providerId ? { providerId: options.providerId } : {}),
        ...(options.reasoningEffort ? { reasoningEffort: options.reasoningEffort } : {}),
        ...(options.serviceTier ? { serviceTier: options.serviceTier } : {}),
        ...(options.expectedThreadId ? { expectedThreadId: options.expectedThreadId } : {}),
        target: resolvedTarget.target,
        ...(canvasEngine === 'excalidraw' ? { canvasEngine: 'excalidraw' as const } : {}),
        ...(!omitLockedProfile && designProfile ? { designProfile, designDocumentTarget } : {}),
        ...(designImagePlacementTarget ? { designImagePlacementTarget } : {}),
        ...(reservation || hasReferences ? { beforeRuntimeAdmission } : {}),
        ...(options.waitForRuntimeAdmission || reservation || hasReferences ? { waitForRuntimeAdmission: true } : {}),
        ...(options.messageSource ? { messageSource: options.messageSource } : {}),
        attachmentIds: options.attachmentIds ?? [],
        attachments: options.attachments ?? [],
        ...(resolvedTarget.svgArtifactId ? {
          guiDesignArtifact: {
            kind: 'svg' as const,
            artifactId: resolvedTarget.svgArtifactId,
            relativePath: resolvedTarget.artifactRelativePath
          }
        } : reservedHtml ? { guiDesignArtifact: reservedHtml } : {})
      })
    )
  } catch (error) {
    return failAfterResolve(error instanceof Error ? error.message : String(error))
  }
  if (!sent) return failAfterResolve(admissionError ?? 'Design turn could not be sent.')
  // After runtime admission the file belongs to the running task. A sidecar
  // error must never roll back that file, or invite a duplicate dispatch.
  if (contextMatches(boardArtifact.id)) {
    if (resolvedTarget.nextIntentMode) getDesignState().setDesignIntentMode(resolvedTarget.nextIntentMode)
    if (getDesignState().activeArtifactId === latestDesignState.activeArtifactId) getDesignState().setActiveArtifact(boardArtifact.id)
  }
  try {
    await reservation?.commit()
  } catch (error) {
    if (contextMatches(boardArtifact.id)) getDesignState().setFileError(error instanceof Error ? error.message : String(error))
  }
  if (snapshot && contextMatches(boardArtifact.id)) {
    bindPatternVersion(getDesignState(), turnContext.documentId, resolvedTarget.artifactRelativePath, snapshot)
  }
  return {
    status: 'sent',
    target: resolvedTarget.target,
    clearAttachments: (options.attachmentIds?.length ?? 0) > 0
  }
}
