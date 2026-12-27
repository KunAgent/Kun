import type { TurnReservation } from '../design-workspace-store/turn-reservation'
import type { CanvasDocument, CanvasShape, ViewBox } from '../canvas/canvas-types'
import { embeddedArtifactOf } from '../canvas/canvas-types'
import { removedBoardIds, reviewSnapshot, type TurnSnapshot } from './board-context'
import { snapshotCanvas, type CanvasSnapshot } from '../canvas/canvas-snapshot'
import { designSystemBoardPlacementRegion } from '../canvas/canvas-occupied-regions'
import { useCanvasShapeStore } from '../canvas/canvas-shape-store'
import { defaultFrameSizeForDesignTarget } from '../design-context'
import type { DesignWorkspaceState } from '../design-workspace-store-types'
import type { DesignArtifact, DesignIntentMode } from '../design-types'
import {
  currentArtifactFrame,
  designHtmlElementContextTarget,
  resolveDesignComposerContextTargets,
  resolveDesignComposerScreenFrameTarget,
  type DesignComposerContextTarget,
  type DesignHtmlElementContext
} from '../design-composer-context'
import type { DesignFrameContext, DesignTurnTarget } from './shared'

type TargetWorkspaceState = Pick<
  DesignWorkspaceState,
  'activeArtifactId' | 'artifacts' | 'designContext' | 'prepareHtmlTurn'
> & Partial<Pick<DesignWorkspaceState, 'prepareSvgTurn'>>

export type ResolveDesignTurnTargetOptions = {
  promptText: string
  workspaceState: TargetWorkspaceState
  boardArtifact: DesignArtifact
  canvasDocument: CanvasDocument
  selectedShapeIds: ReadonlySet<string>
  suppressedIds?: ReadonlySet<string>
  htmlElementContext?: DesignHtmlElementContext | null
  explicitScreenShapeId?: string | null
  explicitSvgArtifactId?: string | null
  viewBox?: ViewBox
}

export type ResolvedDesignTurnTarget = {
  target: DesignTurnTarget
  artifactRelativePath: string
  visibleTargets: DesignComposerContextTarget[]
  targetAutoRepairKey: string
  nextIntentMode?: DesignIntentMode
  basePath?: string
  htmlArtifactId?: string
  svgArtifactId?: string
  designNotesPath?: string
  htmlElementContext?: DesignHtmlElementContext
  selectedFrame?: CanvasShape
  htmlFrameContext?: DesignFrameContext
  canvasSnapshot?: TurnSnapshot
  reservation?: TurnReservation
  rollbackPreparedVersion?: () => Promise<void>
}

async function resolveSvgArtifactTarget(
  options: ResolveDesignTurnTargetOptions,
  artifactId: string,
  baseVersionId?: string
): Promise<Omit<ResolvedDesignTurnTarget, 'visibleTargets'> | null> {
  const artifact = options.workspaceState.artifacts.find(
    (item) => item.id === artifactId && item.kind === 'svg'
  )
  if (!artifact || !options.workspaceState.prepareSvgTurn) return null
  const prep = await options.workspaceState.prepareSvgTurn(options.promptText, {
    artifactId: artifact.id,
    ...(baseVersionId ? { baseVersionId } : {}),
    deferCommit: true,
    forceNew: false,
    activate: false,
    reusePendingInitial: true
  })
  return {
    target: 'svg',
    artifactRelativePath: prep.relativePath,
    basePath: prep.basePath,
    svgArtifactId: prep.artifactId,
    designNotesPath: prep.designMdPath,
    ...(prep.reservation ? { reservation: prep.reservation } : {}),
    ...(prep.rollbackPreparedVersion ? { rollbackPreparedVersion: prep.rollbackPreparedVersion } : {}),
    targetAutoRepairKey: designAutoRepairArtifactKey(artifact.id),
    nextIntentMode: 'modify'
  }
}

export function designAutoRepairArtifactKey(artifactId: string | undefined): string {
  const normalized = artifactId?.trim()
  return normalized ? `artifact:${normalized}` : ''
}

export function frameContextForHtmlArtifact(
  artifactId: string,
  canvasDocument: CanvasDocument,
  artifacts: readonly DesignArtifact[]
): DesignFrameContext | undefined {
  const artifact = artifacts.find((item) => item.id === artifactId)
  const frame = artifact && currentArtifactFrame(canvasDocument, artifact)
  const sizeMode = artifact?.node?.sizeMode
  if (frame) {
    return {
      name: frame.name || artifact?.title,
      width: frame.width,
      height: frame.height,
      ...(sizeMode ? { sizeMode } : {})
    }
  }
  if (artifact?.node) {
    return {
      name: artifact.title,
      width: artifact.node.width,
      height: artifact.node.height,
      ...(sizeMode ? { sizeMode } : {})
    }
  }
  return undefined
}

