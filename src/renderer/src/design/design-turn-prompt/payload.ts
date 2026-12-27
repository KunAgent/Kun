import { unavailableBoardFiles } from '../canvas/board-files'
import type { OpError } from '../canvas/shape-ops'
import type { CanvasDocument, CanvasShape } from '../canvas/canvas-types'
import { reviewSnapshot, type TurnSnapshot } from './board-context'
import { embeddedArtifactOf, isHtmlFrame } from '../canvas/canvas-types'
import { boardReferenceScope, hiddenBoardVersion, resolveBoardReview } from '../canvas/board-review'
import type { DesignSystem } from '../canvas/design-system-types'
import {
  designReviewBasePath,
  getDesignRuntimeQualityFindings,
  readReviewSource,
  reviewDesignHtmlVersion,
  type DesignHtmlQualityFinding
} from '../design-html-quality'
import {
  designSelectedContextLocations,
  type DesignComposerContextTarget,
  type DesignHtmlElementContext
} from '../design-composer-context'
import type { DesignArtifact } from '../design-types'
import type { DesignWorkspaceState } from '../design-workspace-store-types'
import type { DerivedTokens } from '../design-token-extract'
import { buildHtmlSiblingManifest, isPlaceholderDesignArtifact } from '../design-pages'
import { mergeDesignContextWithTokens } from '../design-context'
import { reviewStyleIntent } from '../html-quality/experience-rules'
import { requestsDesignPolish } from '../html-quality/polish'
import { buildDesignTurnPrompt } from './entry'
import type { DesignFrameContext, DesignTurnTarget, ScreenManifestEntry } from './shared'
import { buildPrototypeHref } from './shared'

type PromptWorkspaceState = Pick<
  DesignWorkspaceState,
  | 'artifacts'
  | 'assistantModel'
  | 'assistantProviderId'
  | 'designContext'
  | 'documents'
  | 'activeDocumentId'
  | 'generationPrompt'
>

export type BuildDesignTurnPromptPayloadOptions = {
  target: DesignTurnTarget
  mode: 'text' | 'image'
  promptText: string
  artifactRelativePath: string
  workspaceRoot: string
  promptState: PromptWorkspaceState
  boardArtifact: DesignArtifact
  visibleTargets: readonly DesignComposerContextTarget[]
  canvasDocument: CanvasDocument
  designSystem: DesignSystem
  projectDesignMdSourceHash?: string
  tokensByArtifact: Record<string, DerivedTokens>
  designNotesPath?: string
  basePath?: string
  htmlArtifactId?: string
  htmlElementContext?: DesignHtmlElementContext
  canvasSnapshot?: TurnSnapshot
  canvasEngine?: 'kun' | 'excalidraw'
  excalidrawScene?: { elements?: unknown[] }
  excalidrawScenePath?: string
  htmlFrameContext?: DesignFrameContext
  selectedFrame?: CanvasShape | null
  previousOpErrors?: OpError[]
  imageEditReferencePath?: string
  /** Kun attaches this turn's stable rules as its mode policy; see DesignTurnOptions. */
  runtimeModePolicy?: boolean
}

export type DesignTurnPromptPayload = {
  referencePaths?: string[]
  prompt: string
  promptState: PromptWorkspaceState
}

function siblingTokenFields(
  tokensByArtifact: Record<string, DerivedTokens>,
  relativePath: string
): { accent?: string; fontFamily?: string } {
  const tokens = tokensByArtifact[relativePath]
  if (!tokens) return {}
  const accent = tokens.palette.primary?.base
  const fontFamily = tokens.typeRows.find((row) => row.fontFamily)?.fontFamily?.split(',')[0]?.trim()
  return { ...(accent ? { accent } : {}), ...(fontFamily ? { fontFamily } : {}) }
}

function buildScreenManifest(options: BuildDesignTurnPromptPayloadOptions): ScreenManifestEntry[] {
  if (options.target !== 'screen') return []
  const screenManifest: ScreenManifestEntry[] = []
  const allowed = boardReferenceScope(options.canvasDocument, options.canvasSnapshot?.excludedReviewIds)
  for (const shape of Object.values(options.canvasDocument.objects)) {
    if (!shape || !isHtmlFrame(shape) || shape.id === options.selectedFrame?.id ||
        options.canvasSnapshot?.excludedReviewIds?.has(shape.id)) continue
    const id = embeddedArtifactOf(shape)?.id
    if (id === options.htmlArtifactId) continue
    const linked = options.promptState.artifacts.find(artifact => artifact.id === id)
    if (!linked) continue
    const review = resolveBoardReview(shape, linked)
    if (review.missing || !allowed(shape, linked, review)) continue
    const { version } = review
    const htmlPath = version?.relativePath ?? linked.relativePath
    if (htmlPath.length > 384 || screenManifest.some(entry => entry.htmlPath === htmlPath)) continue
    // A placeholder's summary is its generation brief — keep it out of the prompt.
    const planned = htmlPath === linked.relativePath && isPlaceholderDesignArtifact(linked)
    const summary = planned ? '' : version?.summary.trim()
    screenManifest.push({
      name: shape.name.slice(0, 96),
      width: shape.width,
      height: shape.height,
      htmlPath,
      ...(planned ? { planned: true } : {}),
      ...(summary ? { summary } : {}),
      ...(planned ? {} : siblingTokenFields(options.tokensByArtifact, htmlPath))
    })
    if (screenManifest.length >= 8) break
  }
  return screenManifest
}

