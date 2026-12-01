/**
 * Renderer adapter for the agreed local organization IPC:
 *
 *   api.organization.readOrganization({ scope })
 *   api.organization.mutateOrganization({ scope, expectedRevision, mutation })
 *   api.organization.adoptTaskOrganization({ scope, day, expectedRevision, task })
 *   api.organization.onOrganizationChanged(listener)
 *
 * `scope` is always the notebook identity (`cloud.status.identity`), never the
 * draft scope. Every write is a compare-and-swap on the revision the renderer
 * actually published, and a result for a previous scope is discarded instead of
 * being applied to the new notebook.
 *
 * The adapter never reports success it did not observe: a conflict, a rejection,
 * a stale scope or a missing bridge returns `false` after publishing whatever
 * really landed.
 */
import type { DailyNotesOrganizationMutation } from '@shared/daily-notes-organization'
import type { DailyNotesOrganizationAdoptTaskRequest } from '@shared/daily-notes-organization-ipc'
import type { DesktopOrganizationChange, DesktopOrganizationSnapshot } from '../model'

/** Desktop snapshot plus the store revision used for compare-and-swap. */
export type OrganizationDocument = DesktopOrganizationSnapshot & { revision: number }

export const EMPTY_ORGANIZATION: OrganizationDocument = {
  groups: [],
  lists: [],
  tags: [],
  tasks: {},
  revision: 0
}

export type OrganizationTaskRef = { line: number; text: string }

export type OrganizationBridge = {
  readOrganization: (input: { scope: string }) => Promise<unknown>
  mutateOrganization: (input: {
    scope: string
    expectedRevision: number
    mutation: DailyNotesOrganizationMutation
  }) => Promise<unknown>
  adoptTaskOrganization?: (input: DailyNotesOrganizationAdoptTaskRequest) => Promise<unknown>
  onOrganizationChanged?: (listener: (event?: unknown) => void) => () => void
}

/**
 * Finds the organization bridge without inventing a fallback: a surface without
 * both read and mutate is treated as unavailable.
 */
export function findOrganizationBridge(...candidates: unknown[]): OrganizationBridge | null {
  for (const candidate of candidates) {
    const value = candidate as Partial<OrganizationBridge> | null | undefined
    if (typeof value?.readOrganization === 'function' && typeof value?.mutateOrganization === 'function') {
      return candidate as OrganizationBridge
    }
  }
  return null
}

export type OrganizationNoticeKind =
  | 'unavailable'
  | 'blocked'
  | 'unreadable'
  | 'conflict'
  | 'rejected'
  | 'stale-move'
  | 'stale-scope'
  | 'partial'

export type OrganizationNotice = {
  kind: OrganizationNoticeKind
  code?: string
  message?: string
  /** Steps that really reached the store before a later step failed. */
  landed?: string[]
}

type MutationOutcome =
  | { kind: 'saved'; document: OrganizationDocument; taskId?: string }
  | { kind: 'conflict'; document: OrganizationDocument }
  | { kind: 'rejected'; code?: string; message?: string }
  | { kind: 'unknown'; message?: string }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isDocument(value: unknown): value is OrganizationDocument {
  if (!isRecord(value)) return false
  return Array.isArray(value.groups) && Array.isArray(value.lists) && Array.isArray(value.tags) &&
    isRecord(value.tasks) && typeof value.revision === 'number'
}

function copyDocument(value: unknown): OrganizationDocument {
  const source = value as OrganizationDocument
  return {
    groups: source.groups.map(group => ({ id: group.id, name: group.name })),
    lists: source.lists.map(list => ({ id: list.id, name: list.name, groupId: list.groupId })),
    tags: source.tags.map(tag => ({ id: tag.id, name: tag.name })),
    tasks: Object.fromEntries(
      Object.entries(source.tasks).map(([id, value]) => [id, { listId: value.listId, tagIds: [...value.tagIds] }])
    ),
    revision: source.revision
  }
}

