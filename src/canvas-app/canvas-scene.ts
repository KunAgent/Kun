import { convertToExcalidrawElements, getCommonBounds, restoreElements } from '@excalidraw/excalidraw'
import { CANVAS_LABEL_TYPES, canvasBindingId, canvasFrameName, canvasRecord, isCanvasLinearPoints, isCanvasNumber } from '../shared/canvas-element-input'

export type StoredElement = Record<string, unknown> & { id: string; type: string }

export type StoredBoard = {
  animation?: import('../shared/canvas-animation').CanvasAnimation
  boardId: string
  title: string
  revision: number
  elements: StoredElement[]
  appState?: Record<string, unknown>
  files?: Record<string, unknown>
  pending?: boolean
}

type SceneElement = ReturnType<typeof restoreElements>[number]
const BINDABLE_TYPES = new Set(['rectangle', 'ellipse', 'diamond', 'text'])
const FRAME_PADDING = 10

function isFrame(element: { type: string }): boolean {
  return element.type === 'frame' || element.type === 'magicframe'
}

function sceneInput(element: StoredElement): StoredElement {
  const { kunSkeleton: _skeleton, kunDirty: _dirty, ...rest } = element
  if ((rest.type === 'line' || rest.type === 'arrow') && !isCanvasLinearPoints(rest.points)) {
    if (element.kunSkeleton === true) delete rest.points
    else rest.points = [[0, 0], [isCanvasNumber(rest.width) ? rest.width : 100, isCanvasNumber(rest.height) ? rest.height : 0]]
  }
  if (rest.type === 'text' && typeof rest.text !== 'string') rest.text = ''
  if (isFrame(rest)) rest.name = canvasFrameName(rest) ?? null
  if (typeof canvasRecord(rest.label)?.text !== 'string') delete rest.label
  return rest
}

function uniqueIds(elements: StoredElement[]): StoredElement[] {
  const used = new Set<string>()
  const reserved = new Set(elements.map((element) => element.id))
  return elements.map((element, index) => {
    if (!used.has(element.id)) {
      used.add(element.id)
      return element
    }
    // Older create calls could save duplicate ids. Keep the first as the binding target.
    let suffix = index
    let id = `el_recovered_${suffix}`
    while (reserved.has(id) || used.has(id)) id = `el_recovered_${++suffix}`
    used.add(id)
    return { ...element, id }
  })
}

function arrowEndpoint(
  value: unknown,
  storedById: ReadonlyMap<string, StoredElement>,
  inputs: Map<string, StoredElement>
): Record<string, unknown> | undefined {
  const id = canvasBindingId(value)
  if (!id) {
    const inline = canvasRecord(value)
    if (typeof inline?.type === 'string' && BINDABLE_TYPES.has(inline.type) &&
        (inline.type !== 'text' || typeof inline.text === 'string')) return inline
    return undefined
  }
  const target = storedById.get(id)
  if (!target || target.isDeleted === true || !BINDABLE_TYPES.has(target.type)) return undefined
  if (!inputs.has(id)) {
    // Supply the converter with the saved target's geometry. Text has the same
    // binding outline as a rectangle, and this keeps the saved text position.
    inputs.set(id, { ...sceneInput(target), type: target.type === 'text' ? 'rectangle' : target.type })
  }
  return { id }
}

function convertDraftElements(storedById: ReadonlyMap<string, StoredElement>): Map<string, SceneElement> {
  const inputs = new Map<string, StoredElement>()
  for (const element of storedById.values()) {
    if (element.isDeleted === true) continue
    const input = sceneInput(element)
    if (element.kunSkeleton !== true && !(element.kunDirty === true && CANVAS_LABEL_TYPES.has(element.type) && input.label)) continue
    if (isFrame(input)) input.children = []
    inputs.set(element.id, input)
  }
  for (const input of inputs.values()) {
    if (input.type !== 'arrow' || storedById.get(input.id)?.kunSkeleton !== true) continue
    for (const key of ['start', 'end'] as const) {
      const bindingKey = `${key}Binding`
      input[key] = arrowEndpoint(input[key] ?? input[bindingKey], storedById, inputs)
      delete input[bindingKey]
    }
  }
  if (!inputs.size) return new Map()
  const converted = convertToExcalidrawElements(
    [...inputs.values()] as unknown as Parameters<typeof convertToExcalidrawElements>[0],
    { regenerateIds: false }
  )
  return new Map(converted.map((element) => [element.id, element]))
}

