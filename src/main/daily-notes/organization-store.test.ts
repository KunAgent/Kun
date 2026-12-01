import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parseDailyNoteTasks } from '../../../kun/src/contracts/daily-notes-markdown'
import {
  DAILY_NOTES_ORGANIZATION_INBOX_ID,
  resolveDailyNotesTaskListId,
  resolveDailyNotesTaskTagIds,
  type DailyNotesOrganizationMutation,
  type DailyNotesOrganizationSnapshot
} from '../../shared/daily-notes-organization'
import {
  DAILY_NOTES_ORGANIZATION_FILE,
  DailyNotesOrganizationStore,
  DailyNotesOrganizationStoreError
} from './organization-store'

const taskA = '11111111-1111-4111-8111-111111111111'
const taskB = '22222222-2222-4222-8222-222222222222'
const groupId = 'group-0001'
const listId = 'list-00001'
const otherListId = 'list-00002'
const tagId = 'tag-000001'
const otherTagId = 'tag-000002'

let directory: string
let store: DailyNotesOrganizationStore

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'kun-daily-organization-'))
  store = new DailyNotesOrganizationStore(directory)
})

afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

async function save(
  target: DailyNotesOrganizationStore,
  expectedRevision: number,
  mutation: DailyNotesOrganizationMutation
): Promise<DailyNotesOrganizationSnapshot> {
  const result = await target.mutate(expectedRevision, mutation)
  if (result.status === 'conflict') throw new Error(`Unexpected conflict at revision ${result.snapshot.revision}`)
  if (result.status === 'rejected') throw new Error(`${result.code}: ${result.message}`)
  return result.snapshot
}

function createList(id: string, name: string, group: string | null = null): DailyNotesOrganizationMutation {
  return { kind: 'create-list', id, name, groupId: group }
}

