import { artifactDirOf } from './design-artifact-persistence'
import { isDirectImageUrl } from './canvas/canvas-image-source'
import { embeddedArtifactOf, isHtmlFrame, isSvgFrame, type CanvasDocument, type CanvasShape } from './canvas/canvas-types'
import {
  defaultFrameSizeForDesignTarget,
  normalizeDesignTarget,
  type DesignTarget
} from './design-context'
import { designArtifactVersionLabel, type DesignArtifact } from './design-types'
import { otherBoardPage, resolveBoardReview } from './canvas/board-review'

export type DesignComposerContext = {
  id: string
  kind: 'design-target' | 'board-reference' | 'html-artifact' | 'html-screen-frame' | 'html-element' | 'svg-artifact' | 'svg-artifact-frame' | 'canvas-selection' | 'extension-context' | 'dev-preview-element' | 'dev-preview-issue' | 'document-quote' | 'message-quote' | 'terminal-output' | 'tray-reference' | 'prompt-tag'
  label: string
  detail?: string
  removable?: boolean
  versionLabel?: string
  reviewKey?: 'canvasNavPending' | 'canvasNavAccepted' | 'canvasNavAcceptedDirection' | 'canvasNavAcceptedReference' | 'canvasNavArchived' | 'designEvidence_missing'
  quote?: {
    text: string
    pageStart: number
    pageEnd: number
    charCount: number
  }
  /** A conversation passage the user is replying to. */
  messageQuote?: {
    text: string
    role: 'assistant' | 'user'
    truncated: boolean
  }
  /** Terminal output sent from the dock ("send to Kun"). */
  terminalOutput?: import('../lib/terminal-output-attachment').TerminalOutputDisplay
  /** Collaborator or checklist item referenced from the composer tray. */
  trayReference?: import('../lib/tray-reference-attachment').TrayReferenceDisplay
  /** Guided skill/prompt tag injected into the composer (e.g. local model provider creator). */
  promptTag?: import('../lib/prompt-tag-attachment').PromptTagDisplay
}

export type DesignHtmlElementContext = {
  artifactId: string
  artifactTitle: string
  artifactRelativePath: string
  selector: string
  tagName: string
  text: string
  html: string
  /** Display label such as `Button · 接管`, produced by the component picker. */
  label?: string
  /** Short location path, outermost first, e.g. `Page / Card / Button`. */
  path?: string[]
  componentName?: string
  /** Canvas frame the element was picked from. */
  frameId?: string
  /** Preview revision the reference was captured against. */
  previewRevision?: number
  /** Opaque renderer validation handle, not a source-code selector. */
  validationToken?: string
}

export type DesignComposerContextTarget =
  | {
      kind: 'html-artifact'
      chip: DesignComposerContext
      artifact: DesignArtifact
    }
  | {
      kind: 'html-screen-frame'
      chip: DesignComposerContext
      artifact: DesignArtifact
      shape: CanvasShape
    }
  | {
      kind: 'html-element'
      chip: DesignComposerContext
      artifact: DesignArtifact
      element: DesignHtmlElementContext
    }
  | {
      kind: 'svg-artifact'
      chip: DesignComposerContext
      artifact: DesignArtifact
    }
  | {
      kind: 'svg-artifact-frame'
      chip: DesignComposerContext
      artifact: DesignArtifact
      shape: CanvasShape
    }
  | {
      kind: 'canvas-selection'
      chip: DesignComposerContext
      selectedIds: string[]
      selectedShapes: CanvasShape[]
    }

function pageLabel(doc: CanvasDocument | undefined, frame: CanvasShape | undefined, label: string): string {
  const page = doc && frame && otherBoardPage(doc, frame)
  return page ? `${page} · ${label}` : label
}

