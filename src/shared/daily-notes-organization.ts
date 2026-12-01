import { z } from 'zod'
import type { DailyNoteTextChange } from '../../kun/src/contracts/daily-notes-markdown'

/**
 * Local-only organization for Daily Notes tasks: groups contain lists, lists
 * contain tasks, and tags are attached to tasks.
 *
 * Assignments are keyed by the stable Markdown task id
 * (`<!--kun:todo=<uuid>-->`, exposed by the note parser as `taskId`). Task
 * text, file line numbers and note dates are never used as keys, so editing a
 * note cannot silently re-point an assignment at another task.
 *
 * This module never writes Markdown. A classification change therefore cannot
 * rewrite ordinary notes, move sub-trees, or change task text, completion,
 * date or quadrant. Assignments cover sub-tasks too: organizing a task never
 * changes its indentation or parent, so a view must keep a sub-task under its
 * top-level ancestor even when the sub-task has its own list or tags.
 *
 * Tasks without an id stay in the Inbox; they receive an id only when the user
 * explicitly adopts one, through the revision-checked note writer and
 * `dailyNoteTaskIdChange`. Create mutations carry caller-generated ids (for
 * example `crypto.randomUUID()`), never names, dates or line numbers.
 */

export const DAILY_NOTES_ORGANIZATION_VERSION = 1

/** The always-present Inbox list. It is not stored in `lists`. */
export const DAILY_NOTES_ORGANIZATION_INBOX_ID = 'inbox'

export const dailyNotesOrganizationIdSchema = z.string().regex(
  /^[A-Za-z0-9_-]{8,64}$/,
  'Organization ids must be 8-64 URL-safe characters'
)

/**
 * Mirrors the task marker already written by the notebook layer. Uppercase
 * UUIDs are not accepted, matching that parser.
 */
export const dailyNoteTaskIdSchema = z.string().regex(
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
  'Task ids must be lowercase UUIDs written by the note parser'
)

const organizationNameSchema = z.string().trim().min(1, 'Name cannot be empty').max(80, 'Name is too long')

/**
 * List references accept the Inbox id: task assignment treats it as the Inbox,
 * while rename/move/delete report it as a reserved list instead of a shape error.
 */
const listReferenceSchema = z.union([
  z.literal(DAILY_NOTES_ORGANIZATION_INBOX_ID),
  dailyNotesOrganizationIdSchema
])

export const dailyNotesOrganizationGroupSchema = z.strictObject({
  id: dailyNotesOrganizationIdSchema,
  name: organizationNameSchema
})
export type DailyNotesOrganizationGroup = z.infer<typeof dailyNotesOrganizationGroupSchema>

export const dailyNotesOrganizationListSchema = z.strictObject({
  id: dailyNotesOrganizationIdSchema,
  name: organizationNameSchema,
  /** `null` means the list is not inside any group. */
  groupId: dailyNotesOrganizationIdSchema.nullable()
})
export type DailyNotesOrganizationList = z.infer<typeof dailyNotesOrganizationListSchema>

export const dailyNotesOrganizationTagSchema = z.strictObject({
  id: dailyNotesOrganizationIdSchema,
  name: organizationNameSchema
})
export type DailyNotesOrganizationTag = z.infer<typeof dailyNotesOrganizationTagSchema>

export const dailyNotesTaskOrganizationSchema = z.strictObject({
  /** `null` means the task is in the Inbox. */
  listId: dailyNotesOrganizationIdSchema.nullable(),
  tagIds: z.array(dailyNotesOrganizationIdSchema).max(50)
})
export type DailyNotesTaskOrganization = z.infer<typeof dailyNotesTaskOrganizationSchema>

export const dailyNotesOrganizationSnapshotSchema = z.strictObject({
  version: z.literal(DAILY_NOTES_ORGANIZATION_VERSION),
  /** Monotonic local revision used for compare-and-swap writes. */
  revision: z.number().int().nonnegative(),
  groups: z.array(dailyNotesOrganizationGroupSchema).max(200),
  lists: z.array(dailyNotesOrganizationListSchema).max(500),
  tags: z.array(dailyNotesOrganizationTagSchema).max(200),
  tasks: z.record(dailyNoteTaskIdSchema, dailyNotesTaskOrganizationSchema).refine(
    (tasks) => Object.keys(tasks).length <= 20_000,
    'Too many task assignments'
  )
})
export type DailyNotesOrganizationSnapshot = z.infer<typeof dailyNotesOrganizationSnapshotSchema>

