import { createHash } from 'node:crypto'
import {
  UNDATED_NOTE_DAY,
  isNoteDay,
  isUndatedNoteDay,
  localNoteDay
} from '../../../../kun/src/contracts/daily-notes'
import type { DailyNoteQuadrant } from '../../../../kun/src/contracts/daily-notes-markdown'
import type { DidaRegion, DidaSyncConfig } from '../../../shared/daily-notes-dida365'
import { DIDA_INBOX_PROJECT_ALIAS } from './config'
import type { DidaChecklistItem, DidaTask, DidaTaskMutationPayload } from './client'

/** Fixed RFC 4122 UUID namespace reserved for Kun <-> Dida365 deterministic task IDs. */
const DIDA_UUID_NAMESPACE = '6f8a2b14-3d90-4c51-a217-9e6d82b44c10'

export type NormalizedSubtask = {
  title: string
  done: boolean
}

export type NormalizedSyncTask = {
  title: string
  done: boolean
  /** `YYYY-MM-DD` or `'inbox'` (`UNDATED_NOTE_DAY`). */
  day: string
  quadrant: DailyNoteQuadrant | null
  notes: string[]
  /** Remote project ID, or `'inbox'` for the Inbox list. */
  projectKey: string
  /** Deduplicated sorted tag names. */
  tags: string[]
  /** First-level subtasks / checklist items in display order. */
  subtasks: NormalizedSubtask[]
}

export type SubtaskLinkMap = Record<string, string> // localSubtaskUuid -> remoteItemId

export type ThreeWayMergeResult = {
  merged: NormalizedSyncTask
  needsLocalWrite: boolean
  needsRemoteWrite: boolean
  conflictFields: string[]
}

function uuidToBytes(uuid: string): Buffer {
  return Buffer.from(uuid.replace(/-/g, ''), 'hex')
}

