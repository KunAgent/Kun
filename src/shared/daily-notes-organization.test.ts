import { describe, expect, it } from 'vitest'
import { applyDailyNoteChange, parseDailyNoteTasks } from '../../kun/src/contracts/daily-notes-markdown'
import {
  DAILY_NOTES_ORGANIZATION_INBOX_ID,
  applyDailyNotesOrganizationMutation,
  dailyNoteTaskIdChange,
  dailyNotesOrganizationMutationSchema,
  dailyNotesOrganizationSnapshotSchema,
  emptyDailyNotesOrganization,
  findDailyNotesOrganizationIntegrityErrors,
  formatDailyNoteTaskIdMarker,
  readDailyNoteTaskId,
  resolveDailyNotesTaskListId,
  resolveDailyNotesTaskTagIds,
  type DailyNotesOrganizationMutation,
  type DailyNotesOrganizationSnapshot
} from './daily-notes-organization'

const taskA = 'a1111111-1111-4111-8111-111111111111'
const taskB = '22222222-2222-4222-8222-222222222222'
const groupId = 'group-0001'
const listId = 'list-00001'
const otherListId = 'list-00002'
const tagId = 'tag-000001'
const otherTagId = 'tag-000002'

function applied(
  snapshot: DailyNotesOrganizationSnapshot,
  mutation: DailyNotesOrganizationMutation
): DailyNotesOrganizationSnapshot {
  const result = applyDailyNotesOrganizationMutation(snapshot, mutation)
  if (result.status !== 'applied') throw new Error(`${result.code}: ${result.message}`)
  return result.snapshot
}

function sequence(
  snapshot: DailyNotesOrganizationSnapshot,
  mutations: DailyNotesOrganizationMutation[]
): DailyNotesOrganizationSnapshot {
  return mutations.reduce(applied, snapshot)
}

function organizedSnapshot(): DailyNotesOrganizationSnapshot {
  return sequence(emptyDailyNotesOrganization(), [
    { kind: 'create-group', id: groupId, name: '工作' },
    { kind: 'create-list', id: listId, name: '本周', groupId },
    { kind: 'create-list', id: otherListId, name: '稍后', groupId: null },
    { kind: 'create-tag', id: tagId, name: '重要' },
    { kind: 'create-tag', id: otherTagId, name: '等待' }
  ])
}