export function emptyDailyNotesOrganization(): DailyNotesOrganizationSnapshot {
  return { version: DAILY_NOTES_ORGANIZATION_VERSION, revision: 0, groups: [], lists: [], tags: [], tasks: {} }
}

/** Lists are addressed by id; `null` is stored for the Inbox and resolved here. */
export function resolveDailyNotesTaskListId(
  snapshot: DailyNotesOrganizationSnapshot,
  taskId: string
): string {
  return snapshot.tasks[taskId]?.listId ?? DAILY_NOTES_ORGANIZATION_INBOX_ID
}

export function resolveDailyNotesTaskTagIds(
  snapshot: DailyNotesOrganizationSnapshot,
  taskId: string
): string[] {
  return [...(snapshot.tasks[taskId]?.tagIds ?? [])]
}

/** Referential checks that Zod cannot express across collections. */
export function findDailyNotesOrganizationIntegrityErrors(
  snapshot: DailyNotesOrganizationSnapshot
): string[] {
  const errors: string[] = []
  errors.push(...duplicateIds('group', snapshot.groups.map((group) => group.id)))
  errors.push(...duplicateIds('list', snapshot.lists.map((list) => list.id)))
  errors.push(...duplicateIds('tag', snapshot.tags.map((tag) => tag.id)))

  const groupIds = new Set(snapshot.groups.map((group) => group.id))
  const listIds = new Set(snapshot.lists.map((list) => list.id))
  const tagIds = new Set(snapshot.tags.map((tag) => tag.id))

  for (const list of snapshot.lists) {
    if (list.id === DAILY_NOTES_ORGANIZATION_INBOX_ID) errors.push('The Inbox id is reserved')
    if (list.groupId !== null && !groupIds.has(list.groupId)) {
      errors.push(`List ${list.id} references missing group ${list.groupId}`)
    }
  }
  for (const [taskId, assignment] of Object.entries(snapshot.tasks)) {
    if (assignment.listId !== null && !listIds.has(assignment.listId)) {
      errors.push(`Task ${taskId} references missing list ${assignment.listId}`)
    }
    if (new Set(assignment.tagIds).size !== assignment.tagIds.length) {
      errors.push(`Task ${taskId} repeats a tag`)
    }
    for (const tagId of assignment.tagIds) {
      if (!tagIds.has(tagId)) errors.push(`Task ${taskId} references missing tag ${tagId}`)
    }
  }
  return errors
}

function duplicateIds(kind: string, ids: string[]): string[] {
  const seen = new Set<string>()
  const duplicate = new Set<string>()
  for (const id of ids) {
    if (seen.has(id)) duplicate.add(id)
    seen.add(id)
  }
  return [...duplicate].map((id) => `Duplicate ${kind} id ${id}`)
}

export type DailyNotesOrganizationMutation =
  | { kind: 'create-group'; id: string; name: string }
  | { kind: 'rename-group'; groupId: string; name: string }
  | { kind: 'delete-group'; groupId: string }
  | { kind: 'create-list'; id: string; name: string; groupId: string | null }
  | { kind: 'rename-list'; listId: string; name: string }
  | { kind: 'move-list'; listId: string; groupId: string | null }
  | { kind: 'delete-list'; listId: string }
  | { kind: 'create-tag'; id: string; name: string }
  | { kind: 'rename-tag'; tagId: string; name: string }
  | { kind: 'delete-tag'; tagId: string }
  | {
      kind: 'set-task-organization'
      taskId: string
      /** Omit to keep the current list; `null` or the Inbox id moves to the Inbox. */
      listId?: string | null
      /** Omit to keep the current tags; send `[]` to clear them. */
      tagIds?: string[]
    }