function chipReview(shape: CanvasShape | undefined, artifact?: DesignArtifact): Pick<DesignComposerContext, 'versionLabel' | 'reviewKey'> {
  const review = shape ? resolveBoardReview(shape, artifact) : undefined
  if (review?.missing) return { reviewKey: 'designEvidence_missing', versionLabel: shape?.embeddedArtifact?.versionId }
  const version = review?.version ?? artifact?.versions.find(v => v.relativePath === artifact.relativePath)
  const status = review?.status
  return {
    ...(version && artifact ? { versionLabel: designArtifactVersionLabel(version, artifact.versions.length - artifact.versions.indexOf(version)) } : {}),
    ...(shape ? { reviewKey: status === 'direction' ? 'canvasNavAcceptedDirection' : status === 'accepted' ? 'canvasNavAccepted' : status === 'archived' ? 'canvasNavArchived' : 'canvasNavPending' } : {})
  }
}

export function resolveDesignComposerContextTargets(input: {
  artifacts: readonly DesignArtifact[]
  activeArtifactId: string | null
  canvasDocument: CanvasDocument
  selectedIds: ReadonlySet<string>
  suppressedIds?: ReadonlySet<string>
}): DesignComposerContextTarget[] {
  const { artifacts, activeArtifactId, canvasDocument, selectedIds } = input
  const suppressedIds = input.suppressedIds ?? new Set<string>()
  const active = artifacts.find((artifact) => artifact.id === activeArtifactId) ?? null

  if (active?.kind === 'canvas') {
    const selectedShapes = Array.from(selectedIds)
      .map((id) => canvasDocument.objects[id])
      .filter((shape): shape is CanvasShape => Boolean(shape))
    const only = selectedShapes.length === 1 ? selectedShapes[0] : undefined
    if (only && (isHtmlFrame(only) || isSvgFrame(only))) {
      const resolve = isHtmlFrame(only) ? resolveDesignComposerScreenFrameTarget : resolveDesignComposerSvgFrameTarget
      const target = resolve({ artifacts, canvasDocument, shapeId: only.id })
      // A removed file must not reappear as a generic canvas selection.
      if (target) return suppressedIds.has(target.chip.id) ? [] : [target]
    }
    if (selectedShapes.length > 0) {
      const sortedIds = selectedShapes.map((shape) => shape.id).sort()
      const chip = {
        ...(only && (only.type === 'frame' || only.type === 'image') ? chipReview(only) : {}),
        id: `canvas-selection:${sortedIds.join(',')}`,
        kind: 'canvas-selection' as const,
        label: only ? pageLabel(canvasDocument, only, only.name) : [...new Set(selectedShapes.map(s => otherBoardPage(canvasDocument, s)).filter(Boolean)), `${selectedShapes.length} selected layers`].join(' · '),
        detail: only
          ? `${only.type} - ${Math.round(only.width)} x ${Math.round(only.height)}`
          : active.title,
        removable: true
      }
      return suppressedIds.has(chip.id)
        ? []
        : [{ kind: 'canvas-selection', chip, selectedIds: sortedIds, selectedShapes }]
    }
    return []
  }

  if (active?.kind === 'html') {
    const frame = currentArtifactFrame(canvasDocument, active)
    const chip = {
      id: `html-artifact:${active.id}`,
      kind: 'html-artifact' as const,
      ...chipReview(frame, active),
      label: pageLabel(canvasDocument, frame, active.title),
      detail: active.relativePath,
      removable: true
    }
    return suppressedIds.has(chip.id) ? [] : [{ kind: 'html-artifact', chip, artifact: active }]
  }

  if (active?.kind === 'svg') {
    const frame = currentArtifactFrame(canvasDocument, active)
    const chip = {
      id: `svg-artifact:${active.id}`,
      kind: 'svg-artifact' as const,
      ...chipReview(frame, active),
      label: pageLabel(canvasDocument, frame, active.title),
      detail: active.relativePath,
      removable: true
    }
    return suppressedIds.has(chip.id) ? [] : [{ kind: 'svg-artifact', chip, artifact: active }]
  }

  return []
}