function applyFrameMembership(elements: SceneElement[], storedById: ReadonlyMap<string, StoredElement>): void {
  const live = new Map(elements.filter((element) => !element.isDeleted).map((element) => [element.id, element]))
  const draftFrames = [...live.values()].filter((element) => isFrame(element) && storedById.get(element.id)?.kunSkeleton === true)
  for (const frame of draftFrames) {
    const children = storedById.get(frame.id)?.children
    if (!Array.isArray(children)) continue
    for (const id of children) {
      const child = typeof id === 'string' ? live.get(id) : undefined
      if (child && !isFrame(child)) Object.assign(child, { frameId: frame.id })
    }
  }

  const childrenByFrame = new Map<string, SceneElement[]>(draftFrames.map((frame) => [frame.id, []]))
  for (const element of live.values()) {
    const container = element.type === 'text' && element.containerId ? live.get(element.containerId) : undefined
    if (container) Object.assign(element, { frameId: container.frameId })
    if (element.frameId) childrenByFrame.get(element.frameId)?.push(element)
  }
  for (const frame of draftFrames) {
    const source = storedById.get(frame.id)!
    const children = childrenByFrame.get(frame.id)!
    const [minX, minY, maxX, maxY] = getCommonBounds(children)
    Object.assign(frame, {
      x: isCanvasNumber(source.x) ? source.x : minX - FRAME_PADDING,
      y: isCanvasNumber(source.y) ? source.y : minY - FRAME_PADDING,
      width: isCanvasNumber(source.width) && source.width > 0 ? source.width : children.length ? maxX - minX + FRAME_PADDING * 2 : 320,
      height: isCanvasNumber(source.height) && source.height > 0 ? source.height : children.length ? maxY - minY + FRAME_PADDING * 2 : 180
    })
  }
}

/**
 * Turn stored elements into editor elements. Model-authored skeletons go
 * through Excalidraw's converter; edited full elements get their text
 * dimensions refreshed. Returns whether the result should be saved back.
 */
export function prepareScene(board: StoredBoard): { elements: SceneElement[]; normalized: boolean } {
  const stored = uniqueIds(board.elements)
  const storedById = new Map(stored.map((element) => [element.id, element]))
  const dirty = stored.some((element, index) => element !== board.elements[index] || element.kunSkeleton === true || element.kunDirty === true)
  const converted = convertDraftElements(storedById)
  const scene: Array<StoredElement | SceneElement> = []
  for (const element of stored) {
    const draft = converted.get(element.id)
    if (element.kunSkeleton === true) {
      if (draft) scene.push(draft)
    } else {
      const saved = sceneInput(element)
      delete saved.label
      if (draft) saved.boundElements = draft.boundElements
      scene.push(saved)
    }
  }
  for (const element of converted.values()) if (!storedById.has(element.id)) scene.push(element)
  const elements = restoreElements(
    scene as unknown as Parameters<typeof restoreElements>[0],
    null,
    { refreshDimensions: dirty, repairBindings: true }
  )
  if (dirty) applyFrameMembership(elements, storedById)
  return { elements, normalized: dirty || board.pending === true }
}

/** Version fingerprint used to detect user edits worth saving. */
export function sceneSignature(elements: readonly { id: string; version: number; isDeleted?: boolean }[]): string {
  let sum = 0
  let live = 0
  for (const element of elements) {
    sum += element.version
    if (!element.isDeleted) live += 1
  }
  return `${elements.length}:${live}:${sum}`
}

/** Compact description of elements for chat context. */
export function describeElements(elements: readonly SceneElement[], selected?: ReadonlySet<string>): Array<Record<string, unknown>> {
  const live = elements.filter((element) => !element.isDeleted)
  const byId = new Map(live.map((element) => [element.id, element]))
  const result: Array<Record<string, unknown>> = []
  for (const element of live) {
    const raw = element as unknown as Record<string, unknown>
    if (typeof raw.containerId === 'string' && byId.has(raw.containerId)) continue
    if (selected && !selected.has(element.id)) continue
    const boundText = (Array.isArray(raw.boundElements) ? raw.boundElements : [])
      .map((entry) => canvasRecord(entry))
      .find((entry) => entry?.type === 'text')
    const text = typeof boundText?.id === 'string' ? byId.get(boundText.id) : undefined
    const label = isFrame(element) ? canvasFrameName(raw) : element.type === 'text' ? element.text
      : text?.type === 'text' ? text.text : undefined
    result.push({
      id: element.id,
      type: element.type,
      x: Math.round(element.x),
      y: Math.round(element.y),
      width: Math.round(element.width),
      height: Math.round(element.height),
      ...(label ? { text: label.slice(0, 200) } : {})
    })
    if (result.length >= 200) break
  }
  return result
}