const createGroupMutationSchema = z.strictObject({
  kind: z.literal('create-group'),
  id: dailyNotesOrganizationIdSchema,
  name: organizationNameSchema
})
const createListMutationSchema = z.strictObject({
  kind: z.literal('create-list'),
  id: dailyNotesOrganizationIdSchema,
  name: organizationNameSchema,
  groupId: dailyNotesOrganizationIdSchema.nullable()
})
const createTagMutationSchema = z.strictObject({
  kind: z.literal('create-tag'),
  id: dailyNotesOrganizationIdSchema,
  name: organizationNameSchema
})
const setTaskOrganizationMutationSchema = z.strictObject({
  kind: z.literal('set-task-organization'),
  taskId: dailyNoteTaskIdSchema,
  /** Omitted keeps the current list; `null` or the Inbox id means the Inbox. */
  listId: listReferenceSchema.nullable().optional(),
  tagIds: z.array(dailyNotesOrganizationIdSchema).max(50).optional()
})

/** Runtime boundary for untrusted IPC input; mutating commands carry stable ids. */
export const dailyNotesOrganizationMutationSchema = z.discriminatedUnion('kind', [
  createGroupMutationSchema,
  z.strictObject({ kind: z.literal('rename-group'), groupId: dailyNotesOrganizationIdSchema, name: organizationNameSchema }),
  z.strictObject({ kind: z.literal('delete-group'), groupId: dailyNotesOrganizationIdSchema }),
  createListMutationSchema,
  z.strictObject({ kind: z.literal('rename-list'), listId: listReferenceSchema, name: organizationNameSchema }),
  z.strictObject({
    kind: z.literal('move-list'),
    listId: listReferenceSchema,
    groupId: dailyNotesOrganizationIdSchema.nullable()
  }),
  z.strictObject({ kind: z.literal('delete-list'), listId: listReferenceSchema }),
  createTagMutationSchema,
  z.strictObject({ kind: z.literal('rename-tag'), tagId: dailyNotesOrganizationIdSchema, name: organizationNameSchema }),
  z.strictObject({ kind: z.literal('delete-tag'), tagId: dailyNotesOrganizationIdSchema }),
  setTaskOrganizationMutationSchema
])

export type DailyNotesOrganizationRejectionCode =
  | 'invalid-mutation'
  | 'duplicate-id'
  | 'reserved-list'
  | 'unknown-group'
  | 'unknown-list'
  | 'unknown-tag'
  | 'invalid-task-id'

export type DailyNotesOrganizationApplyResult =
  | { status: 'applied'; snapshot: DailyNotesOrganizationSnapshot; changed: boolean }
  | { status: 'rejected'; code: DailyNotesOrganizationRejectionCode; message: string }

export type DailyNotesOrganizationMutationResult =
  | { status: 'saved'; snapshot: DailyNotesOrganizationSnapshot; changed: boolean }
  | { status: 'conflict'; snapshot: DailyNotesOrganizationSnapshot }
  | Extract<DailyNotesOrganizationApplyResult, { status: 'rejected' }>

function rejected(code: DailyNotesOrganizationRejectionCode, message: string): DailyNotesOrganizationApplyResult {
  return { status: 'rejected', code, message }
}

function cloneSnapshot(snapshot: DailyNotesOrganizationSnapshot): DailyNotesOrganizationSnapshot {
  return {
    ...snapshot,
    groups: snapshot.groups.map((group) => ({ ...group })),
    lists: snapshot.lists.map((list) => ({ ...list })),
    tags: snapshot.tags.map((tag) => ({ ...tag })),
    tasks: Object.fromEntries(
      Object.entries(snapshot.tasks).map(([taskId, assignment]) => [
        taskId,
        { listId: assignment.listId, tagIds: [...assignment.tagIds] }
      ])
    )
  }
}

function applied(snapshot: DailyNotesOrganizationSnapshot, before: string): DailyNotesOrganizationApplyResult {
  return { status: 'applied', snapshot, changed: JSON.stringify(snapshot) !== before }
}

/**
 * Pure reducer. It preserves `revision`; the store owns revision bumps.
 * Every collection keeps array order so lists can be rendered deterministically.
 */