export function currentArtifactFrame(doc: CanvasDocument, artifact: DesignArtifact): CanvasShape | undefined {
  let fallback: CanvasShape | undefined
  for (const shape of Object.values(doc.objects)) {
    if (shape.type !== 'frame' || embeddedArtifactOf(shape)?.id !== artifact.id) continue
    const { version, missing } = resolveBoardReview(shape, artifact)
    if (missing || (version && version.relativePath !== artifact.relativePath)) continue
    if (shape.visible && !otherBoardPage(doc, shape)) return shape
    fallback ??= shape
  }
  return fallback
}

export function resolveDesignComposerSvgFrameTarget(input: {
  artifacts: readonly DesignArtifact[]
  canvasDocument: CanvasDocument
  shapeId: string | null | undefined
  suppressedIds?: ReadonlySet<string>
}): Extract<DesignComposerContextTarget, { kind: 'svg-artifact-frame' }> | null {
  const shapeId = input.shapeId?.trim()
  if (!shapeId) return null
  const shape = input.canvasDocument.objects[shapeId]
  const reference = shape ? embeddedArtifactOf(shape) : null
  if (!shape || !isSvgFrame(shape) || reference?.kind !== 'svg') return null
  const source = input.artifacts.find((item) => item.id === reference.id)
  if (source?.kind !== 'svg') return null
  const { version, missing } = resolveBoardReview(shape, source)
  if (missing) return null
  const artifact = version ? { ...source, relativePath: version.relativePath } : source
  const chip = {
    ...chipReview(shape, source),
    id: `svg-artifact-frame:${shape.id}:${artifact.id}`,
    kind: 'svg-artifact-frame' as const,
    label: pageLabel(input.canvasDocument, shape, artifact.title || shape.name),
    detail: `${Math.round(shape.width)} x ${Math.round(shape.height)} - ${artifact.relativePath}`,
    removable: true
  }
  return input.suppressedIds?.has(chip.id)
    ? null
    : { kind: 'svg-artifact-frame', chip, artifact, shape }
}

export function resolveDesignComposerScreenFrameTarget(input: {
  artifacts: readonly DesignArtifact[]
  canvasDocument: CanvasDocument
  shapeId: string | null | undefined
  suppressedIds?: ReadonlySet<string>
}): Extract<DesignComposerContextTarget, { kind: 'html-screen-frame' }> | null {
  const shapeId = input.shapeId?.trim()
  if (!shapeId) return null
  const shape = input.canvasDocument.objects[shapeId]
  if (!shape || !isHtmlFrame(shape)) return null
  const reference = embeddedArtifactOf(shape)
  const source = input.artifacts.find((item) => item.id === reference?.id)
  if (source?.kind !== 'html') return null
  const { version, missing } = resolveBoardReview(shape, source)
  if (missing) return null
  const artifact = version ? { ...source, relativePath: version.relativePath } : source
  const chip = {
    ...chipReview(shape, source),
    id: `html-screen-frame:${shape.id}:${artifact.id}`,
    kind: 'html-screen-frame' as const,
    label: pageLabel(input.canvasDocument, shape, artifact.title || shape.name),
    detail: `${Math.round(shape.width)} x ${Math.round(shape.height)} - ${artifact.relativePath}`,
    removable: true
  }
  return input.suppressedIds?.has(chip.id)
    ? null
    : { kind: 'html-screen-frame', chip, artifact, shape }
}