function resolveVisibleTargets(options: ResolveDesignTurnTargetOptions): DesignComposerContextTarget[] {
  const elementTarget = options.htmlElementContext
    ? designHtmlElementContextTarget({
        artifacts: options.workspaceState.artifacts,
        element: options.htmlElementContext,
        canvasDocument: options.canvasDocument
      })
    : null
  const baseVisibleTargets = resolveDesignComposerContextTargets({
    artifacts: options.workspaceState.artifacts,
    activeArtifactId: options.workspaceState.activeArtifactId,
    canvasDocument: options.canvasDocument,
    selectedIds: options.selectedShapeIds,
    suppressedIds: options.suppressedIds
  })
  const explicitScreenTarget = resolveDesignComposerScreenFrameTarget({
    artifacts: options.workspaceState.artifacts,
    canvasDocument: options.canvasDocument,
    shapeId: options.explicitScreenShapeId,
    suppressedIds: options.suppressedIds
  })
  if (options.explicitScreenShapeId && !explicitScreenTarget) {
    throw new Error('The requested screen was removed or is unavailable. Select it again.')
  }
  if (explicitScreenTarget) {
    return [
      explicitScreenTarget,
      ...baseVisibleTargets.filter((target) =>
        target.kind !== 'html-screen-frame' || target.shape.id !== explicitScreenTarget.shape.id
      )
    ]
  }
  // A stale element must not silently fall through to editing another frame.
  if (options.htmlElementContext && !elementTarget && !options.explicitSvgArtifactId) {
    throw new Error('The selected element version is no longer available. Select it again.')
  }
  return elementTarget && !options.suppressedIds?.has(elementTarget.chip.id)
    ? [elementTarget, ...baseVisibleTargets] : baseVisibleTargets
}

function snapshotForCanvasTurn(
  options: ResolveDesignTurnTargetOptions,
  selectedIds: ReadonlySet<string>,
  excludedReviewIds: ReadonlySet<string>
): CanvasSnapshot {
  const designSystemRegion = designSystemBoardPlacementRegion(
    options.canvasDocument,
    useCanvasShapeStore.getState().documentKey,
    options.viewBox
  )
  return snapshotCanvas(options.canvasDocument, selectedIds, {
    maxShapes: 180,
    excludedReviewIds,
    viewBox: options.viewBox,
    defaultScreenSize: defaultFrameSizeForDesignTarget(options.workspaceState.designContext.designTarget),
    projectId: options.boardArtifact.id,
    artifacts: options.workspaceState.artifacts,
    ...(designSystemRegion ? { occupiedRegions: [designSystemRegion] } : {})
  })
}

async function resolveHtmlScreenTarget(
  options: ResolveDesignTurnTargetOptions,
  target: Extract<DesignComposerContextTarget, { kind: 'html-screen-frame' }>
): Promise<Omit<ResolvedDesignTurnTarget, 'visibleTargets'>> {
  const prep = await options.workspaceState.prepareHtmlTurn(options.promptText, {
    artifactId: target.artifact.id,
    ...(target.shape.embeddedArtifact?.versionId && target.artifact.versions.length
      ? { baseVersionId: target.shape.embeddedArtifact.versionId } : {}),
    deferCommit: true,
    forceNew: false,
    activate: false,
    reusePendingInitial: true
  })
  return {
    target: 'screen',
    artifactRelativePath: prep.relativePath,
    basePath: prep.basePath,
    htmlArtifactId: prep.artifactId,
    designNotesPath: prep.designMdPath,
    ...(prep.reservation ? { reservation: prep.reservation } : {}),
    selectedFrame: target.shape,
    htmlFrameContext: {
      name: target.shape.name || target.artifact.title,
      width: target.shape.width,
      height: target.shape.height,
      sizeMode: target.artifact.node?.sizeMode
    },
    targetAutoRepairKey: designAutoRepairArtifactKey(target.artifact.id)
  }
}