describe('Daily Notes organization sidecar', () => {
  it('persists across reopen and leaves unseen legacy tasks in the Inbox', async () => {
    const empty = await store.read()
    expect(empty).toMatchObject({ version: 1, revision: 0, groups: [], lists: [], tags: [], tasks: {} })
    await expect(readFile(store.path, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })

    const withList = await save(store, 0, createList(listId, 'This week'))
    const withTag = await save(store, withList.revision, { kind: 'create-tag', id: tagId, name: 'Urgent' })
    const assigned = await save(store, withTag.revision, {
      kind: 'set-task-organization',
      taskId: taskA,
      listId,
      tagIds: [tagId]
    })
    expect(assigned.revision).toBe(3)
    expect(resolveDailyNotesTaskListId(assigned, taskA)).toBe(listId)
    expect(resolveDailyNotesTaskTagIds(assigned, taskA)).toEqual([tagId])
    expect(assigned.tasks[taskB]).toBeUndefined()
    expect(resolveDailyNotesTaskListId(assigned, taskB)).toBe(DAILY_NOTES_ORGANIZATION_INBOX_ID)

    const reopened = new DailyNotesOrganizationStore(directory)
    expect(await reopened.read()).toEqual(assigned)
    const stored = JSON.parse(await readFile(join(directory, DAILY_NOTES_ORGANIZATION_FILE), 'utf8'))
    expect(stored).toMatchObject({ version: 1, revision: 3 })
  })

  it('serializes concurrent writers and refuses a stale revision without writing', async () => {
    const results = await Promise.all([
      store.mutate(0, createList(listId, 'First')),
      store.mutate(0, createList(otherListId, 'Second'))
    ])
    expect(results.map((result) => result.status).sort()).toEqual(['conflict', 'saved'])

    const persisted = await store.read()
    expect(persisted.revision).toBe(1)
    expect(persisted.lists).toHaveLength(1)

    const beforeStaleWrite = await readFile(store.path, 'utf8')
    const stale = await store.mutate(0, { kind: 'create-tag', id: tagId, name: 'Stale' })
    expect(stale).toMatchObject({ status: 'conflict', snapshot: { revision: 1 } })
    expect(await readFile(store.path, 'utf8')).toBe(beforeStaleWrite)

    await expect(store.mutate(-1, createList(otherListId, 'Invalid'))).rejects.toThrow(
      'Invalid organization revision'
    )
  })

  it('isolates organization by notebook directory even for the same task id', async () => {
    const otherDirectory = await mkdtemp(join(tmpdir(), 'kun-daily-organization-other-'))
    try {
      const other = new DailyNotesOrganizationStore(otherDirectory)
      const first = await save(store, 0, createList(listId, 'Notebook A'))
      await save(other, 0, createList(otherListId, 'Notebook B'))
      await save(store, first.revision, {
        kind: 'set-task-organization',
        taskId: taskA,
        listId
      })
      await save(other, 1, { kind: 'set-task-organization', taskId: taskA, listId: otherListId })

      expect((await store.read()).lists.map((list) => list.name)).toEqual(['Notebook A'])
      expect((await other.read()).lists.map((list) => list.name)).toEqual(['Notebook B'])
      expect(resolveDailyNotesTaskListId(await store.read(), taskA)).toBe(listId)
      expect(resolveDailyNotesTaskListId(await other.read(), taskA)).toBe(otherListId)
    } finally {
      await rm(otherDirectory, { recursive: true, force: true })
    }
  })

  it('dissolving a group keeps its lists and task assignments', async () => {
    let snapshot = await save(store, 0, { kind: 'create-group', id: groupId, name: 'Work' })
    snapshot = await save(store, snapshot.revision, createList(listId, 'This week', groupId))
    snapshot = await save(store, snapshot.revision, { kind: 'create-tag', id: tagId, name: 'Urgent' })
    snapshot = await save(store, snapshot.revision, {
      kind: 'set-task-organization',
      taskId: taskA,
      listId,
      tagIds: [tagId]
    })
    snapshot = await save(store, snapshot.revision, { kind: 'delete-group', groupId })

    expect(snapshot.groups).toEqual([])
    expect(snapshot.lists).toEqual([{ id: listId, name: 'This week', groupId: null }])
    expect(snapshot.tasks[taskA]).toEqual({ listId, tagIds: [tagId] })
  })

  it('deleting a list sends its tasks back to the Inbox and keeps their tags', async () => {
    let snapshot = await save(store, 0, createList(listId, 'This week'))
    snapshot = await save(store, snapshot.revision, { kind: 'create-tag', id: tagId, name: 'Urgent' })
    snapshot = await save(store, snapshot.revision, {
      kind: 'set-task-organization',
      taskId: taskA,
      listId,
      tagIds: [tagId]
    })
    snapshot = await save(store, snapshot.revision, {
      kind: 'set-task-organization',
      taskId: taskB,
      listId
    })
    snapshot = await save(store, snapshot.revision, { kind: 'delete-list', listId })

    expect(snapshot.lists).toEqual([])
    expect(resolveDailyNotesTaskListId(snapshot, taskA)).toBe(DAILY_NOTES_ORGANIZATION_INBOX_ID)
    expect(resolveDailyNotesTaskTagIds(snapshot, taskA)).toEqual([tagId])
    expect(snapshot.tasks[taskB]).toBeUndefined()
  })

  it('deleting a tag only removes that association', async () => {
    let snapshot = await save(store, 0, createList(listId, 'This week'))
    snapshot = await save(store, snapshot.revision, { kind: 'create-tag', id: tagId, name: 'Urgent' })
    snapshot = await save(store, snapshot.revision, { kind: 'create-tag', id: otherTagId, name: 'Waiting' })
    snapshot = await save(store, snapshot.revision, {
      kind: 'set-task-organization',
      taskId: taskA,
      listId,
      tagIds: [tagId, otherTagId]
    })
    snapshot = await save(store, snapshot.revision, {
      kind: 'set-task-organization',
      taskId: taskB,
      listId: null,
      tagIds: [tagId]
    })
    snapshot = await save(store, snapshot.revision, { kind: 'delete-tag', tagId })

    expect(snapshot.tags).toEqual([{ id: otherTagId, name: 'Waiting' }])
    expect(snapshot.lists).toEqual([{ id: listId, name: 'This week', groupId: null }])
    expect(snapshot.tasks[taskA]).toEqual({ listId, tagIds: [otherTagId] })
    expect(snapshot.tasks[taskB]).toBeUndefined()
  })

  it('never rewrites a note or changes task text, completion, quadrant, notes or kinship', async () => {
    const day = '2026-12-01'
    const notePath = join(directory, `${day}.md`)
    const markdown = [
      '- [ ] Parent task',
      '  - [ ] Child task [Kun](kun://thread/thread-1) !2',
      '    child note',
      '- [x] Finished task !1',
      ''
    ].join('\n')
    await writeFile(notePath, markdown, 'utf8')
    const before = parseDailyNoteTasks(markdown)

    let snapshot = await store.read()
    const run = async (mutation: DailyNotesOrganizationMutation) => {
      snapshot = await save(store, snapshot.revision, mutation)
    }
    await run({ kind: 'create-group', id: groupId, name: 'Work' })
    await run(createList(listId, 'This week', groupId))
    await run(createList(otherListId, 'Later'))
    await run({ kind: 'create-tag', id: tagId, name: 'Urgent' })
    await run({ kind: 'set-task-organization', taskId: taskA, listId, tagIds: [tagId] })
    await run({ kind: 'set-task-organization', taskId: taskB, listId: otherListId })
    await run({ kind: 'rename-list', listId, name: 'Next week' })
    await run({ kind: 'rename-tag', tagId, name: 'Now' })
    await run({ kind: 'move-list', listId, groupId: null })
    await run({ kind: 'delete-group', groupId })
    await run({ kind: 'delete-tag', tagId })
    await run({ kind: 'delete-list', listId: otherListId })

    const afterMarkdown = await readFile(notePath, 'utf8')
    const after = parseDailyNoteTasks(afterMarkdown)
    expect(afterMarkdown).toBe(markdown)
    expect(after.map((task) => ({
      line: task.line,
      parentLine: task.parentLine,
      done: task.done,
      text: task.text,
      quadrant: task.quadrant,
      link: task.link,
      notes: task.notes
    }))).toEqual(before.map((task) => ({
      line: task.line,
      parentLine: task.parentLine,
      done: task.done,
      text: task.text,
      quadrant: task.quadrant,
      link: task.link,
      notes: task.notes
    })))
    expect(after[1].parentLine).toBe(after[0].line)

    const sidecar = await readFile(join(directory, DAILY_NOTES_ORGANIZATION_FILE), 'utf8')
    expect(JSON.parse(sidecar)).toMatchObject({ version: 1, revision: snapshot.revision })
    await expect(readFile(join(directory, '.daily-notes-organization.lock'), 'utf8')).rejects.toMatchObject({
      code: 'ENOENT'
    })
    expect((await readdir(directory)).sort()).toEqual([DAILY_NOTES_ORGANIZATION_FILE, `${day}.md`].sort())
  })

  it('rejects stale, reserved, unknown and non-id input without writing', async () => {
    const saved = await save(store, 0, createList(listId, 'This week'))
    const before = await readFile(store.path, 'utf8')

    expect(await store.mutate(0, { kind: 'delete-list', listId })).toMatchObject({ status: 'conflict' })
    expect(await store.mutate(saved.revision, { kind: 'delete-list', listId: 'inbox' })).toMatchObject({
      status: 'rejected',
      code: 'reserved-list'
    })
    expect(
      await store.mutate(saved.revision, {
        kind: 'set-task-organization',
        taskId: '2026-12-01:3',
        listId: null
      })
    ).toMatchObject({ status: 'rejected', code: 'invalid-mutation' })
    expect(
      await store.mutate(saved.revision, { kind: 'rename-list', listId: 'list-99999', name: 'Missing' })
    ).toMatchObject({ status: 'rejected', code: 'unknown-list' })
    expect(await readFile(store.path, 'utf8')).toBe(before)
  })

  it('rejects changes at the storage cap without writing or exposing input', async () => {
    const atCapacity = JSON.stringify({
      ...(await store.read()),
      groups: Array.from({ length: 200 }, (_, index) => ({ id: `group-${index.toString().padStart(4, '0')}`, name: 'Full' }))
    })
    await writeFile(store.path, atCapacity, 'utf8')

    expect(await store.mutate(0, { kind: 'create-group', id: groupId + 'new', name: '/private/input' })).toEqual({
      status: 'rejected',
      code: 'invalid-mutation',
      message: 'The organization change exceeds the storage limits'
    })
    expect(await readFile(store.path, 'utf8')).toBe(atCapacity)
  })

  it('does not expose raw validation or filesystem errors', async () => {
    const malformed = { ...createList(listId, 'This week'), '/private/input': true }
    expect(await store.mutate(0, malformed)).toEqual({
      status: 'rejected',
      code: 'invalid-mutation',
      message: 'The organization change is invalid'
    })
    await mkdir(store.path)
    await expect(store.read()).rejects.toMatchObject({ message: 'Unable to read Daily Notes organization' })
    await expect(store.mutate(0, createList(listId, 'This week'))).rejects.toMatchObject({
      message: 'Unable to save Daily Notes organization'
    })
  })

  it('reports a malformed sidecar without overwriting it', async () => {
    const path = join(directory, DAILY_NOTES_ORGANIZATION_FILE)
    await writeFile(path, '{malformed', 'utf8')
    await expect(store.read()).rejects.toBeInstanceOf(DailyNotesOrganizationStoreError)
    await expect(store.read()).rejects.toMatchObject({
      code: 'corrupt-store',
      message: 'The Daily Notes organization sidecar is malformed. Restore or remove it before saving; it was not overwritten.'
    })
    await expect(store.mutate(0, createList(listId, 'This week'))).rejects.toMatchObject({
      code: 'corrupt-store'
    })
    expect(await readFile(path, 'utf8')).toBe('{malformed')
  })

  it('reports broken references without overwriting the sidecar', async () => {
    const path = join(directory, DAILY_NOTES_ORGANIZATION_FILE)
    const broken = {
      version: 1,
      revision: 4,
      groups: [],
      lists: [],
      tags: [],
      tasks: { [taskA]: { listId, tagIds: [tagId] } }
    }
    await writeFile(path, JSON.stringify(broken), 'utf8')
    await expect(store.read()).rejects.toMatchObject({ code: 'corrupt-store' })
    expect(await readFile(path, 'utf8')).toBe(JSON.stringify(broken))
  })
})
