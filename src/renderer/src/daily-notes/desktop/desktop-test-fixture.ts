import { act, createElement as h, useState } from 'react'
import type { Root } from 'react-dom/client'
import { vi } from 'vitest'
import { DailyNotesDesktop, type DailyNotesDesktopProps, type DesktopOrganizationChange, type DesktopOrganizationSnapshot, type DesktopTask } from './index'

export const today = '2026-11-30'
const task = (id: string, text: string, options: Partial<DesktopTask> = {}): DesktopTask => ({
  id, day: today, text, line: 0, parentLine: null, quadrant: null, done: false, ...options
})
export const tasks = [
  task('review', 'Review mockup'), task('compile', 'Compile notes', { day: '2026-12-06' }), task('legacy', 'Legacy task'),
  task('later', 'Outside this week', { day: '2026-12-07' }), task('old', 'Done task', { day: '2026-11-27', done: true }),
  task('child', 'Nested note', { line: 1, parentLine: 0 })
]
export const organization: DesktopOrganizationSnapshot = {
  groups: [{ id: 'work', name: 'Work' }, { id: 'personal', name: 'Personal' }],
  lists: [{ id: 'roadmap', name: 'Roadmap', groupId: 'work' }, { id: 'reading', name: 'Reading', groupId: 'personal' }],
  tags: [{ id: 'design', name: 'Design' }, { id: 'review', name: 'Review' }, { id: 'urgent', name: 'Urgent' }],
  tasks: {
    review: { listId: 'roadmap', tagIds: ['design', 'review'] }, compile: { listId: 'reading', tagIds: ['design', 'review'] },
    later: { listId: 'reading', tagIds: ['design'] }
  }
}

export const slots: Pick<DailyNotesDesktopProps, 'renderCalendar' | 'renderTaskDetail'> = {
  renderCalendar: select => h('button', { onClick: () => select('compile') }, 'Open calendar task'),
  renderTaskDetail: item => h('div', { 'data-detail-id': item.id }, h('time', { dateTime: item.day }, item.day))
}

function changeSnapshot(snapshot: DesktopOrganizationSnapshot, change: DesktopOrganizationChange) {
  const next = structuredClone(snapshot)
  switch (change.type) {
    case 'move-task': {
      const previous = next.tasks[change.taskId] ?? { listId: null, tagIds: [] }
      if (previous.listId !== change.expectedListId) throw new Error('Unexpected list')
      next.tasks[change.taskId] = { ...previous, listId: change.listId }
      break
    }
    case 'set-task-tags': {
      const previous = next.tasks[change.taskId] ?? { listId: null, tagIds: [] }
      next.tasks[change.taskId] = { ...previous, tagIds: change.tagIds }
      break
    }
    case 'create-tag': next.tags.push({ id: 'new-tag', name: change.name }); break
    case 'rename-tag': next.tags = next.tags.map(tag => tag.id === change.id ? { ...tag, name: change.name } : tag); break
    case 'delete-tag':
      next.tags = next.tags.filter(tag => tag.id !== change.id)
      for (const value of Object.values(next.tasks)) value.tagIds = value.tagIds.filter(id => id !== change.id)
      break
    case 'delete-list':
      next.lists = next.lists.filter(list => list.id !== change.id)
      for (const value of Object.values(next.tasks)) if (value.listId === change.id) value.listId = null
      break
    case 'delete-group':
      next.groups = next.groups.filter(group => group.id !== change.id)
      for (const list of next.lists) if (list.groupId === change.id) list.groupId = null
      break
    default: throw new Error(`Unexpected fixture change ${change.type}`)
  }
  return next
}

export async function mountDesktop(root: Root, overrides: Partial<DailyNotesDesktopProps> = {}) {
  const onChange = vi.fn<DailyNotesDesktopProps['onOrganizationChange']>().mockReturnValue(true)
  const onCreate = vi.fn<NonNullable<DailyNotesDesktopProps['onCreateAndSelectTaskTag']>>().mockReturnValue(true)
  const onAdd = vi.fn<DailyNotesDesktopProps['onAddTask']>().mockReturnValue(true)
  const onToggle = vi.fn<DailyNotesDesktopProps['onToggleTask']>().mockReturnValue(true)
  const onQuadrant = vi.fn<DailyNotesDesktopProps['onChangeQuadrant']>().mockReturnValue(true)
  function Fixture({ overrides }: { overrides: Partial<DailyNotesDesktopProps> }) {
    const [snapshot, setSnapshot] = useState(organization)
    const [currentTasks, setTasks] = useState(tasks)
    return h(DailyNotesDesktop<DesktopTask>, {
      locale: 'en-US', today, organization: snapshot, tasks: currentTasks, layout: 'wide',
      onOrganizationChange: async change => {
        if (await onChange(change) === false) return false
        setSnapshot(changeSnapshot(snapshot, change))
        return true
      },
      onCreateAndSelectTaskTag: async input => {
        if (await onCreate(input) === false) return false
        const id = `new:${input.name}`
        const current = snapshot.tasks[input.taskId] ?? { listId: null, tagIds: [] }
        setSnapshot({ ...snapshot, tags: [...snapshot.tags, { id, name: input.name }],
          tasks: { ...snapshot.tasks, [input.taskId]: { ...current, tagIds: [...current.tagIds, id] } } })
        return true
      },
      onAddTask: onAdd,
      onToggleTask: async (item, done) => {
        if (await onToggle(item, done) === false) return false
        setTasks(current => current.map(value => value.id === item.id ? { ...value, done } : value))
        return true
      },
      onChangeQuadrant: async (item, quadrant) => {
        if (await onQuadrant(item, quadrant) === false) return false
        setTasks(current => current.map(value => value.id === item.id ? { ...value, quadrant } : value))
        return true
      },
      ...slots, ...overrides
    })
  }
  const rerender = (next: Partial<DailyNotesDesktopProps>) => act(async () => root.render(h(Fixture, { overrides: next })))
  await rerender(overrides)
  return { onChange, onCreate, onAdd, onToggle, onQuadrant, rerender }
}