export async function readDesignHtmlQualityFindings(options: {
  workspaceRoot: string
  htmlPath?: string
  artifact?: DesignArtifact
  styleIntent?: string
  designNotesPath?: string
  siblingScreens?: ScreenManifestEntry[]
}): Promise<DesignHtmlQualityFinding[]> {
  const htmlPath = options.htmlPath?.trim()
  if (!htmlPath) return []
  const previousPath = designReviewBasePath(options.artifact, htmlPath)
  const designNotesPath = options.designNotesPath?.trim()
  const [html, previous, designNotes] = await Promise.all([
    readReviewSource(options.workspaceRoot, htmlPath),
    previousPath ? readReviewSource(options.workspaceRoot, previousPath) : undefined,
    designNotesPath ? readReviewSource(options.workspaceRoot, designNotesPath) : ''
  ])
  const siblingScreens = (options.siblingScreens ?? []).map((screen) => ({
    name: screen.name,
    htmlPath: screen.htmlPath,
    prototypeHref: buildPrototypeHref(htmlPath, screen.htmlPath)
  }))
  return reviewDesignHtmlVersion({ html, designNotes, siblingScreens, styleIntent: options.styleIntent }, previous, {
    current: getDesignRuntimeQualityFindings(htmlPath),
    previous: getDesignRuntimeQualityFindings(previousPath)
  }) ?? []
}

function derivedTokensForTurn(
  options: BuildDesignTurnPromptPayloadOptions,
  htmlSiblingManifest: readonly ScreenManifestEntry[]
): DerivedTokens | undefined {
  let derivedTokens = options.basePath ? options.tokensByArtifact[options.basePath] : undefined
  if (options.basePath && options.mode === 'text' && requestsDesignPolish(options.promptText)) return derivedTokens
  if (!derivedTokens && (options.target === 'html' || options.target === 'screen')) {
    for (const sibling of htmlSiblingManifest) {
      if (options.tokensByArtifact[sibling.htmlPath]) {
        derivedTokens = options.tokensByArtifact[sibling.htmlPath]
        break
      }
    }
  }
  return derivedTokens
}