describe('Daily Notes organization contract', () => {
  it('creates groups, lists and tags while keeping the Inbox implicit', () => {
    const snapshot = organizedSnapshot()

    expect(snapshot.revision).toBe(0)
    expect(snapshot.groups).toEqual([{ id: groupId, name: '工作' }])
    expect(snapshot.lists.map((list) => list.id)).toEqual([listId, otherListId])
    expect(snapshot.lists.some((list) => list.id === DAILY_NOTES_ORGANIZATION_INBOX_ID)).toBe(false)
    expect(snapshot.tags.map((tag) => tag.name)).toEqual(['重要', '等待'])
    expect(dailyNotesOrganizationSnapshotSchema.safeParse(snapshot).success).toBe(true)
    expect(findDailyNotesOrganizationIntegrityErrors(snapshot)).toEqual([])
  })

  it('renames a group without touching its lists', () => {
    const snapshot = applied(organizedSnapshot(), { kind: 'rename-group', groupId, name: 'Renamed' })
    expect(snapshot.groups).toEqual([{ id: groupId, name: 'Renamed' }])
    expect(snapshot.lists.find((list) => list.id === listId)?.groupId).toBe(groupId)
    expect(snapshot.lists.find((list) => list.id === otherListId)?.groupId).toBeNull()
  })

  it('assigns tasks by stable task id and defaults every unseen task to the Inbox', () => {
    const snapshot = applied(organizedSnapshot(), {
      kind: 'set-task-organization',
      taskId: taskA,
      listId,
      tagIds: [tagId]
    })

    expect(resolveDailyNotesTaskListId(snapshot, taskA)).toBe(listId)
    expect(resolveDailyNotesTaskTagIds(snapshot, taskA)).toEqual([tagId])
    expect(resolveDailyNotesTaskListId(snapshot, taskB)).toBe(DAILY_NOTES_ORGANIZATION_INBOX_ID)
    expect(resolveDailyNotesTaskTagIds(snapshot, taskB)).toEqual([])
    expect(snapshot.tasks[taskB]).toBeUndefined()
  })

  it('updates only the list or only the tags when the other field is omitted', () => {
    let snapshot = applied(organizedSnapshot(), {
      kind: 'set-task-organization',
      taskId: taskA,
      listId,
      tagIds: [tagId]
    })
    snapshot = applied(snapshot, { kind: 'set-task-organization', taskId: taskA, tagIds: [otherTagId] })
    expect(snapshot.tasks[taskA]).toEqual({ listId, tagIds: [otherTagId] })

    snapshot = applied(snapshot, { kind: 'set-task-organization', taskId: taskA, listId: otherListId })
    expect(snapshot.tasks[taskA]).toEqual({ listId: otherListId, tagIds: [otherTagId] })

    snapshot = applied(snapshot, {
      kind: 'set-task-organization',
      taskId: taskA,
      listId: DAILY_NOTES_ORGANIZATION_INBOX_ID
    })
    expect(snapshot.tasks[taskA]).toEqual({ listId: null, tagIds: [otherTagId] })
    expect(resolveDailyNotesTaskListId(snapshot, taskA)).toBe(DAILY_NOTES_ORGANIZATION_INBOX_ID)
  })

  it('rejects task keys that are line numbers, dates or text instead of stable ids', () => {
    const snapshot = organizedSnapshot()
    const forLineNumber = applyDailyNotesOrganizationMutation(snapshot, {
      kind: 'set-task-organization',
      taskId: '2026-12-01:3',
      listId
    })
    const forText = applyDailyNotesOrganizationMutation(snapshot, {
      kind: 'set-task-organization',
      taskId: '买牛奶',
      listId
    })

    expect(forLineNumber).toMatchObject({ status: 'rejected', code: 'invalid-task-id' })
    expect(forText).toMatchObject({ status: 'rejected', code: 'invalid-task-id' })
    expect(
      dailyNotesOrganizationSnapshotSchema.safeParse({
        ...snapshot,
        tasks: { '2026-12-01:3': { listId: null, tagIds: [] } }
      }).success
    ).toBe(false)
  })

  it('moves lists between groups and dissolves a deleted group without deleting its lists', () => {
    const withAssignment = applied(organizedSnapshot(), {
      kind: 'set-task-organization',
      taskId: taskA,
      listId,
      tagIds: [tagId]
    })
    const moved = applied(withAssignment, { kind: 'move-list', listId, groupId: null })
    expect(moved.lists.find((list) => list.id === listId)?.groupId).toBeNull()

    const dissolved = applied(moved, { kind: 'delete-group', groupId })
    expect(dissolved.groups).toEqual([])
    expect(dissolved.lists.find((list) => list.id === listId)).toMatchObject({ name: '本周', groupId: null })
    expect(dissolved.tasks[taskA]).toEqual({ listId, tagIds: [tagId] })
  })

  it('deleting a list returns its tasks to the Inbox and keeps their tags', () => {
    const snapshot = sequence(organizedSnapshot(), [
      { kind: 'set-task-organization', taskId: taskA, listId, tagIds: [tagId] },
      { kind: 'set-task-organization', taskId: taskB, listId, tagIds: [] },
      { kind: 'delete-list', listId }
    ])

    expect(snapshot.lists.some((list) => list.id === listId)).toBe(false)
    expect(resolveDailyNotesTaskListId(snapshot, taskA)).toBe(DAILY_NOTES_ORGANIZATION_INBOX_ID)
    expect(resolveDailyNotesTaskTagIds(snapshot, taskA)).toEqual([tagId])
    // A task with no remaining organization is not materialized; it is Inbox by default.
    expect(snapshot.tasks[taskB]).toBeUndefined()
  })

  it('deleting a tag only removes that association', () => {
    const snapshot = sequence(organizedSnapshot(), [
      { kind: 'set-task-organization', taskId: taskA, listId, tagIds: [tagId, otherTagId] },
      { kind: 'set-task-organization', taskId: taskB, listId: null, tagIds: [tagId] },
      { kind: 'delete-tag', tagId }
    ])

    expect(snapshot.tags.map((tag) => tag.id)).toEqual([otherTagId])
    expect(snapshot.tasks[taskA]).toEqual({ listId, tagIds: [otherTagId] })
    expect(snapshot.tasks[taskB]).toBeUndefined()
  })

  it('renaming a list or tag leaves assignments untouched because they reference ids', () => {
    const snapshot = sequence(organizedSnapshot(), [
      { kind: 'set-task-organization', taskId: taskA, listId, tagIds: [tagId] },
      { kind: 'rename-list', listId, name: '下周' },
      { kind: 'rename-tag', tagId, name: '紧急' }
    ])

    expect(snapshot.lists.find((list) => list.id === listId)?.name).toBe('下周')
    expect(snapshot.tags.find((tag) => tag.id === tagId)?.name).toBe('紧急')
    expect(snapshot.tasks[taskA]).toEqual({ listId, tagIds: [tagId] })
  })

  it('rejects the implicit Inbox and unknown references without changing the snapshot', () => {
    const snapshot = organizedSnapshot()
    const cases: Array<[DailyNotesOrganizationMutation, string]> = [
      [{ kind: 'rename-list', listId: DAILY_NOTES_ORGANIZATION_INBOX_ID, name: '收件箱' }, 'reserved-list'],
      [{ kind: 'move-list', listId: DAILY_NOTES_ORGANIZATION_INBOX_ID, groupId: null }, 'reserved-list'],
      [{ kind: 'delete-list', listId: DAILY_NOTES_ORGANIZATION_INBOX_ID }, 'reserved-list'],
      [{ kind: 'rename-list', listId: 'list-99999', name: '未知' }, 'unknown-list'],
      [{ kind: 'delete-group', groupId: 'group-9999' }, 'unknown-group'],
      [{ kind: 'create-list', id: 'list-00003', name: '未知组', groupId: 'group-9999' }, 'unknown-group'],
      [{ kind: 'set-task-organization', taskId: taskA, listId: 'list-99999' }, 'unknown-list'],
      [{ kind: 'set-task-organization', taskId: taskA, listId, tagIds: ['tag-000099'] }, 'unknown-tag'],
      [{ kind: 'create-list', id: listId, name: '重复', groupId: null }, 'duplicate-id']
    ]

    for (const [mutation, code] of cases) {
      expect(applyDailyNotesOrganizationMutation(snapshot, mutation)).toMatchObject({ status: 'rejected', code })
    }
  })

  it('validates untrusted mutations and deduplicates repeated tags', () => {
    expect(
      dailyNotesOrganizationMutationSchema.safeParse({
        kind: 'create-list',
        id: 'list-00003',
        name: '   ',
        groupId: null
      }).success
    ).toBe(false)
    expect(
      dailyNotesOrganizationMutationSchema.safeParse({ kind: 'delete-list', listId: 'short' }).success
    ).toBe(false)

    const snapshot = applied(organizedSnapshot(), {
      kind: 'set-task-organization',
      taskId: taskA,
      listId,
      tagIds: [tagId, tagId]
    })
    expect(snapshot.tasks[taskA].tagIds).toEqual([tagId])
  })

  it('reports broken references so a corrupt sidecar is never trusted', () => {
    const broken: DailyNotesOrganizationSnapshot = {
      version: 1,
      revision: 3,
      groups: [
        { id: groupId, name: '工作' },
        { id: groupId, name: '重复' }
      ],
      lists: [{ id: listId, name: '本周', groupId: 'group-9999' }],
      tags: [],
      tasks: { [taskA]: { listId: otherListId, tagIds: [tagId, tagId] } }
    }

    expect(findDailyNotesOrganizationIntegrityErrors(broken)).toEqual(
      expect.arrayContaining([
        expect.stringContaining('Duplicate group id'),
        expect.stringContaining('missing group'),
        expect.stringContaining('missing list'),
        expect.stringContaining('repeats a tag'),
        expect.stringContaining('missing tag')
      ])
    )
  })
})