/**
 * Accepts the plain snapshot as well as `{ snapshot }` / `{ status, snapshot }`
 * envelopes, so the renderer does not pin a wrapper the main handler may still
 * be settling.
 */
export function readSnapshotResult(result: unknown): OrganizationDocument | null {
  if (isDocument(result)) return copyDocument(result)
  if (isRecord(result) && isDocument(result.snapshot)) return copyDocument(result.snapshot)
  return null
}

function readTaskId(result: unknown): string | undefined {
  if (!isRecord(result)) return undefined
  if (typeof result.taskId === 'string') return result.taskId
  if (isRecord(result.task) && typeof result.task.taskId === 'string') return result.task.taskId
  return undefined
}

export function readMutationOutcome(result: unknown): MutationOutcome {
  if (!isRecord(result)) return { kind: 'unknown' }
  const status = result.status
  if (status === 'saved') {
    const document = readSnapshotResult(result)
    return document ? { kind: 'saved', document, taskId: readTaskId(result) } : { kind: 'unknown' }
  }
  if (status === 'conflict') {
    const document = readSnapshotResult(result)
    return document ? { kind: 'conflict', document } : { kind: 'unknown' }
  }
  if (status === 'rejected') {
    return {
      kind: 'rejected',
      code: typeof result.code === 'string' ? result.code : undefined,
      message: typeof result.message === 'string' ? result.message : undefined
    }
  }
  // A bare snapshot means the store committed the change.
  const document = readSnapshotResult(result)
  return document ? { kind: 'saved', document } : { kind: 'unknown' }
}

function currentListId(document: OrganizationDocument, taskId: string): string | null {
  return document.tasks[taskId]?.listId ?? null
}

/**
 * One desktop change may need more than one store mutation. Callers must treat
 * a partially applied list as the real state, never as a single transaction.
 */
export function organizationMutations(
  change: DesktopOrganizationChange,
  document: OrganizationDocument,
  createId: () => string
): DailyNotesOrganizationMutation[] {
  switch (change.type) {
    case 'create-group':
      return [{ kind: 'create-group', id: createId(), name: change.name }]
    case 'create-tag':
      return [{ kind: 'create-tag', id: createId(), name: change.name }]
    case 'create-list':
      return [{ kind: 'create-list', id: createId(), name: change.name, groupId: change.groupId }]
    case 'rename-group':
      return [{ kind: 'rename-group', groupId: change.id, name: change.name }]
    case 'rename-tag':
      return [{ kind: 'rename-tag', tagId: change.id, name: change.name }]
    case 'update-list': {
      const list = document.lists.find(item => item.id === change.id)
      const steps: DailyNotesOrganizationMutation[] = []
      if (list && list.name !== change.name) steps.push({ kind: 'rename-list', listId: change.id, name: change.name })
      if (list && list.groupId !== change.groupId) {
        steps.push({ kind: 'move-list', listId: change.id, groupId: change.groupId })
      }
      return steps
    }
    case 'delete-group':
      return [{ kind: 'delete-group', groupId: change.id }]
    case 'delete-list':
      return [{ kind: 'delete-list', listId: change.id }]
    case 'delete-tag':
      return [{ kind: 'delete-tag', tagId: change.id }]
    case 'move-task':
      return [{ kind: 'set-task-organization', taskId: change.taskId, listId: change.listId }]
    case 'set-task-tags':
      return [{ kind: 'set-task-organization', taskId: change.taskId, tagIds: [...change.tagIds] }]
    default:
      return []
  }
}

function defaultCreateId(): string {
  const source = globalThis.crypto as Crypto | undefined
  if (source && typeof source.randomUUID === 'function') return source.randomUUID()
  return `id-${Math.random().toString(36).slice(2, 12)}-${Date.now().toString(36)}`
}