export function designHtmlElementContextTarget(input: {
  artifacts: readonly DesignArtifact[]
  element: DesignHtmlElementContext
  canvasDocument?: CanvasDocument
  suppressedIds?: ReadonlySet<string>
}): DesignComposerContextTarget | null {
  const source = input.artifacts.find((item) => item.id === input.element.artifactId)
  if (source?.kind !== 'html') return null
  const frame = input.element.frameId ? input.canvasDocument?.objects[input.element.frameId] : undefined
  const review = frame ? resolveBoardReview(frame, source) : undefined
  if (review?.missing) return null
  const path = review?.version?.relativePath ?? input.element.artifactRelativePath
  if (path && path !== source.relativePath && !source.versions.some(v => v.relativePath === path)) return null
  const artifact = path ? { ...source, relativePath: path } : source
  const text = input.element.text.trim()
  const fallbackTag = input.element.tagName.toLowerCase()
  const label =
    input.element.label?.trim() ||
    (text ? `${fallbackTag}: ${text}` : `${fallbackTag} element`)
  const chip = {
    id: input.element.frameId
      ? `html-element:${input.element.artifactId}:${input.element.frameId}:${input.element.selector}`
      : `html-element:${input.element.artifactId}:${input.element.selector}`,
    kind: 'html-element' as const,
    ...chipReview(frame, artifact),
    label: pageLabel(input.canvasDocument, frame, label),
    detail: input.element.path?.length ? input.element.path.join(' / ') : input.element.selector,
    removable: true
  }
  return input.suppressedIds?.has(chip.id)
    ? null
    : {
        kind: 'html-element',
        chip,
        artifact,
        element: {
          ...input.element,
          artifactRelativePath: artifact.relativePath,
          artifactTitle: artifact.title
        }
      }
}

export function designComposerContextChips(targets: readonly DesignComposerContextTarget[]): DesignComposerContext[] {
  return targets.map((target) => target.chip)
}

export function designTargetContextChip(input: {
  designTarget?: DesignTarget
  label: string
  detail?: string
}): DesignComposerContext {
  const target = normalizeDesignTarget(input.designTarget)
  return {
    id: `design-target:${target}`,
    kind: 'design-target',
    label: input.label,
    ...(input.detail ? { detail: input.detail } : {}),
    removable: false
  }
}

export function buildDesignTargetContextChip(input: {
  designTarget?: DesignTarget
  webLabel: string
  appLabel: string
  detail: (input: { width: number; height: number; target: DesignTarget }) => string
}): DesignComposerContext {
  const target = normalizeDesignTarget(input.designTarget)
  const size = defaultFrameSizeForDesignTarget(target)
  return designTargetContextChip({
    designTarget: target,
    label: target === 'app' ? input.appLabel : input.webLabel,
    detail: input.detail({ ...size, target })
  })
}

export function resolveDesignComposerContextViewTargets(input: {
  route: string
  artifacts: readonly DesignArtifact[]
  activeArtifactId: string | null
  canvasDocument: CanvasDocument
  selectedIds: ReadonlySet<string>
  suppressedIds?: ReadonlySet<string>
  htmlElementContext?: DesignHtmlElementContext | null
}): DesignComposerContextTarget[] {
  // A picked HTML element is surface-agnostic: the Design canvas and the Code
  // whiteboard both talk about the same artifact, so the chip must survive the
  // route change instead of silently dropping the user's reference.
  const elementTarget = input.htmlElementContext
    ? designHtmlElementContextTarget({
        artifacts: input.artifacts,
        element: input.htmlElementContext,
        canvasDocument: input.canvasDocument,
        suppressedIds: input.suppressedIds
      })
    : null
  if (input.route !== 'design') return elementTarget ? [elementTarget] : []
  const baseTargets = resolveDesignComposerContextTargets({
    artifacts: input.artifacts,
    activeArtifactId: input.activeArtifactId,
    canvasDocument: input.canvasDocument,
    selectedIds: input.selectedIds,
    suppressedIds: input.suppressedIds
  })
  return elementTarget ? [elementTarget, ...baseTargets] : baseTargets
}

export function designComposerContextTargetsKey(
  targets: readonly DesignComposerContextTarget[]
): string {
  return targets.map((target) => target.chip.id).join('|')
}

export function designContextChipsForRoute(input: {
  route: string
  targetChip: DesignComposerContext
  targets: readonly DesignComposerContextTarget[]
}): DesignComposerContext[] {
  if (input.route === 'design') {
    return [input.targetChip, ...designComposerContextChips(input.targets)]
  }
  // Code whiteboard keeps only the picked-element chip; the Web/App target chip
  // belongs to Design mode.
  if (input.route === 'code') {
    return designComposerContextChips(input.targets).filter((chip) => isHtmlElementContextChipId(chip.id))
  }
  return []
}