describe('Daily Note stable task identity', () => {
  const childTaskId = taskB
  const plainNote = [
    '- [ ] 父任务',
    '  - [ ] 子任务 [Kun](kun://thread/thread-1) !2',
    '    子任务备注',
    '- [x] 已完成 !1',
    ''
  ].join('\n')

  it('reads and writes the marker already used by the notebook layer', () => {
    const marker = formatDailyNoteTaskIdMarker(taskA)
    expect(marker).toBe(`<!--kun:todo=${taskA}-->`)
    expect(readDailyNoteTaskId(`- [ ] ${marker} 任务`)).toBe(taskA)
    expect(readDailyNoteTaskId(`* [x] ${marker} 任务\r`)).toBe(taskA)
    expect(readDailyNoteTaskId(`- [ ] 任务 ${marker}`)).toBeNull()
    expect(readDailyNoteTaskId(`普通文本 ${marker}`)).toBeNull()
    expect(readDailyNoteTaskId(`- [ ] <!--kun:todo=${taskA.toUpperCase()}--> 任务`)).toBeNull()
    expect(readDailyNoteTaskId(`- [ ]\t${marker} 任务`)).toBeNull()
    expect(() => formatDailyNoteTaskIdMarker('not-a-task-id')).toThrow('Invalid Daily Note task id')
  })

  it('does not match a marker across lines or use another task’s body offset', () => {
    const otherMarker = formatDailyNoteTaskIdMarker(taskB)
    const markdown = ['- [ ] First', `  ${otherMarker}`, `- [x] ${otherMarker} Next`].join('\r\n')
    const [first, next] = parseDailyNoteTasks(markdown)

    expect(readDailyNoteTaskId(`- [ ]\n- [x] ${otherMarker} Next`)).toBeNull()
    expect(readDailyNoteTaskId(`-\n [x] ${otherMarker} Next`)).toBeNull()
    expect(readDailyNoteTaskId(markdown)).toBeNull()
    expect(() => dailyNoteTaskIdChange(markdown, { ...first, end: next.end }, taskA)).toThrow('Invalid task line range')
    expect(() => dailyNoteTaskIdChange(markdown, { ...first, bodyFrom: next.bodyFrom }, taskA)).toThrow(
      'Task body offset is outside its line'
    )
    expect(dailyNoteTaskIdChange(markdown, next, taskA)).toBeNull()

    const change = dailyNoteTaskIdChange(markdown, first, taskA)
    expect(change).not.toBeNull()
    const after = applyDailyNoteChange(markdown, change!)
    expect(after.split('\r\n')).toEqual([
      `- [ ] ${formatDailyNoteTaskIdMarker(taskA)} First`,
      `  ${otherMarker}`,
      `- [x] ${otherMarker} Next`
    ])
  })

  it('adopts an id once without changing text, links, quadrants, notes or kinship', () => {
    const before = parseDailyNoteTasks(plainNote)
    const child = before.find((task) => task.text.startsWith('子任务'))!
    const change = dailyNoteTaskIdChange(plainNote, child, childTaskId)
    expect(change).not.toBeNull()

    const after = applyDailyNoteChange(plainNote, change!)
    const parsed = parseDailyNoteTasks(after)
    const childAfter = parsed.find((task) => task.line === child.line)!
    const childLine = after.split('\n')[child.line]

    expect(readDailyNoteTaskId(childLine)).toBe(childTaskId)
    expect(parsed).toHaveLength(before.length)
    expect(childAfter).toMatchObject({
      line: child.line,
      indent: child.indent,
      parentLine: child.parentLine,
      done: child.done,
      quadrant: child.quadrant,
      link: child.link,
      notes: child.notes
    })
    expect(childAfter.parentLine).toBe(before.find((task) => task.text === '父任务')!.line)
    // The older parser leaves the identity in the title; the marker-aware parser strips it.
    expect(childAfter.text.replace(/^<!--kun:todo=[0-9a-f-]{36}--> /, '')).toBe(child.text)
    expect(after.slice(0, child.bodyFrom)).toBe(plainNote.slice(0, child.bodyFrom))
    expect(after.slice(child.bodyFrom + change!.insert.length)).toBe(plainNote.slice(child.bodyFrom))

    const second = dailyNoteTaskIdChange(after, childAfter, childTaskId)
    expect(second).toBeNull()
    expect(() => dailyNoteTaskIdChange(plainNote, { ...child, bodyFrom: child.end + 5 }, taskA)).toThrow(
      'Task body offset is outside its line'
    )
  })
})