/** Deterministic RFC 4122 UUID v5 (lowercase), matching `dailyNoteTaskIdSchema`. */
export function deterministicUuidV5(name: string, namespace = DIDA_UUID_NAMESPACE): string {
  const hash = createHash('sha1').update(uuidToBytes(namespace)).update(name, 'utf8').digest()
  const bytes = Buffer.from(hash.subarray(0, 16))
  bytes[6] = (bytes[6]! & 0x0f) | 0x50 // version 5
  bytes[8] = (bytes[8]! & 0x3f) | 0x80 // RFC 4122 variant
  const hex = bytes.toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

export function didaTaskUuid(region: DidaRegion, remoteTaskId: string): string {
  return deterministicUuidV5(`${region}:task:${remoteTaskId}`)
}

export function didaSubtaskUuid(region: DidaRegion, remoteTaskId: string, remoteItemId: string): string {
  return deterministicUuidV5(`${region}:item:${remoteTaskId}:${remoteItemId}`)
}

/** Organization list ID compatible with `/^[A-Za-z0-9_-]{8,64}$/`. */
export function didaListOrganizationId(region: DidaRegion, remoteProjectId: string): string {
  const digest = createHash('sha256').update(`${region}:list:${remoteProjectId}`).digest('hex').slice(0, 16)
  return `dida_l_${digest}`
}

/** Organization tag ID compatible with `/^[A-Za-z0-9_-]{8,64}$/`. */
export function didaTagOrganizationId(tagName: string): string {
  const digest = createHash('sha256').update(`tag:${normalizeTagKey(tagName)}`).digest('hex').slice(0, 16)
  return `dida_t_${digest}`
}

export function normalizeTagKey(name: string): string {
  return name.trim().toLocaleLowerCase()
}

export function normalizeTagNames(names: readonly string[] | undefined): string[] {
  if (!names?.length) return []
  const byKey = new Map<string, string>()
  for (const raw of names) {
    const clean = raw.trim().slice(0, 80)
    if (!clean) continue
    const key = normalizeTagKey(clean)
    if (!byKey.has(key)) byKey.set(key, clean)
  }
  return [...byKey.values()].sort((a, b) => normalizeTagKey(a).localeCompare(normalizeTagKey(b)))
}

export function parseDidaDate(raw?: string | null): Date | null {
  if (!raw || typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  // Normalize `+0800` / `-0500` offset into ISO `+08:00` / `-05:00` for reliable Date parsing.
  const normalized = trimmed.replace(/([+-]\d{2})(\d{2})$/, '$1:$2')
  const ms = Date.parse(normalized)
  if (!Number.isFinite(ms)) return null
  return new Date(ms)
}

export function formatDidaDate(date: Date): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  const hours = String(date.getHours()).padStart(2, '0')
  const minutes = String(date.getMinutes()).padStart(2, '0')
  const seconds = String(date.getSeconds()).padStart(2, '0')
  const offsetMinutes = -date.getTimezoneOffset()
  const sign = offsetMinutes >= 0 ? '+' : '-'
  const absOffset = Math.abs(offsetMinutes)
  const offHours = String(Math.floor(absOffset / 60)).padStart(2, '0')
  const offMins = String(absOffset % 60).padStart(2, '0')
  return `${year}-${month}-${day}T${hours}:${minutes}:${seconds}${sign}${offHours}${offMins}`
}

export function localTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

export function isInboxProjectId(projectId: string | undefined | null, knownInboxId?: string | null): boolean {
  if (!projectId) return true
  if (projectId === DIDA_INBOX_PROJECT_ALIAS) return true
  if (knownInboxId && projectId === knownInboxId) return true
  return /^inbox/i.test(projectId)
}

export function quadrantToDidaPriority(quadrant: DailyNoteQuadrant | null): number {
  switch (quadrant) {
    case 1: return 5
    case 2: return 3
    case 3: return 1
    case 4:
    case null:
    default:
      return 0
  }
}

export function didaPriorityToQuadrant(
  priority: number | undefined | null,
  fallbackBaseQuadrant: DailyNoteQuadrant | null = null
): DailyNoteQuadrant | null {
  if (priority === 5) return 1
  if (priority === 3) return 2
  if (priority === 1) return 3
  // Preserve local quadrant 4 when remote priority remains 0 (no priority).
  if ((priority === 0 || priority == null) && fallbackBaseQuadrant === 4) return 4
  return null
}

export function extractRemoteNotes(task: DidaTask): string[] {
  const hasItems = Array.isArray(task.items) && task.items.length > 0
  const primary = hasItems
    ? (typeof task.desc === 'string' && task.desc.trim() ? task.desc : (typeof task.content === 'string' ? task.content : ''))
    : (typeof task.content === 'string' && task.content.trim() ? task.content : (typeof task.desc === 'string' ? task.desc : ''))
  if (!primary) return []
  const lines = primary.replace(/\r\n?/g, '\n').split('\n')
  while (lines.length > 0 && !lines[lines.length - 1]!.trim()) lines.pop()
  while (lines.length > 0 && !lines[0]!.trim()) lines.shift()
  return lines
}

export function resolveRemoteTaskDay(task: DidaTask): { day: string; remoteHasDate: boolean } {
  const due = parseDidaDate(task.dueDate)
  if (due) return { day: localNoteDay(due), remoteHasDate: true }
  const start = parseDidaDate(task.startDate)
  if (start) return { day: localNoteDay(start), remoteHasDate: true }
  if (task.status === 2) {
    const completed = parseDidaDate(task.completedTime)
    if (completed) return { day: localNoteDay(completed), remoteHasDate: false }
  }
  return { day: UNDATED_NOTE_DAY, remoteHasDate: false }
}

export function normalizeRemoteTask(
  task: DidaTask,
  config: DidaSyncConfig,
  options?: {
    knownInboxProjectId?: string | null
    baseLocalQuadrant?: DailyNoteQuadrant | null
  }
): { normalized: NormalizedSyncTask; remoteHasDate: boolean } {
  const { day, remoteHasDate } = resolveRemoteTaskDay(task)
  const projectKey = isInboxProjectId(task.projectId, options?.knownInboxProjectId)
    ? DIDA_INBOX_PROJECT_ALIAS
    : task.projectId
  const sortedItems = Array.isArray(task.items)
    ? [...task.items].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
    : []
  const normalized: NormalizedSyncTask = {
    title: (task.title ?? '').replace(/[\r\n]+/g, ' ').trim(),
    done: task.status === 2,
    day,
    quadrant: config.syncQuadrantPriority
      ? didaPriorityToQuadrant(task.priority, options?.baseLocalQuadrant ?? null)
      : null,
    notes: extractRemoteNotes(task),
    projectKey,
    tags: config.syncTags ? normalizeTagNames(task.tags) : [],
    subtasks: config.syncSubtasks
      ? sortedItems
          .map(item => ({
            title: (item.title ?? '').replace(/[\r\n]+/g, ' ').trim(),
            done: Boolean(item.status && item.status !== 0)
          }))
          .filter(item => item.title.length > 0)
      : []
  }
  return { normalized, remoteHasDate }
}

export function applyConfigMask(task: NormalizedSyncTask, config: DidaSyncConfig): NormalizedSyncTask {
  return {
    title: task.title.replace(/[\r\n]+/g, ' ').trim(),
    done: Boolean(task.done),
    day: task.day,
    quadrant: config.syncQuadrantPriority ? task.quadrant : null,
    notes: task.notes,
    projectKey: task.projectKey,
    tags: config.syncTags ? normalizeTagNames(task.tags) : [],
    subtasks: config.syncSubtasks
      ? task.subtasks
          .map(sub => ({ title: sub.title.replace(/[\r\n]+/g, ' ').trim(), done: Boolean(sub.done) }))
          .filter(sub => sub.title.length > 0)
      : []
  }
}

export function hashNormalizedTask(task: NormalizedSyncTask): string {
  return createHash('sha256').update(JSON.stringify(task)).digest('hex')
}

function fieldEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

const MERGE_FIELDS: readonly (keyof NormalizedSyncTask)[] = [
  'title',
  'done',
  'day',
  'quadrant',
  'notes',
  'projectKey',
  'tags',
  'subtasks'
]

export function threeWayMergeTask(
  base: NormalizedSyncTask,
  local: NormalizedSyncTask,
  remote: NormalizedSyncTask
): ThreeWayMergeResult {
  const merged = { ...base } as Record<string, unknown>
  const conflictFields: string[] = []
  let needsLocalWrite = false
  let needsRemoteWrite = false

  for (const field of MERGE_FIELDS) {
    const baseVal = base[field]
    const localVal = local[field]
    const remoteVal = remote[field]
    const localChanged = !fieldEqual(localVal, baseVal)
    const remoteChanged = !fieldEqual(remoteVal, baseVal)

    if (!localChanged && !remoteChanged) {
      merged[field] = baseVal
    } else if (localChanged && !remoteChanged) {
      merged[field] = localVal
      needsRemoteWrite = true
    } else if (!localChanged && remoteChanged) {
      merged[field] = remoteVal
      needsLocalWrite = true
    } else if (fieldEqual(localVal, remoteVal)) {
      merged[field] = localVal
    } else {
      conflictFields.push(field)
      merged[field] = localVal
    }
  }

  return {
    merged: merged as NormalizedSyncTask,
    needsLocalWrite,
    needsRemoteWrite,
    conflictFields
  }
}

function shiftDateKeepingLocalTime(baseDate: Date, targetDay: string): Date {
  const [year, month, day] = targetDay.split('-').map(Number)
  return new Date(
    year!,
    month! - 1,
    day!,
    baseDate.getHours(),
    baseDate.getMinutes(),
    baseDate.getSeconds(),
    baseDate.getMilliseconds()
  )
}

export function buildDidaDateFields(
  localDay: string,
  baseRemote?: DidaTask | null,
  options?: { keepUndatedCompleted?: boolean }
): Pick<DidaTaskMutationPayload, 'startDate' | 'dueDate' | 'isAllDay' | 'timeZone'> {
  if (isUndatedNoteDay(localDay) || !isNoteDay(localDay)) {
    const hadRemoteDate = Boolean(baseRemote?.startDate || baseRemote?.dueDate)
    return {
      ...(hadRemoteDate ? { startDate: null, dueDate: null, isAllDay: false } : {}),
      timeZone: baseRemote?.timeZone ?? localTimeZone()
    }
  }
  if (options?.keepUndatedCompleted && baseRemote && !baseRemote.dueDate && !baseRemote.startDate) {
    return {
      startDate: undefined,
      dueDate: undefined,
      isAllDay: baseRemote.isAllDay,
      timeZone: baseRemote.timeZone ?? localTimeZone()
    }
  }

  const baseDue = parseDidaDate(baseRemote?.dueDate)
  const baseStart = parseDidaDate(baseRemote?.startDate)
  const anchor = baseDue ?? baseStart
  if (anchor && localNoteDay(anchor) === localDay) {
    return {
      ...(baseRemote?.startDate ? { startDate: baseRemote.startDate } : {}),
      ...(baseRemote?.dueDate ? { dueDate: baseRemote.dueDate } : {}),
      ...(typeof baseRemote?.isAllDay === 'boolean' ? { isAllDay: baseRemote.isAllDay } : {}),
      timeZone: baseRemote?.timeZone ?? localTimeZone()
    }
  }

  if (anchor && baseRemote?.isAllDay === false) {
    const shiftedAnchor = shiftDateKeepingLocalTime(anchor, localDay)
    const deltaMs = shiftedAnchor.getTime() - anchor.getTime()
    return {
      ...(baseStart ? { startDate: formatDidaDate(new Date(baseStart.getTime() + deltaMs)) } : {}),
      ...(baseDue ? { dueDate: formatDidaDate(new Date(baseDue.getTime() + deltaMs)) } : {}),
      isAllDay: false,
      timeZone: baseRemote.timeZone ?? localTimeZone()
    }
  }

  const [year, month, day] = localDay.split('-').map(Number)
  const startOfDay = new Date(year!, month! - 1, day!, 0, 0, 0, 0)
  const formatted = formatDidaDate(startOfDay)
  return {
    startDate: formatted,
    dueDate: formatted,
    isAllDay: true,
    timeZone: baseRemote?.timeZone ?? localTimeZone()
  }
}

export function buildDidaMutationPayload(input: {
  task: NormalizedSyncTask
  localSubtasks: Array<{ taskId: string; title: string; done: boolean }>
  config: DidaSyncConfig
  subtaskLinks: SubtaskLinkMap
  baseRemote?: DidaTask | null
  targetProjectId?: string
  keepUndatedCompleted?: boolean
}): DidaTaskMutationPayload {
  const { task, localSubtasks, config, subtaskLinks, baseRemote } = input
  const existingItemsById = new Map<string, DidaChecklistItem>()
  for (const item of baseRemote?.items ?? []) {
    if (item.id) existingItemsById.set(item.id, item)
  }

  let items: DidaChecklistItem[] | undefined
  if (config.syncSubtasks) {
    items = localSubtasks.map((sub, index) => {
      const linkedRemoteId = subtaskLinks[sub.taskId]
      const preserved = linkedRemoteId ? existingItemsById.get(linkedRemoteId) : undefined
      return {
        ...(preserved ?? {}),
        ...(linkedRemoteId ? { id: linkedRemoteId } : {}),
        title: sub.title,
        status: sub.done ? 1 : 0,
        sortOrder: (index + 1) * 100
      }
    })
  } else if (baseRemote?.items) {
    items = baseRemote.items
  }

  const notesText = task.notes.join('\n')
  const hasItems = Boolean(items && items.length > 0)
  const dateFields = buildDidaDateFields(task.day, baseRemote, {
    keepUndatedCompleted: input.keepUndatedCompleted
  })

  const payload: DidaTaskMutationPayload = {
    ...(baseRemote?.id ? { id: baseRemote.id } : {}),
    ...(input.targetProjectId && input.targetProjectId !== DIDA_INBOX_PROJECT_ALIAS
      ? { projectId: input.targetProjectId }
      : {}),
    title: task.title,
    ...dateFields,
    ...(baseRemote?.reminders ? { reminders: baseRemote.reminders } : {}),
    ...(baseRemote?.repeatFlag ? { repeatFlag: baseRemote.repeatFlag } : {}),
    ...(typeof baseRemote?.sortOrder === 'number' ? { sortOrder: baseRemote.sortOrder } : {}),
    priority: config.syncQuadrantPriority
      ? quadrantToDidaPriority(task.quadrant)
      : (baseRemote?.priority ?? 0),
    ...(config.syncTags ? { tags: task.tags } : baseRemote?.tags ? { tags: baseRemote.tags } : {})
  }

  if (hasItems) {
    payload.items = items
    payload.desc = notesText
    payload.content = ''
    payload.kind = 'CHECKLIST'
  } else {
    payload.content = notesText
    if (baseRemote?.desc !== undefined) payload.desc = ''
    if (items) payload.items = []
    payload.kind = baseRemote?.kind === 'NOTE' ? 'NOTE' : 'TEXT'
  }

  return payload
}

export function summarizeTaskForConflict(task: NormalizedSyncTask): string {
  const parts = [
    `${task.done ? '[已完成]' : '[未完成]'} ${task.title}`,
    `日期: ${isUndatedNoteDay(task.day) ? '无日期(收集箱)' : task.day}`
  ]
  if (task.quadrant) parts.push(`象限: !${task.quadrant}`)
  if (task.tags.length > 0) parts.push(`标签: ${task.tags.join(', ')}`)
  if (task.subtasks.length > 0) {
    const doneCount = task.subtasks.filter(s => s.done).length
    parts.push(`子任务: ${doneCount}/${task.subtasks.length}`)
  }
  if (task.notes.length > 0) parts.push(`备注: ${task.notes.join(' / ').slice(0, 120)}`)
  return parts.join('\n')
}