export function isHtmlElementContextChipId(id: string): boolean {
  return id.startsWith('html-element:')
}

export function nextSuppressedDesignContextIds(
  current: ReadonlySet<string>,
  id: string
): Set<string> {
  const next = new Set(current)
  next.add(id)
  return next
}

export function reconcileDesignHtmlElementContext(input: {
  current: DesignHtmlElementContext | null
  route: string
  artifacts: readonly DesignArtifact[]
  activeArtifactId: string | null
}): DesignHtmlElementContext | null {
  if (!input.current) return input.current
  if (input.route !== 'design' && input.route !== 'code') return null
  const active = input.artifacts.find((artifact) => artifact.id === input.activeArtifactId) ?? null
  if (!input.activeArtifactId) {
    return input.artifacts.some((artifact) => artifact.id === input.current?.artifactId)
      ? input.current
      : null
  }
  if (active?.kind === 'canvas') {
    return input.artifacts.some((artifact) => artifact.id === input.current?.artifactId)
      ? input.current
      : null
  }
  return input.current.artifactId === input.activeArtifactId ? input.current : null
}

/**
 * A selected design artifact conveyed to the agent as a path pointer rather than
 * inlined content. `path`/`directory` are workspace-relative. The design turn
 * prompt renders these so the agent is TOLD where the selected page / canvas /
 * image lives (and can read it on demand) instead of us dumping full HTML/JSON
 * into the turn.
 */
export type DesignContextLocation = {
  title: string
  kind: 'html' | 'svg' | 'canvas' | 'image'
  path: string
  directory: string
}

function dirOfPath(path: string): string {
  const i = path.lastIndexOf('/')
  return i <= 0 ? '.' : path.slice(0, i)
}

/**
 * Map the resolved composer-context targets to lightweight path pointers for the
 * agent. HTML targets point at their artifact file; a canvas selection points at
 * the board's `canvas.json`; image shapes with a workspace-relative `imageUrl`
 * (i.e. saved files, not inline data URLs) point at the image file. Inline
 * (data:/http/blob) images are skipped — those ride along as composer attachments.
 */
export function designSelectedContextLocations(input: {
  targets: readonly DesignComposerContextTarget[]
  /** The active board/canvas artifact, used to locate a canvas-selection. */
  canvasArtifact?: Pick<DesignArtifact, 'title' | 'relativePath'> | null
}): DesignContextLocation[] {
  const out: DesignContextLocation[] = []
  for (const target of input.targets) {
    if (
      target.kind === 'html-artifact' ||
      target.kind === 'html-screen-frame' ||
      target.kind === 'html-element'
    ) {
      const path = target.artifact.relativePath.trim()
      if (path) {
        out.push({
          title: target.artifact.title || target.chip.label,
          kind: 'html',
          path,
          directory: artifactDirOf(path)
        })
      }
      continue
    }
    if (target.kind === 'svg-artifact' || target.kind === 'svg-artifact-frame') {
      const path = target.artifact.relativePath.trim()
      if (path) {
        out.push({
          title: target.artifact.title || target.chip.label,
          kind: 'svg',
          path,
          directory: artifactDirOf(path)
        })
      }
      continue
    }
    if (target.kind === 'canvas-selection') {
      const canvasPath = input.canvasArtifact?.relativePath.trim()
      if (canvasPath) {
        out.push({
          title: input.canvasArtifact?.title || 'Design canvas',
          kind: 'canvas',
          path: canvasPath,
          directory: artifactDirOf(canvasPath)
        })
      }
      for (const shape of target.selectedShapes) {
        const imageUrl = shape.imageUrl?.trim()
        if (shape.type === 'image' && imageUrl && !isDirectImageUrl(imageUrl)) {
          out.push({
            title: shape.name || 'Image',
            kind: 'image',
            path: imageUrl,
            directory: dirOfPath(imageUrl)
          })
        }
      }
    }
  }
  return out
}