export function applyDailyNotesOrganizationMutation(
  snapshot: DailyNotesOrganizationSnapshot,
  mutation: DailyNotesOrganizationMutation
): DailyNotesOrganizationApplyResult {
  const before = JSON.stringify(snapshot)
  const next = cloneSnapshot(snapshot)

  switch (mutation.kind) {
    case 'create-group': {
      if (next.groups.some((group) => group.id === mutation.id)) {
        return rejected('duplicate-id', `Group ${mutation.id} already exists`)
      }
      next.groups.push({ id: mutation.id, name: mutation.name })
      return applied(next, before)
    }
    case 'rename-group': {
      const group = next.groups.find((item) => item.id === mutation.groupId)
      if (!group) return rejected('unknown-group', `Group ${mutation.groupId} does not exist`)
      group.name = mutation.name
      return applied(next, before)
    }
    case 'delete-group': {
      if (!next.groups.some((group) => group.id === mutation.groupId)) {
        return rejected('unknown-group', `Group ${mutation.groupId} does not exist`)
      }
      next.groups = next.groups.filter((group) => group.id !== mutation.groupId)
      for (const list of next.lists) if (list.groupId === mutation.groupId) list.groupId = null
      return applied(next, before)
    }
    case 'create-list': {
      if (mutation.id === DAILY_NOTES_ORGANIZATION_INBOX_ID) {
        return rejected('reserved-list', 'The Inbox is implicit and cannot be created')
      }
      if (next.lists.some((list) => list.id === mutation.id)) {
        return rejected('duplicate-id', `List ${mutation.id} already exists`)
      }
      if (mutation.groupId !== null && !next.groups.some((group) => group.id === mutation.groupId)) {
        return rejected('unknown-group', `Group ${mutation.groupId} does not exist`)
      }
      next.lists.push({ id: mutation.id, name: mutation.name, groupId: mutation.groupId })
      return applied(next, before)
    }
    case 'rename-list': {
      if (mutation.listId === DAILY_NOTES_ORGANIZATION_INBOX_ID) {
        return rejected('reserved-list', 'The Inbox cannot be renamed or moved')
      }
      const list = next.lists.find((item) => item.id === mutation.listId)
      if (!list) return rejected('unknown-list', `List ${mutation.listId} does not exist`)
      list.name = mutation.name
      return applied(next, before)
    }
    case 'move-list': {
      if (mutation.listId === DAILY_NOTES_ORGANIZATION_INBOX_ID) {
        return rejected('reserved-list', 'The Inbox cannot be renamed or moved')
      }
      const list = next.lists.find((item) => item.id === mutation.listId)
      if (!list) return rejected('unknown-list', `List ${mutation.listId} does not exist`)
      if (mutation.groupId !== null && !next.groups.some((group) => group.id === mutation.groupId)) {
        return rejected('unknown-group', `Group ${mutation.groupId} does not exist`)
      }
      list.groupId = mutation.groupId
      return applied(next, before)
    }
    case 'delete-list': {
      if (mutation.listId === DAILY_NOTES_ORGANIZATION_INBOX_ID) {
        return rejected('reserved-list', 'The Inbox cannot be deleted')
      }
      if (!next.lists.some((list) => list.id === mutation.listId)) {
        return rejected('unknown-list', `List ${mutation.listId} does not exist`)
      }
      next.lists = next.lists.filter((list) => list.id !== mutation.listId)
      for (const [taskId, assignment] of Object.entries(next.tasks)) {
        if (assignment.listId !== mutation.listId) continue
        assignment.listId = null
        if (assignment.tagIds.length === 0) delete next.tasks[taskId]
      }
      return applied(next, before)
    }
    case 'create-tag': {
      if (next.tags.some((tag) => tag.id === mutation.id)) {
        return rejected('duplicate-id', `Tag ${mutation.id} already exists`)
      }
      next.tags.push({ id: mutation.id, name: mutation.name })
      return applied(next, before)
    }
    case 'rename-tag': {
      const tag = next.tags.find((item) => item.id === mutation.tagId)
      if (!tag) return rejected('unknown-tag', `Tag ${mutation.tagId} does not exist`)
      // Assignments reference the stable id, so renaming leaves them untouched.
      tag.name = mutation.name
      return applied(next, before)
    }
    case 'delete-tag': {
      if (!next.tags.some((tag) => tag.id === mutation.tagId)) {
        return rejected('unknown-tag', `Tag ${mutation.tagId} does not exist`)
      }
      next.tags = next.tags.filter((tag) => tag.id !== mutation.tagId)
      for (const [taskId, assignment] of Object.entries(next.tasks)) {
        assignment.tagIds = assignment.tagIds.filter((tagId) => tagId !== mutation.tagId)
        if (assignment.listId === null && assignment.tagIds.length === 0) delete next.tasks[taskId]
      }
      return applied(next, before)
    }
    case 'set-task-organization': {
      if (!dailyNoteTaskIdSchema.safeParse(mutation.taskId).success) {
        return rejected('invalid-task-id', 'A task must be addressed by its stable Markdown task id')
      }
      const existing = next.tasks[mutation.taskId]
      const requestedListId = mutation.listId
      const listId = requestedListId === undefined
        ? existing?.listId ?? null
        : requestedListId === DAILY_NOTES_ORGANIZATION_INBOX_ID
          ? null
          : requestedListId
      if (listId !== null && !next.lists.some((list) => list.id === listId)) {
        return rejected('unknown-list', `List ${listId} does not exist`)
      }
      const tagIds = [...new Set(mutation.tagIds ?? existing?.tagIds ?? [])]
      for (const tagId of tagIds) {
        if (!next.tags.some((tag) => tag.id === tagId)) {
          return rejected('unknown-tag', `Tag ${tagId} does not exist`)
        }
      }
      if (listId === null && tagIds.length === 0) {
        // No assignment means the Inbox default; legacy tasks are never migrated.
        delete next.tasks[mutation.taskId]
      } else {
        next.tasks[mutation.taskId] = { listId, tagIds }
      }
      return applied(next, before)
    }
  }
}