export async function buildDesignTurnPromptPayload(
  options: BuildDesignTurnPromptPayloadOptions
): Promise<DesignTurnPromptPayload> {
  const snapshot = options.canvasSnapshot ?? reviewSnapshot(options.canvasDocument, options.promptState.artifacts, options.visibleTargets, new Set())
  const screenCandidates = buildScreenManifest(options)
  const allowed = boardReferenceScope(options.canvasDocument, options.canvasSnapshot?.excludedReviewIds)
  const siblingCandidates =
    options.target === 'html'
      ? buildHtmlSiblingManifest(options.promptState.artifacts.filter(artifact => {
          if (snapshot.excludedReviewIds?.has(`html-artifact:${artifact.id}`)) return false
          const frames = Object.values(options.canvasDocument.objects).filter(shape =>
            isHtmlFrame(shape) && embeddedArtifactOf(shape)?.id === artifact.id)
          if (!frames.length) return artifact.direction?.status !== 'archived' &&
            !hiddenBoardVersion(artifact, artifact.versions.find(v => v.relativePath === artifact.relativePath))
          return frames.some(shape => {
            const review = resolveBoardReview(shape, artifact)
            return !snapshot.excludedReviewIds?.has(shape.id) && !review.missing && allowed(shape, artifact, review) &&
              (!review.version || review.version.relativePath === artifact.relativePath)
          })
        }), options.htmlArtifactId || null).map((entry) => ({
          ...entry,
          ...siblingTokenFields(options.tokensByArtifact, entry.htmlPath)
        }))
      : []
  const locationCandidates = designSelectedContextLocations({
    targets: options.visibleTargets,
    canvasArtifact: options.boardArtifact
  })
  // Check the bounded, already-scoped candidates, not all files in the workspace.
  // The same file can be named by a review, a sibling screen and a selection.
  const paths = new Set([
    ...screenCandidates.map(entry => entry.htmlPath),
    ...siblingCandidates.map(entry => entry.htmlPath),
    ...locationCandidates.flatMap(item => item.kind === 'html' || item.kind === 'svg' ? [item.path] : []),
    ...(snapshot.boardReviews ?? []).flatMap(row => row.artifactId && row.path ? [row.path] : [])
  ])
  const missing = await unavailableBoardFiles(options.workspaceRoot, paths)
  const referencePaths = [...paths].filter(path => !missing.has(path))
  const screenManifest = screenCandidates.filter(entry => !missing.has(entry.htmlPath))
  const htmlSiblingManifest = siblingCandidates.filter(entry => !missing.has(entry.htmlPath))
  const contextLocations = locationCandidates.filter(location => !missing.has(location.path))
  const canvasSnapshot = withoutMissingReferences(snapshot, missing)
  const derivedTokens = derivedTokensForTurn(options, htmlSiblingManifest)
  const reviewedArtifact = options.promptState.artifacts.find(item => item.id === options.htmlArtifactId)
  const qualityFindings =
    options.target === 'html' || options.target === 'screen'
      ? await readDesignHtmlQualityFindings({
          workspaceRoot: options.workspaceRoot,
          htmlPath: options.basePath,
          artifact: reviewedArtifact,
          styleIntent: reviewStyleIntent(options.promptState.designContext, reviewedArtifact,
            options.basePath ?? '', options.promptState.generationPrompt, options.promptText),
          designNotesPath: options.designNotesPath,
          siblingScreens: options.target === 'screen' ? screenManifest : htmlSiblingManifest
        })
      : []
  const prompt = buildDesignTurnPrompt({
    target: options.target,
    mode: options.mode,
    ...(options.runtimeModePolicy ? { runtimeModePolicy: true } : {}),
    text: options.promptText,
    artifactRelativePath: options.artifactRelativePath,
    workspaceRoot: options.workspaceRoot,
    customPrompt: options.promptState.generationPrompt || undefined,
    designContext: mergeDesignContextWithTokens(options.promptState.designContext, derivedTokens),
    ...(options.designNotesPath ? { designNotesPath: options.designNotesPath } : {}),
    ...(options.basePath ? { basePath: options.basePath } : {}),
    ...(options.htmlElementContext ? { htmlElementContext: options.htmlElementContext } : {}),
    ...(contextLocations.length > 0 ? { contextLocations } : {}),
    ...(options.canvasSnapshot || canvasSnapshot.boardReviews?.length ? { canvasSnapshot } : {}),
    ...(options.canvasEngine ? { canvasEngine: options.canvasEngine } : {}),
    ...(options.excalidrawScene ? { excalidrawScene: options.excalidrawScene } : {}),
    ...(options.excalidrawScenePath ? { excalidrawScenePath: options.excalidrawScenePath } : {}),
    canvasDesignSystem: options.designSystem,
    ...(options.projectDesignMdSourceHash ? { projectDesignMdSourceHash: options.projectDesignMdSourceHash } : {}),
    ...(options.htmlFrameContext ? { frameContext: options.htmlFrameContext } : {}),
    ...(options.previousOpErrors?.length ? { previousOpErrors: options.previousOpErrors } : {}),
    ...(options.imageEditReferencePath
      ? { imageEditReferencePath: options.imageEditReferencePath }
      : {}),
    ...(derivedTokens ? { derivedTokens } : {}),
    ...(qualityFindings.length > 0 ? { qualityFindings } : {}),
    ...(htmlSiblingManifest.length > 0 ? { screenManifest: htmlSiblingManifest } : {}),
    ...(options.target === 'screen' && options.selectedFrame ? {
      screenName: options.selectedFrame.name,
      screenWidth: options.selectedFrame.width,
      screenHeight: options.selectedFrame.height,
      ...(options.htmlFrameContext?.sizeMode ? { screenSizeMode: options.htmlFrameContext.sizeMode } : {}),
      screenManifest
    } : {})
  })
  return { prompt, promptState: options.promptState, ...(referencePaths.length ? { referencePaths } : {}) }
}

function withoutMissingReferences(snapshot: TurnSnapshot, missing: ReadonlySet<string>): TurnSnapshot {
  if (!missing.size) return snapshot
  const unavailable = new Set<string>()
  const boardReviews = snapshot.boardReviews?.map(row => {
    if (!row.path || !missing.has(row.path)) return row
    if (!row.historical) unavailable.add(row.shapeId)
    return { ...row, missing: true as const, path: undefined, reviewStatus: undefined }
  })
  return {
    ...snapshot, boardReviews,
    shapes: snapshot.shapes.map(shape => unavailable.has(shape.id)
      ? { ...shape, embeddedArtifact: undefined, htmlArtifactId: undefined, reviewStatus: undefined } : shape),
    ...(snapshot.placement ? { placement: {
      ...snapshot.placement,
      occupiedFrames: snapshot.placement.occupiedFrames.map(frame => unavailable.has(frame.id)
        ? { ...frame, artifactId: undefined, artifactKind: undefined, htmlArtifactId: undefined } : frame)
    } } : {})
  }
}