async function resolveHtmlArtifactTarget(
  options: ResolveDesignTurnTargetOptions,
  target: Extract<DesignComposerContextTarget, { kind: 'html-artifact' | 'html-element' }>
): Promise<Omit<ResolvedDesignTurnTarget, 'visibleTargets'>> {
  const base = target.kind === 'html-element'
    ? target.artifact.versions.find(v => v.relativePath === target.artifact.relativePath) : undefined
  const prep = await options.workspaceState.prepareHtmlTurn(options.promptText, {
    artifactId: target.artifact.id,
    ...(base ? { baseVersionId: base.id } : {}),
    deferCommit: true,
    forceNew: false,
    activate: false
  })
  return {
    target: 'html',
    artifactRelativePath: prep.relativePath,
    basePath: prep.basePath,
    htmlArtifactId: prep.artifactId,
    designNotesPath: prep.designMdPath,
    ...(prep.reservation ? { reservation: prep.reservation } : {}),
    htmlFrameContext: frameContextForHtmlArtifact(prep.artifactId, options.canvasDocument, [target.artifact]),
    htmlElementContext: target.kind === 'html-element'
      ? { ...target.element, artifactRelativePath: prep.basePath ?? target.artifact.relativePath }
      : undefined,
    targetAutoRepairKey: designAutoRepairArtifactKey(target.artifact.id),
    nextIntentMode: 'modify'
  }
}

export async function resolveDesignTurnTarget(options: ResolveDesignTurnTargetOptions): Promise<ResolvedDesignTurnTarget> {
  const removed = removedBoardIds(options.canvasDocument, options.selectedShapeIds, options.suppressedIds)
  const selectedShapeIds = new Set([...options.selectedShapeIds].filter(id => !removed.has(id)))
  if (options.explicitScreenShapeId && removed.has(options.explicitScreenShapeId)) {
    throw new Error('The requested screen reference was removed.')
  }
  options = { ...options, selectedShapeIds }
  const visibleTargets = resolveVisibleTargets(options)
  const primaryTarget = visibleTargets[0] ?? null
  if (primaryTarget?.kind === 'canvas-selection' && primaryTarget.selectedShapes.length === 1 &&
      embeddedArtifactOf(primaryTarget.selectedShapes[0]) && !options.explicitSvgArtifactId) {
    throw new Error('The selected version is no longer available.')
  }
  if (options.explicitSvgArtifactId || (primaryTarget && primaryTarget.kind !== 'canvas-selection')) {
    const canvasSnapshot = reviewSnapshot(options.canvasDocument, options.workspaceState.artifacts, visibleTargets, removed)
    const resolved = await resolveFileTarget(options, visibleTargets, removed)
    if (resolved) return { ...resolved, visibleTargets, canvasSnapshot }
  }
  return {
    target: 'canvas',
    artifactRelativePath: options.boardArtifact.relativePath,
    visibleTargets,
    targetAutoRepairKey: '',
    canvasSnapshot: snapshotForCanvasTurn(options, new Set(primaryTarget?.kind === 'canvas-selection' ? primaryTarget.selectedIds : []), removed),
    ...(primaryTarget?.kind === 'canvas-selection' ? {} : { nextIntentMode: 'generate' })
  }
}

async function resolveFileTarget(
  options: ResolveDesignTurnTargetOptions,
  visibleTargets: DesignComposerContextTarget[],
  removed: ReadonlySet<string>
) {
  const primaryTarget = visibleTargets[0]
  const svgId = options.explicitSvgArtifactId || (primaryTarget?.kind === 'svg-artifact' || primaryTarget?.kind === 'svg-artifact-frame'
    ? primaryTarget.artifact.id : undefined)
  if (svgId) {
    const source = options.workspaceState.artifacts.find(a => a.id === svgId)
    if (options.suppressedIds?.has(`svg-artifact:${svgId}`) || [...removed].some(id => {
      const shape = options.canvasDocument.objects[id]
      return shape && embeddedArtifactOf(shape)?.id === svgId
    })) {
      throw new Error('The requested SVG reference was removed.')
    }
    const selected = visibleTargets.find(t => t.kind === 'svg-artifact-frame' && t.artifact.id === svgId)
    const path = selected?.kind === 'svg-artifact-frame' ? selected.artifact.relativePath : source?.relativePath
    const base = source?.versions.find(v => v.relativePath === path)
    const svgTarget = await resolveSvgArtifactTarget(options, svgId, base?.id)
    if (!svgTarget && options.explicitSvgArtifactId) throw new Error('The requested SVG is unavailable.')
    return svgTarget
  }
  if (primaryTarget?.kind === 'html-screen-frame') {
    return resolveHtmlScreenTarget(options, primaryTarget)
  }
  if (primaryTarget?.kind === 'html-element' || primaryTarget?.kind === 'html-artifact') {
    return resolveHtmlArtifactTarget(options, primaryTarget)
  }
  return null
}
