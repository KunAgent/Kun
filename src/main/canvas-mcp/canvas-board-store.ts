import { randomBytes, randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import type { CanvasAnimation } from '../../shared/canvas-animation'
import { CANVAS_LABEL_TYPES, canvasBindingId, canvasFrameName, canvasRecord, isCanvasLinearPoints, isCanvasNumber } from '../../shared/canvas-element-input'

export const CANVAS_MAX_ELEMENTS = 5_000
export const CANVAS_MAX_BOARD_BYTES = 6 * 1024 * 1024
const MAX_RECENT_OPERATIONS = 64
const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/
const BOARD_ID_PATTERN = /^cb_[a-z0-9]{12}$/
const SHAPE_TYPES = new Set(['rectangle', 'ellipse', 'diamond', 'text', 'arrow', 'line', 'frame'])
const UPDATABLE_PROPS = [
  'x', 'y', 'width', 'height', 'angle', 'text', 'strokeColor', 'backgroundColor', 'fillStyle', 'strokeWidth',
  'strokeStyle', 'roughness', 'opacity', 'fontSize', 'fontFamily', 'textAlign', 'verticalAlign', 'points',
  'groupIds', 'locked', 'link', 'name'
] as const

export const canvasAnimationSchema = z.strictObject({
  particles: z.boolean().optional(),
  autoFocus: z.boolean().optional(),
  steps: z.array(z.strictObject({
    targets: z.array(z.string().regex(ID_PATTERN)).min(1).max(50),
    durationMs: z.number().int().min(100).max(10_000)
  })).max(100)
})

export type CanvasElement = Record<string, unknown> & { id: string; type: string }

export type CanvasBoard = {
  version: 1
  boardId: string
  title: string
  revision: number
  createdAt: string
  updatedAt: string
  elements: CanvasElement[]
  animation?: CanvasAnimation
  appState: Record<string, unknown>
  files: Record<string, unknown>
  /** True while model-authored skeleton elements still need page normalization. */
  pending: boolean
  recentOperations: string[]
}

export type CanvasOperation =
  | { op: 'add'; element: Record<string, unknown> }
  | { op: 'update'; id: string; props: Record<string, unknown> }
  | { op: 'delete'; id: string }

export class CanvasBoardError extends Error {
  constructor(readonly code: 'not_found' | 'invalid' | 'conflict' | 'too_large', message: string, readonly revision?: number) {
    super(message)
    this.name = 'CanvasBoardError'
  }
}

/** Validate replacements against the final scene, but prune stale references on ordinary edits. */
function reconcileAnimation(board: CanvasBoard, replacement?: CanvasAnimation): void {
  if (replacement === undefined && !board.animation) return
  const live = new Set(board.elements.filter((element) => element.isDeleted !== true).map((element) => element.id))
  if (replacement !== undefined) {
    const parsed = canvasAnimationSchema.safeParse(replacement)
    if (!parsed.success) throw new CanvasBoardError('invalid', `invalid animation: ${parsed.error.message}`)
    let totalMs = 0
    for (const { targets, durationMs } of parsed.data.steps) {
      if (new Set(targets).size !== targets.length) throw new CanvasBoardError('invalid', 'duplicate animation target in step')
      for (const id of targets) {
        if (!live.has(id)) throw new CanvasBoardError('invalid', `unknown element ${id} in animation`)
      }
      totalMs += durationMs
    }
    if (totalMs > 120_000) throw new CanvasBoardError('invalid', 'animation exceeds 120 seconds')
    board.animation = parsed.data
  } else if (board.animation) {
    const steps = board.animation.steps
      .map((step) => ({ ...step, targets: step.targets.filter((id) => live.has(id)) }))
      .filter((step) => step.targets.length > 0)
    board.animation = { ...board.animation, steps }
  }
  if (!board.animation?.steps.length) delete board.animation
}

function newElementId(): string {
  return `el_${randomBytes(6).toString('hex')}`
}

function validateEditFields(input: Record<string, unknown>, type: string): void {
  if ((type === 'line' || type === 'arrow') && 'points' in input && !isCanvasLinearPoints(input.points)) {
    throw new CanvasBoardError('invalid', 'points must contain at least two [x, y] pairs of finite numbers')
  }
  if ('label' in input) {
    const label = canvasRecord(input.label)
    if (!label || ('text' in label && typeof label.text !== 'string')) {
      throw new CanvasBoardError('invalid', 'label must be an object with string text')
    }
  }
  if (type === 'text' && 'text' in input && typeof input.text !== 'string') {
    throw new CanvasBoardError('invalid', 'text elements need text')
  }
}

/** Validate a model-authored skeleton; the page converts it with Excalidraw's own converter. */
export function normalizeSkeleton(input: Record<string, unknown>): CanvasElement {
  const type = typeof input.type === 'string' ? input.type : ''
  if (!SHAPE_TYPES.has(type)) throw new CanvasBoardError('invalid', `unsupported element type: ${type || '(missing)'}`)
  if (!isCanvasNumber(input.x) || !isCanvasNumber(input.y)) throw new CanvasBoardError('invalid', 'elements need numeric x and y')
  validateEditFields(input, type)
  const id = typeof input.id === 'string' && ID_PATTERN.test(input.id) ? input.id : newElementId()
  const element: CanvasElement = { ...input, id, type, kunSkeleton: true }
  if (type === 'text' && typeof element.text !== 'string') throw new CanvasBoardError('invalid', 'text elements need text')
  if (type === 'frame') {
    if ('children' in input && (!Array.isArray(input.children) || !input.children.every((child) => typeof child === 'string'))) {
      throw new CanvasBoardError('invalid', 'frame children must be an array of element ids')
    }
    element.children = input.children ?? []
    element.name = canvasFrameName(input) ?? null
    delete element.label
  }
  return element
}

function boundTextId(element: CanvasElement): string | undefined {
  const bound = Array.isArray(element.boundElements) ? element.boundElements : []
  for (const entry of bound) {
    const item = canvasRecord(entry)
    if (item?.type === 'text' && typeof item.id === 'string') return item.id
  }
  return undefined
}

function labelOf(element: CanvasElement, byId: Map<string, CanvasElement>): string | undefined {
  if (element.type === 'frame' || element.type === 'magicframe') return canvasFrameName(element)
  if (typeof element.text === 'string') return element.text
  const label = canvasRecord(element.label)
  if (typeof label?.text === 'string') return label.text
  const textId = boundTextId(element)
  const text = textId ? byId.get(textId)?.text : undefined
  return typeof text === 'string' ? text : undefined
}

/** Compact, model-friendly description of the live elements. */
export function summarizeElements(elements: readonly CanvasElement[], ids?: readonly string[]): Array<Record<string, unknown>> {
  const live = elements.filter((element) => element.isDeleted !== true)
  const byId = new Map(live.map((element) => [element.id, element]))
  const wanted = ids?.length ? new Set(ids) : null
  const summaries: Array<Record<string, unknown>> = []
  for (const element of live) {
    if (typeof element.containerId === 'string' && byId.has(element.containerId)) continue
    if (wanted && !wanted.has(element.id)) continue
    const label = labelOf(element, byId)
    const start = canvasBindingId(element.startBinding ?? element.start)
    const end = canvasBindingId(element.endBinding ?? element.end)
    summaries.push({
      id: element.id,
      type: element.type,
      x: Math.round(Number(element.x) || 0),
      y: Math.round(Number(element.y) || 0),
      ...(isCanvasNumber(element.width) ? { width: Math.round(element.width) } : {}),
      ...(isCanvasNumber(element.height) ? { height: Math.round(element.height) } : {}),
      ...(label ? { text: label.slice(0, 300) } : {}),
      ...(typeof element.strokeColor === 'string' ? { strokeColor: element.strokeColor } : {}),
      ...(typeof element.backgroundColor === 'string' && element.backgroundColor !== 'transparent'
        ? { backgroundColor: element.backgroundColor } : {}),
      ...(start ? { start } : {}),
      ...(end ? { end } : {}),
      ...(Array.isArray(element.groupIds) && element.groupIds.length ? { groupIds: element.groupIds } : {})
    })
  }
  return summaries
}

function applyOperation(elements: CanvasElement[], operation: CanvasOperation): CanvasElement[] {
  if (operation.op === 'add') {
    const element = normalizeSkeleton(operation.element)
    if (elements.some((candidate) => candidate.id === element.id && candidate.isDeleted !== true)) {
      throw new CanvasBoardError('invalid', `element ${element.id} already exists`)
    }
    return [...elements, element]
  }
  const target = elements.find((element) => element.id === operation.id && element.isDeleted !== true)
  if (!target) throw new CanvasBoardError('invalid', `unknown element ${operation.id}`)
  if (operation.op === 'delete') {
    return elements
      .filter((element) => element.id !== target.id && element.containerId !== target.id)
      .map((element) => {
        const next = { ...element }
        if (canvasBindingId(next.startBinding) === target.id) next.startBinding = null
        if (canvasBindingId(next.endBinding) === target.id) next.endBinding = null
        if (canvasBindingId(next.start) === target.id) delete next.start
        if (canvasBindingId(next.end) === target.id) delete next.end
        if (next.frameId === target.id) next.frameId = null
        if (Array.isArray(next.children)) next.children = next.children.filter((child) => child !== target.id)
        if (Array.isArray(next.boundElements)) {
          next.boundElements = next.boundElements.filter((entry) => canvasRecord(entry)?.id !== target.id)
        }
        return next
      })
  }
  validateEditFields(operation.props, target.type)
  const patch: Record<string, unknown> = {}
  for (const key of UPDATABLE_PROPS) {
    if (key in operation.props) patch[key] = operation.props[key]
  }
  const label = canvasRecord(operation.props.label)
  const boundId = boundTextId(target)
  const textId = boundId && elements.some((element) => element.id === boundId && element.type === 'text' && element.isDeleted !== true)
    ? boundId : undefined
  return elements.map((element) => {
    if (element.id === target.id) {
      const next: CanvasElement = { ...element, ...patch, kunDirty: true }
      if (label && CANVAS_LABEL_TYPES.has(target.type) && !textId) next.label = { ...canvasRecord(target.label), ...label }
      if ((target.type === 'frame' || target.type === 'magicframe') && !('name' in patch) && typeof label?.text === 'string') {
        next.name = label.text
      }
      if (typeof patch.text === 'string') next.originalText = patch.text
      return next
    }
    if (label && textId && element.id === textId && typeof label.text === 'string') {
      return { ...element, text: label.text, originalText: label.text, kunDirty: true }
    }
    return element
  })
}

/**
 * File-backed canvas documents. One JSON file per board in the server data
 * directory; writes are atomic and every mutation advances the revision.
 */
export class CanvasBoardStore {
  private queue: Promise<unknown> = Promise.resolve()

  constructor(private readonly dir: string, private readonly nowIso: () => string = () => new Date().toISOString()) {}

  async create(title: string, elements: readonly Record<string, unknown>[] = [], animation?: CanvasAnimation): Promise<CanvasBoard> {
    if (elements.length > CANVAS_MAX_ELEMENTS) throw new CanvasBoardError('too_large', 'too many elements')
    const normalized = elements.map(normalizeSkeleton)
    const ids = new Set<string>()
    for (const element of normalized) {
      if (ids.has(element.id)) throw new CanvasBoardError('invalid', `element ${element.id} already exists`)
      ids.add(element.id)
    }
    const now = this.nowIso()
    const board: CanvasBoard = {
      version: 1,
      boardId: `cb_${randomBytes(6).toString('hex')}`,
      title: title.trim().slice(0, 120) || 'Canvas',
      revision: 1,
      createdAt: now,
      updatedAt: now,
      elements: normalized,
      appState: {},
      files: {},
      pending: elements.length > 0,
      recentOperations: []
    }
    return this.serialize(() => this.write(board, animation))
  }

  async read(boardId: string): Promise<CanvasBoard> {
    if (!BOARD_ID_PATTERN.test(boardId)) throw new CanvasBoardError('not_found', `unknown board ${boardId}`)
    let raw: string
    try {
      raw = await readFile(this.path(boardId), 'utf8')
    } catch {
      throw new CanvasBoardError('not_found', `unknown board ${boardId}`)
    }
    return JSON.parse(raw) as CanvasBoard
  }

  async list(): Promise<Array<Pick<CanvasBoard, 'boardId' | 'title' | 'revision' | 'updatedAt'> & { elementCount: number }>> {
    let names: string[] = []
    try {
      names = await readdir(this.dir)
    } catch {
      return []
    }
    const boards = await Promise.all(names
      .filter((name) => name.endsWith('.json'))
      .map((name) => this.read(name.slice(0, -5)).catch(() => null)))
    return boards
      .filter((board): board is CanvasBoard => board !== null)
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
      .map((board) => ({
        boardId: board.boardId,
        title: board.title,
        revision: board.revision,
        updatedAt: board.updatedAt,
        elementCount: board.elements.filter((element) => element.isDeleted !== true).length
      }))
  }

  async apply(input: {
    boardId: string
    expectedRevision?: number
    operationId?: string
    operations?: readonly CanvasOperation[]
    animation?: CanvasAnimation
  }): Promise<{ board: CanvasBoard; replayed: boolean }> {
    return this.serialize(async () => {
      const board = await this.read(input.boardId)
      if (input.operationId && board.recentOperations.includes(input.operationId)) return { board, replayed: true }
      if (input.expectedRevision !== undefined && input.expectedRevision !== board.revision) {
        throw new CanvasBoardError('conflict', `board is at revision ${board.revision}`, board.revision)
      }
      const operations = input.operations ?? []
      if (!operations.length && input.animation === undefined) {
        throw new CanvasBoardError('invalid', 'provide operations or animation')
      }
      let elements = board.elements
      for (const operation of operations) elements = applyOperation(elements, operation)
      if (elements.length > CANVAS_MAX_ELEMENTS) throw new CanvasBoardError('too_large', 'too many elements')
      const next: CanvasBoard = {
        ...board,
        elements,
        pending: board.pending || operations.some((operation) => operation.op !== 'delete'),
        revision: board.revision + 1,
        updatedAt: this.nowIso(),
        recentOperations: input.operationId
          ? [...board.recentOperations, input.operationId].slice(-MAX_RECENT_OPERATIONS)
          : board.recentOperations
      }
      return { board: await this.write(next, input.animation), replayed: false }
    })
  }

  /** Replace the scene with a full draft from the live editor page. */
  async commit(input: {
    boardId: string
    expectedRevision: number
    elements: readonly Record<string, unknown>[]
    appState?: Record<string, unknown>
    files?: Record<string, unknown>
    title?: string
  }): Promise<CanvasBoard> {
    return this.serialize(async () => {
      const board = await this.read(input.boardId)
      if (input.expectedRevision !== board.revision) {
        throw new CanvasBoardError('conflict', `board is at revision ${board.revision}`, board.revision)
      }
      if (input.elements.length > CANVAS_MAX_ELEMENTS) throw new CanvasBoardError('too_large', 'too many elements')
      const elements = input.elements.map((element) => {
        if (typeof element.id !== 'string' || typeof element.type !== 'string') {
          throw new CanvasBoardError('invalid', 'committed elements need id and type')
        }
        const { kunSkeleton: _skeleton, kunDirty: _dirty, ...rest } = element
        return rest as CanvasElement
      })
      return this.write({
        ...board,
        elements,
        appState: input.appState ?? board.appState,
        files: input.files ?? board.files,
        title: input.title?.trim().slice(0, 120) || board.title,
        pending: false,
        revision: board.revision + 1,
        updatedAt: this.nowIso()
      })
    })
  }

  private path(boardId: string): string {
    return join(this.dir, `${boardId}.json`)
  }

  private async write(board: CanvasBoard, animation?: CanvasAnimation): Promise<CanvasBoard> {
    reconcileAnimation(board, animation)
    const serialized = JSON.stringify(board)
    if (Buffer.byteLength(serialized, 'utf8') > CANVAS_MAX_BOARD_BYTES) {
      throw new CanvasBoardError('too_large', 'board exceeds 6 MiB')
    }
    await mkdir(this.dir, { recursive: true, mode: 0o700 })
    const temporary = `${this.path(board.boardId)}.${randomUUID()}.tmp`
    try {
      await writeFile(temporary, serialized, { encoding: 'utf8', mode: 0o600 })
      await rename(temporary, this.path(board.boardId))
    } finally {
      await rm(temporary, { force: true }).catch(() => undefined)
    }
    return board
  }

  private serialize<T>(task: () => Promise<T>): Promise<T> {
    const next = this.queue.catch(() => undefined).then(task)
    this.queue = next.catch(() => undefined)
    return next
  }
}