export type OrganizationControllerOptions = {
  bridge: OrganizationBridge | null | undefined
  scope: string | null
  /** False while a draft is unsaved or a save conflicts; writes are refused. */
  canWrite: () => boolean
  publish: (document: OrganizationDocument) => void
  notice: (notice: OrganizationNotice) => void
  createId?: () => string
}

export function createOrganizationController(options: OrganizationControllerOptions) {
  const bridge = options.bridge ?? null
  const createId = options.createId ?? defaultCreateId
  let scope = options.scope
  let document: OrganizationDocument | null = null
  let generation = 0

  function available(): boolean {
    return Boolean(bridge && scope)
  }

  function snapshot(): OrganizationDocument | null {
    return document
  }

  function publish(next: OrganizationDocument): void {
    document = next
    options.publish(next)
  }

  function setScope(next: string | null): void {
    if (next === scope) return
    scope = next
    generation += 1
    document = null
    options.publish(EMPTY_ORGANIZATION)
  }

  function discardStale(token: number, requestScope: string): boolean {
    if (token === generation && requestScope === scope) return false
    options.notice({ kind: 'stale-scope' })
    return true
  }

  async function load(): Promise<boolean> {
    if (!bridge || !scope) {
      options.notice({ kind: 'unavailable' })
      return false
    }
    const token = generation
    const requestScope = scope
    let result: unknown
    try {
      result = await bridge.readOrganization({ scope: requestScope })
    } catch (error) {
      if (discardStale(token, requestScope)) return false
      options.notice({ kind: 'unreadable', message: error instanceof Error ? error.message : undefined })
      return false
    }
    if (discardStale(token, requestScope)) return false
    const next = readSnapshotResult(result)
    if (!next) {
      options.notice({ kind: 'unreadable' })
      return false
    }
    publish(next)
    return true
  }

  function guardWrite(): boolean {
    if (!bridge || !scope) {
      options.notice({ kind: 'unavailable' })
      return false
    }
    if (!document) {
      options.notice({ kind: 'unavailable' })
      return false
    }
    if (!options.canWrite()) {
      options.notice({ kind: 'blocked' })
      return false
    }
    return true
  }

  async function send(
    mutation: DailyNotesOrganizationMutation,
    requestScope: string
  ): Promise<MutationOutcome | null> {
    if (!bridge || !document) return null
    try {
      const result = await bridge.mutateOrganization({
        scope: requestScope,
        expectedRevision: document.revision,
        mutation
      })
      return readMutationOutcome(result)
    } catch (error) {
      return { kind: 'unknown', message: error instanceof Error ? error.message : undefined }
    }
  }

  async function apply(change: DesktopOrganizationChange): Promise<boolean> {
    if (!guardWrite()) return false
    if (change.type === 'move-task' && document && currentListId(document, change.taskId) !== change.expectedListId) {
      // The list changed elsewhere, including a replayed Undo: never overwrite it blindly.
      options.notice({ kind: 'stale-move', code: 'list-changed' })
      return false
    }
    const steps = organizationMutations(change, document as OrganizationDocument, createId)
    if (steps.length === 0) return true
    const token = generation
    const requestScope = scope as string
    const landed: string[] = []
    for (const step of steps) {
      const outcome = await send(step, requestScope)
      if (discardStale(token, requestScope)) return false
      if (!outcome) {
        options.notice({ kind: 'unavailable' })
        return false
      }
      if (outcome.kind === 'saved') {
        landed.push(step.kind)
        publish(outcome.document)
        continue
      }
      if (outcome.kind === 'conflict') {
        publish(outcome.document)
        options.notice({ kind: 'conflict', code: step.kind })
        return false
      }
      if (outcome.kind === 'rejected') {
        options.notice({ kind: landed.length ? 'partial' : 'rejected', code: outcome.code, message: outcome.message, landed })
        return false
      }
      options.notice({ kind: 'unreadable', message: outcome.message, landed })
      return false
    }
    return true
  }

  /**
   * Creating a tag and attaching it are two store calls. The first one lands on
   * its own, so a failed second step reports the created tag instead of
   * pretending the task is now tagged, and existing tags are preserved.
   */
  async function createAndSelectTag(input: { taskId: string; name: string }): Promise<boolean> {
    if (!guardWrite()) return false
    const created = organizationMutations({ type: 'create-tag', name: input.name }, document as OrganizationDocument, createId)
    const step = created[0]
    if (!step) return false
    const token = generation
    const requestScope = scope as string
    const outcome = await send(step, requestScope)
    if (discardStale(token, requestScope)) return false
    if (!outcome) {
      options.notice({ kind: 'unavailable' })
      return false
    }
    if (outcome.kind !== 'saved') {
      if (outcome.kind === 'conflict') publish(outcome.document)
      options.notice({ kind: outcome.kind === 'conflict' ? 'conflict' : 'rejected', code: 'create-tag' })
      return false
    }
    publish(outcome.document)
    const tagId = step.kind === 'create-tag' ? step.id : null
    if (!tagId || !outcome.document.tags.some(tag => tag.id === tagId)) {
      options.notice({ kind: 'partial', code: 'missing-tag', landed: ['create-tag'] })
      return false
    }
    const existing = outcome.document.tasks[input.taskId]?.tagIds ?? []
    const attach: DailyNotesOrganizationMutation = {
      kind: 'set-task-organization',
      taskId: input.taskId,
      tagIds: existing.includes(tagId) ? [...existing] : [...existing, tagId]
    }
    const attached = await send(attach, requestScope)
    if (discardStale(token, requestScope)) return false
    if (!attached) {
      options.notice({ kind: 'partial', code: 'attach-tag', landed: ['create-tag'] })
      return false
    }
    if (attached.kind === 'saved') {
      publish(attached.document)
      return true
    }
    if (attached.kind === 'conflict') publish(attached.document)
    options.notice({ kind: 'partial', code: 'attach-tag', landed: ['create-tag'] })
    return false
  }

  /**
   * First explicit classification of a legacy task. The note keeps its identity
   * only after the store confirms it; the host then re-reads the saved markdown.
   */
  async function adopt(
    input: { day: string; line: number; text: string; revision: string }
  ): Promise<{ ok: boolean; taskId?: string }> {
    if (!bridge?.adoptTaskOrganization) {
      options.notice({ kind: 'unavailable' })
      return { ok: false }
    }
    if (!guardWrite() || !scope) return { ok: false }
    const requestScope = scope
    const token = generation
    let result: unknown
    try {
      result = await bridge.adoptTaskOrganization({
        scope: requestScope,
        day: input.day,
        expectedRevision: input.revision,
        task: { line: input.line, text: input.text }
      })
    } catch (error) {
      if (!discardStale(token, requestScope)) {
        options.notice({ kind: 'unreadable', message: error instanceof Error ? error.message : undefined })
      }
      return { ok: false }
    }
    if (discardStale(token, requestScope)) return { ok: false }
    if (isRecord(result) && result.scope === requestScope) {
      if (result.status === 'adopted' && typeof result.taskId === 'string') return { ok: true, taskId: result.taskId }
      if (result.status === 'conflict' || result.status === 'stale-task') {
        options.notice({ kind: 'conflict', code: 'adopt-task' })
        return { ok: false }
      }
    }
    options.notice({ kind: isRecord(result) && result.status === 'stale-identity' ? 'stale-scope' : 'unreadable' })
    return { ok: false }
  }

  function subscribe(): () => void {
    if (typeof bridge?.onOrganizationChanged !== 'function') return () => undefined
    return bridge.onOrganizationChanged(event => {
      if (isRecord(event) && typeof event.scope === 'string' && event.scope !== scope) return
      void load()
    })
  }

  return { available, snapshot, setScope, load, apply, createAndSelectTag, adopt, subscribe }
}

export type OrganizationController = ReturnType<typeof createOrganizationController>