const TASK_LINE = /^(\s*[-+*]\s+\[[ xX]\])(.*)$/
const TASK_ID_MARKER = /^ +<!--kun:todo=([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})-->/

/**
 * Read the stable id from one raw task line. Only the marker immediately after
 * the checkbox counts, matching the notebook parser.
 */
export function readDailyNoteTaskId(taskLine: string): string | null {
  const line = taskLine.replace(/\r$/, '')
  if (/[\r\n]/.test(line)) return null
  const task = TASK_LINE.exec(line)
  return task ? TASK_ID_MARKER.exec(task[2])?.[1] ?? null : null
}

export function formatDailyNoteTaskIdMarker(taskId: string): string {
  if (!dailyNoteTaskIdSchema.safeParse(taskId).success) throw new Error('Invalid Daily Note task id')
  return `<!--kun:todo=${taskId}-->`
}

export type DailyNoteTaskLineRange = { lineFrom: number; end: number; bodyFrom: number }

/**
 * The one note write this feature can suggest: adopt an identity for a legacy
 * task when the user explicitly categorizes it. Apply it through the existing
 * revision-checked note writer before persisting the assignment. Returns
 * `null` when the task already has an id.
 *
 * The marker is inserted after the checkbox (`- [ ] <!--kun:todo=...--> text`),
 * exactly where the notebook layer writes it. Existing title, trailing link,
 * quadrant, notes and sub-task bytes are only shifted, never rewritten.
 * Recompute the change from the Markdown revision being written; offsets from
 * an older render are not stable.
 */
export function dailyNoteTaskIdChange(
  markdown: string,
  task: DailyNoteTaskLineRange,
  taskId: string
): DailyNoteTextChange | null {
  const { lineFrom, end, bodyFrom } = task
  if (!Number.isInteger(lineFrom) || lineFrom < 0 || (lineFrom > 0 && markdown[lineFrom - 1] !== '\n')) {
    throw new Error('Invalid task line range')
  }
  const newline = markdown.indexOf('\n', lineFrom)
  const rawEnd = newline === -1 ? markdown.length : newline
  const line = markdown.slice(lineFrom, rawEnd).replace(/\r$/, '')
  if (end !== lineFrom + line.length || /[\r\n]/.test(line)) throw new Error('Invalid task line range')
  const match = TASK_LINE.exec(line)
  if (!match) throw new Error('Invalid task line range')
  const checkboxEnd = lineFrom + match[1].length
  const identity = TASK_ID_MARKER.exec(match[2])
  // The older parser stops at the checkbox; the marker-aware parser stops after the id.
  if (bodyFrom !== checkboxEnd && bodyFrom !== checkboxEnd + (identity?.[0].length ?? 0)) {
    throw new Error('Task body offset is outside its line')
  }
  if (identity) return null
  return { from: bodyFrom, to: bodyFrom, insert: ` ${formatDailyNoteTaskIdMarker(taskId)}` }
}
