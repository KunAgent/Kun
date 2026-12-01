import { shiftDay } from '../calendar'
import type { NoteTask } from '../tasks'

export type DesktopTask = Pick<NoteTask, 'line' | 'parentLine' | 'text' | 'done' | 'quadrant'> & {
  /** The host's persistent task ID, never a line number or a title. */
  id: string
  /** The current Daily Notes page, not a due date. */
  day: string
}

export type DesktopNamedItem = { id: string; name: string }
export type DesktopList = DesktopNamedItem & { groupId: string | null }
export type DesktopTaskOrganization = { listId: string | null; tagIds: string[] }
export type DesktopOrganizationSnapshot = {
  groups: DesktopNamedItem[]
  lists: DesktopList[]
  tags: DesktopNamedItem[]
  tasks: Record<string, DesktopTaskOrganization>
}

export type DesktopOrganizationChange =
  | { type: 'create-group' | 'create-tag'; name: string }
  | { type: 'create-list'; name: string; groupId: string | null }
  | { type: 'rename-group' | 'rename-tag'; id: string; name: string }
  | { type: 'update-list'; id: string; name: string; groupId: string | null }
  | { type: 'delete-group' | 'delete-list' | 'delete-tag'; id: string }
  | { type: 'move-task'; taskId: string; listId: string | null; expectedListId: string | null }
  | { type: 'set-task-tags'; taskId: string; tagIds: string[] }

export type DesktopScope =
  | { kind: 'all' | 'today' | 'week' | 'inbox' | 'completed' }
  | { kind: 'list'; id: string }

export function taskOrganization(snapshot: DesktopOrganizationSnapshot, id: string): DesktopTaskOrganization {
  const value = Object.hasOwn(snapshot.tasks, id) ? snapshot.tasks[id] : undefined
  return {
    listId: value && snapshot.lists.some(list => list.id === value.listId) ? value.listId : null,
    tagIds: value?.tagIds.filter(tagId => snapshot.tags.some(tag => tag.id === tagId)) ?? []
  }
}

export function desktopScopeKey(scope: DesktopScope): string {
  return scope.kind === 'list' ? `list:${scope.id}` : scope.kind
}

export function filterDesktopTasks<T extends DesktopTask>(
  tasks: readonly T[], snapshot: DesktopOrganizationSnapshot, scope: DesktopScope,
  tagIds: readonly string[], today: string
): T[] {
  const weekEnd = shiftDay(today, 6)
  return tasks.filter(task => {
    if (task.parentLine !== null) return false
    if (scope.kind === 'completed' && !task.done) return false
    if (scope.kind === 'today' && task.day !== today) return false
    if (scope.kind === 'week' && (task.day < today || task.day > weekEnd)) return false
    const organization = taskOrganization(snapshot, task.id)
    if (scope.kind === 'inbox' && organization.listId !== null) return false
    if (scope.kind === 'list' && organization.listId !== scope.id) return false
    return tagIds.every(tagId => organization.tagIds.includes(tagId))
  })
}

export type DesktopDateOrder = 'asc' | 'desc'

export function groupDesktopTasksByDay<T extends DesktopTask>(tasks: readonly T[], order: DesktopDateOrder) {
  const byDay = new Map<string, T[]>()
  for (const task of tasks) {
    const day = byDay.get(task.day) ?? []
    day.push(task)
    byDay.set(task.day, day)
  }
  return [...byDay].sort(([a], [b]) => order === 'desc' ? b.localeCompare(a) : a.localeCompare(b))
}

export function desktopMoveDestinations(snapshot: DesktopOrganizationSnapshot, query: string, inboxLabel: string, ungroupedLabel: string) {
  const needle = query.trim().toLocaleLowerCase()
  const matches = (text: string) => text.toLocaleLowerCase().includes(needle)
  const groups: { id: string | null; name?: string; items: { id: string | null; name: string }[] }[] = []
  if (matches(inboxLabel)) groups.push({ id: null, items: [{ id: null, name: inboxLabel }] })
  for (const group of [...snapshot.groups, { id: '', name: ungroupedLabel }]) {
    const items = snapshot.lists.filter(list => (group.id ? list.groupId === group.id : !snapshot.groups.some(item => item.id === list.groupId))
      && (matches(list.name) || matches(group.name)))
    if (items.length) groups.push({ ...group, items })
  }
  return groups
}

export function desktopListPath(snapshot: DesktopOrganizationSnapshot, id: string | null, inbox: string): string {
  const list = snapshot.lists.find(item => item.id === id)
  if (!list) return inbox
  const group = snapshot.groups.find(item => item.id === list.groupId)
  return group ? `${group.name} / ${list.name}` : list.name
}
