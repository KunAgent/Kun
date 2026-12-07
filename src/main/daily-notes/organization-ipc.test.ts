import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DailyNoteFiles } from '../../../kun/src/adapters/file/daily-note-files'
import { parseDailyNoteTasks, type DailyNoteTask } from '../../../kun/src/contracts/daily-notes-markdown'
import { readDailyNoteTaskId } from '../../shared/daily-notes-organization'
import {
  DAILY_NOTES_CHANNELS as channels,
  type DailyNoteSnapshot
} from '../../shared/daily-notes'
import {
  registerDailyNotesOrganizationIpc,
  type DailyNotesIpcRegistrar,
  type DailyNotesOrganizationNotes,
  type DailyNotesOrganizationSaveResult,
  type DailyNotesOrganizationSurface
} from './organization-ipc'
import { DAILY_NOTES_ORGANIZATION_FILE, DailyNotesOrganizationStoreError } from './organization-store'

const SCOPE = 'guest:0:local'
const NEXT_SCOPE = 'guest:1:local'
const DAY = '2026-11-30'
const LIST_ID = 'list-00001'
const TAG_ID = 'tag-000001'
const TASK_ID = '11111111-1111-4111-8111-111111111111'
const TRUSTED = { surface: 'note' }
const FOREIGN = { surface: 'extension' }

type Handler = (event: unknown, ...args: unknown[]) => unknown

class FakeNotes implements DailyNotesOrganizationNotes {
  markdown: string
  revision: string
  readonly saves: { day: string; markdown: string; expected: string }[] = []
  /** Runs inside the awaited read, before the handler resumes. */
  afterRead?: () => void
  /** Runs inside the awaited save, before the handler resumes. */
  afterSave?: () => void
  /** Simulates the real notebook writer returning canonical text. */
  normalize?: (markdown: string) => string
  /** Forces the next save to report a conflict. */
  conflict = false

  constructor(markdown = '') {
    this.markdown = markdown
    this.revision = 'rev-0'
  }

  async read(): Promise<DailyNoteSnapshot> {
    const snapshot = { markdown: this.markdown, revision: this.revision }
    this.afterRead?.()
    return snapshot
  }

  async save(day: string, markdown: string, expectedRevision: string): Promise<DailyNotesOrganizationSaveResult> {
    this.saves.push({ day, markdown, expected: expectedRevision })
    const conflict = this.conflict || expectedRevision !== this.revision
    if (conflict) {
      this.afterSave?.()
      return { status: 'conflict', current: { markdown: this.markdown, revision: this.revision } }
    }
    this.markdown = this.normalize ? this.normalize(markdown) : markdown
    this.revision = 'rev-' + this.saves.length
    this.afterSave?.()
    return { status: 'saved', revision: this.revision, markdown: this.markdown }
  }
}

function createHarness(
  directory: string,
  markdown = '',
  /** Replaces the pseudo lock; the removal-boundary tests pass the real one. */
  runExclusive?: <T>(run: () => Promise<T>) => Promise<T>
) {
  const handlers = new Map<string, Handler>()
  const notes = new FakeNotes(markdown)
  const notified: string[] = []
  const state = {
    scope: SCOPE,
    directory,
    /** Runs inside the notebook lock, before the write. */
    duringLock: undefined as (() => void) | undefined,
    /** Runs right after the write settles, before the handler resumes. */
    afterWrite: undefined as (() => void) | undefined,
    locks: 0
  }
  const surface: DailyNotesOrganizationSurface = {
    requireSurface(event) {
      if (event !== TRUSTED) throw new Error('Untrusted daily notes window')
    },
    verifyScope(scope) {
      if (scope !== state.scope) throw new Error('ACCOUNT_CHANGED')
    },
    notebook: () => ({
      directory: state.directory,
      notes,
      runExclusive: <T>(run: () => Promise<T>): Promise<T> => {
        if (runExclusive) return runExclusive(run)
        state.locks += 1
        state.duringLock?.()
        return run().finally(() => state.afterWrite?.())
      }
    }),
    notifyChanged: (scope) => notified.push(scope)
  }
  const registrar: DailyNotesIpcRegistrar = {
    handle: (channel, listener) => handlers.set(channel, listener)
  }
  registerDailyNotesOrganizationIpc(registrar, { surface, createTaskId: () => TASK_ID })
  const invoke = (channel: string, arg?: unknown, event: unknown = TRUSTED): Promise<any> => {
    const handler = handlers.get(channel)
    if (!handler) throw new Error(`No handler for ${channel}`)
    return handler(event, arg) as Promise<any>
  }
  return { invoke, notes, notified, state }
}

const createList = (id = LIST_ID, name = 'Week') => ({
  kind: 'create-list' as const,
  id,
  name,
  groupId: null
})

let directory: string

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'kun-daily-org-ipc-'))
})

afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

describe('Daily Notes organization IPC trust and identity', () => {
  it('rejects frames that are not the note window or the workbench main frame', async () => {
    const { invoke } = createHarness(directory)
    await expect(invoke(channels.organizationRead, { scope: SCOPE }, FOREIGN)).rejects.toThrow(
      'Untrusted daily notes window'
    )
    await expect(
      invoke(channels.organizationMutate, { scope: SCOPE, expectedRevision: 0, mutation: createList() }, FOREIGN)
    ).rejects.toThrow('Untrusted daily notes window')
    await expect(
      invoke(
        channels.organizationAdoptTask,
        { scope: SCOPE, day: DAY, expectedRevision: 'rev-0', task: { line: 0, text: 'task' } },
        FOREIGN
      )
    ).rejects.toThrow('Untrusted daily notes window')
    await expect(
      readFile(join(directory, DAILY_NOTES_ORGANIZATION_FILE), 'utf8')
    ).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('refuses a stale notebook scope before resolving any directory', async () => {
    const { invoke, state } = createHarness(directory)
    state.directory = join(directory, 'active-account')
    await expect(invoke(channels.organizationRead, { scope: NEXT_SCOPE })).rejects.toThrow(
      'ACCOUNT_CHANGED'
    )
    await expect(
      invoke(channels.organizationMutate, { scope: NEXT_SCOPE, expectedRevision: 0, mutation: createList() })
    ).rejects.toThrow('ACCOUNT_CHANGED')
    await expect(
      readFile(join(directory, 'active-account', DAILY_NOTES_ORGANIZATION_FILE), 'utf8')
    ).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('rejects a client-supplied directory and ids that are not stable ids', async () => {
    const { invoke } = createHarness(directory)
    await expect(
      invoke(channels.organizationRead, { scope: SCOPE, directory: '/tmp/elsewhere' })
    ).rejects.toThrow('Invalid organization request')
    await expect(
      invoke(channels.organizationMutate, {
        scope: SCOPE,
        expectedRevision: 0,
        mutation: { kind: 'create-list', id: '1', name: 'Week', groupId: null }
      })
    ).rejects.toThrow('Invalid organization request')
    await expect(
      invoke(channels.organizationAdoptTask, {
        scope: SCOPE,
        day: '30/11/2026',
        expectedRevision: 'rev-0',
        task: { line: 0, text: 'x' }
      })
    ).rejects.toThrow('Invalid organization request')
  })
})

describe('Daily Notes organization IPC revisions', () => {
  it('commits with the expected revision and announces the change once', async () => {
    const { invoke, notified, state } = createHarness(directory)
    const empty = await invoke(channels.organizationRead, { scope: SCOPE })
    expect(empty).toMatchObject({ status: 'ok', scope: SCOPE, snapshot: { revision: 0, lists: [] } })

    const saved = await invoke(channels.organizationMutate, {
      scope: SCOPE,
      expectedRevision: 0,
      mutation: createList(LIST_ID, '本周')
    })
    expect(saved).toMatchObject({ status: 'saved', scope: SCOPE, changed: true })
    expect(saved.snapshot).toMatchObject({
      revision: 1,
      lists: [{ id: LIST_ID, name: '本周', groupId: null }]
    })
    expect(notified).toEqual([SCOPE])
    expect(state.locks).toBe(1)

    const reread = await invoke(channels.organizationRead, { scope: SCOPE })
    expect(reread.snapshot.revision).toBe(1)
  })

  it('reports a stale revision as a conflict without overwriting or announcing', async () => {
    const { invoke, notified } = createHarness(directory)
    await invoke(channels.organizationMutate, {
      scope: SCOPE,
      expectedRevision: 0,
      mutation: { kind: 'create-tag', id: TAG_ID, name: 'focus' }
    })
    notified.length = 0

    const stale = await invoke(channels.organizationMutate, {
      scope: SCOPE,
      expectedRevision: 0,
      mutation: createList()
    })
    expect(stale).toMatchObject({ status: 'conflict', scope: SCOPE, snapshot: { revision: 1 } })
    expect(stale.snapshot.lists).toEqual([])
    expect(notified).toEqual([])
  })

  it('refuses a queued write when the notebook changed before it entered the lock', async () => {
    const removed = join(directory, 'removed-notebook')
    const { invoke, state, notified } = createHarness(removed)
    state.duringLock = () => {
      // The account layer invalidates the notebook, then removes its directory.
      state.scope = NEXT_SCOPE
    }

    const result = await invoke(channels.organizationMutate, {
      scope: SCOPE,
      expectedRevision: 0,
      mutation: createList()
    })
    expect(result).toEqual({ status: 'stale-identity' })
    expect(notified).toEqual([])
    // A queued sidecar write must never recreate a directory that was removed.
    await expect(readdir(removed)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('keeps the write of the captured notebook but publishes nothing when the switch lands later', async () => {
    const oldDirectory = join(directory, 'old-notebook')
    await mkdir(oldDirectory, { recursive: true })
    const { invoke, state, notified } = createHarness(oldDirectory)
    state.afterWrite = () => {
      // The commit already happened; the account switches right afterwards.
      state.scope = NEXT_SCOPE
    }
    const result = await invoke(channels.organizationMutate, {
      scope: SCOPE,
      expectedRevision: 0,
      mutation: createList()
    })
    expect(result).toEqual({ status: 'stale-identity' })
    expect(notified).toEqual([])
    const stored = JSON.parse(await readFile(join(oldDirectory, DAILY_NOTES_ORGANIZATION_FILE), 'utf8'))
    expect(stored.lists).toHaveLength(1)
  })
})

describe('Daily Notes classification only touches the sidecar', () => {
  it('deleting a list clears the association and leaves Markdown alone', async () => {
    const { invoke, notes } = createHarness(directory)
    await invoke(channels.organizationMutate, { scope: SCOPE, expectedRevision: 0, mutation: createList() })
    await invoke(channels.organizationMutate, {
      scope: SCOPE,
      expectedRevision: 1,
      mutation: { kind: 'set-task-organization', taskId: TASK_ID, listId: LIST_ID }
    })
    const deleted = await invoke(channels.organizationMutate, {
      scope: SCOPE,
      expectedRevision: 2,
      mutation: { kind: 'delete-list', listId: LIST_ID }
    })
    expect(deleted).toMatchObject({
      status: 'saved',
      snapshot: { revision: 3, lists: [], tasks: {} }
    })
    expect(notes.saves).toEqual([])
    expect(notes.markdown).toBe('')
  })

  it('never rewrites a note when only tags change', async () => {
    const { invoke, notes } = createHarness(directory, '- [ ] Review\n')
    await invoke(channels.organizationMutate, {
      scope: SCOPE,
      expectedRevision: 0,
      mutation: { kind: 'create-tag', id: TAG_ID, name: 'focus' }
    })
    const tagged = await invoke(channels.organizationMutate, {
      scope: SCOPE,
      expectedRevision: 1,
      mutation: { kind: 'set-task-organization', taskId: TASK_ID, tagIds: [TAG_ID] }
    })
    expect(tagged).toMatchObject({ status: 'saved', changed: true })
    expect(notes.saves).toEqual([])
    expect(notes.markdown).toBe('- [ ] Review\n')
  })

  it('refuses to read or overwrite a malformed sidecar', async () => {
    await writeFile(join(directory, DAILY_NOTES_ORGANIZATION_FILE), '{ nope')
    const { invoke } = createHarness(directory)
    await expect(invoke(channels.organizationRead, { scope: SCOPE })).rejects.toBeInstanceOf(
      DailyNotesOrganizationStoreError
    )
    await expect(
      invoke(channels.organizationMutate, { scope: SCOPE, expectedRevision: 0, mutation: createList() })
    ).rejects.toBeTruthy()
    expect(await readFile(join(directory, DAILY_NOTES_ORGANIZATION_FILE), 'utf8')).toBe('{ nope')
  })
})

describe('Daily Notes legacy task adoption', () => {
  it('adopts a stable id through the note writer and reuses it afterwards', async () => {
    const { invoke, notes } = createHarness(directory, '- [ ] Review\n- [ ] Ship\n')
    const adopted = await invoke(channels.organizationAdoptTask, {
      scope: SCOPE,
      day: DAY,
      expectedRevision: 'rev-0',
      task: { line: 1, text: 'Ship' }
    })
    expect(adopted).toMatchObject({ status: 'adopted', scope: SCOPE, taskId: TASK_ID, changed: true })
    expect(notes.markdown).toBe(`- [ ] Review\n- [ ] <!--kun:todo=${TASK_ID}--> Ship\n`)
    expect(adopted.markdown).toBe(notes.markdown)
    expect(adopted.revision).toBe(notes.revision)
    expect(notes.saves).toHaveLength(1)
    expect(notes.saves[0]).toMatchObject({ day: DAY, expected: 'rev-0' })

    const again = await invoke(channels.organizationAdoptTask, {
      scope: SCOPE,
      day: DAY,
      expectedRevision: adopted.revision,
      task: { line: 1, text: 'Ship' }
    })
    expect(again).toMatchObject({ status: 'adopted', taskId: TASK_ID, changed: false })
    expect(notes.saves).toHaveLength(1)
  })

  it('refuses a stale note revision and a task that is no longer at that line', async () => {
    const { invoke, notes } = createHarness(directory, '- [ ] Review\n')
    const stale = await invoke(channels.organizationAdoptTask, {
      scope: SCOPE,
      day: DAY,
      expectedRevision: 'rev-old',
      task: { line: 0, text: 'Review' }
    })
    expect(stale).toMatchObject({ status: 'conflict', current: { markdown: '- [ ] Review\n' } })
    expect(notes.saves).toEqual([])

    const moved = await invoke(channels.organizationAdoptTask, {
      scope: SCOPE,
      day: DAY,
      expectedRevision: 'rev-0',
      task: { line: 4, text: 'Review' }
    })
    expect(moved).toEqual({ status: 'stale-task', scope: SCOPE })
    expect(notes.saves).toEqual([])
  })

  it('keeps title, notes, sub-tasks, quadrant, link and other lines unchanged', async () => {
    const markdown = [
      '- [ ] Ship it [Kun](kun://room/r1) !2',
      '  release note',
      '  - [ ] Child [Kun](kun://thread/t1) !4',
      'plain paragraph'
    ].join('\n') + '\n'
    const { invoke, notes } = createHarness(directory, markdown)
    const before = parseDailyNoteTasks(markdown).map(shape)

    const adopted = await invoke(channels.organizationAdoptTask, {
      scope: SCOPE,
      day: DAY,
      expectedRevision: 'rev-0',
      task: { line: 0, text: 'Ship it' }
    })
    expect(adopted).toMatchObject({ status: 'adopted', taskId: TASK_ID, changed: true })
    expect(notes.markdown.replace(`<!--kun:todo=${TASK_ID}--> `, '')).toBe(markdown)
    expect(parseDailyNoteTasks(notes.markdown).map(shape)).toEqual(before)
    expect(readDailyNoteTaskId(notes.markdown.split('\n')[0]!)).toBe(TASK_ID)
    expect(notes.markdown.split('\n').at(-2)).toBe('plain paragraph')
  })
})

function shape(task: DailyNoteTask) {
  return {
    line: task.line,
    indent: task.indent,
    parentLine: task.parentLine,
    done: task.done,
    text: task.text.replace(`<!--kun:todo=${TASK_ID}-->`, '').trim(),
    quadrant: task.quadrant,
    link: task.link,
    notes: task.notes,
    subLineCount: task.subLineCount
  }
}

describe('Daily Notes adoption across an account switch', () => {
  it('returns no existing id when the notebook changed during the read', async () => {
    const marked = `- [ ] <!--kun:todo=${TASK_ID}--> Ship\n`
    const { invoke, notes, state, notified } = createHarness(directory, marked)
    notes.afterRead = () => {
      state.scope = NEXT_SCOPE
    }
    const result = await invoke(channels.organizationAdoptTask, {
      scope: SCOPE,
      day: DAY,
      expectedRevision: 'rev-0',
      task: { line: 0, text: 'Ship' }
    })
    expect(result).toEqual({ status: 'stale-identity' })
    expect(notified).toEqual([])
    expect(notes.saves).toEqual([])
  })

  it('returns no conflict snapshot when the notebook changed during the read', async () => {
    const { invoke, notes, state } = createHarness(directory, '- [ ] Ship\n')
    notes.afterRead = () => {
      state.scope = NEXT_SCOPE
    }
    const result = await invoke(channels.organizationAdoptTask, {
      scope: SCOPE,
      day: DAY,
      expectedRevision: 'rev-stale',
      task: { line: 0, text: 'Ship' }
    })
    expect(result).toEqual({ status: 'stale-identity' })
  })

  it('returns no adopted text when the writer normalized it and the notebook changed', async () => {
    const { invoke, notes, state, notified } = createHarness(directory, '- [ ] Ship\n')
    notes.normalize = (markdown) => markdown.replace(/\n$/, '\r\n')
    notes.afterSave = () => {
      state.scope = NEXT_SCOPE
    }
    const result = await invoke(channels.organizationAdoptTask, {
      scope: SCOPE,
      day: DAY,
      expectedRevision: 'rev-0',
      task: { line: 0, text: 'Ship' }
    })
    expect(result).toEqual({ status: 'stale-identity' })
    expect(notified).toEqual([])
    expect(notes.saves).toHaveLength(1)
  })

  it('returns no conflict snapshot when the writer reports one after a switch', async () => {
    const { invoke, notes, state } = createHarness(directory, '- [ ] Ship\n')
    notes.conflict = true
    notes.afterSave = () => {
      state.scope = NEXT_SCOPE
    }
    const result = await invoke(channels.organizationAdoptTask, {
      scope: SCOPE,
      day: DAY,
      expectedRevision: 'rev-0',
      task: { line: 0, text: 'Ship' }
    })
    expect(result).toEqual({ status: 'stale-identity' })
    expect(notes.saves).toHaveLength(1)
  })

  it('returns the canonical text and revision the writer stored', async () => {
    const { invoke, notes } = createHarness(directory, '- [ ] Ship\n')
    notes.normalize = (markdown) => markdown.replace(/\n$/, '\r\n')
    const result = await invoke(channels.organizationAdoptTask, {
      scope: SCOPE,
      day: DAY,
      expectedRevision: 'rev-0',
      task: { line: 0, text: 'Ship' }
    })
    expect(result).toMatchObject({ status: 'adopted', taskId: TASK_ID, changed: true })
    expect(result.markdown).toBe(notes.markdown)
    expect(result.markdown).toBe(`- [ ] <!--kun:todo=${TASK_ID}--> Ship\r\n`)
    expect(result.revision).toBe(notes.revision)
  })

  it('reports a writer that dropped the adopted id instead of a false success', async () => {
    const { invoke, notes, notified } = createHarness(directory, '- [ ] Ship\n')
    notes.normalize = () => '- [ ] Ship\n'
    await expect(
      invoke(channels.organizationAdoptTask, {
        scope: SCOPE,
        day: DAY,
        expectedRevision: 'rev-0',
        task: { line: 0, text: 'Ship' }
      })
    ).rejects.toThrow('does not keep the adopted task id')
    expect(notified).toEqual([])
  })
})

describe('Daily Notes sidecar writes share the notebook removal boundary', () => {
  it('leaves no classification data when the removal invalidated the notebook first', async () => {
    const notebookDir = join(directory, 'account', 'daily-notes')
    const files = new DailyNoteFiles(notebookDir)
    const holder: { flip?: () => void } = {}
    // The real writer lock, acquired exactly as account-notebook.ts does; the
    // account invalidates between resolving the notebook and taking the lock.
    const harness = createHarness(notebookDir, '', (run) => {
      holder.flip?.()
      return files.mutate(() => run())
    })
    holder.flip = () => {
      harness.state.scope = NEXT_SCOPE
    }

    const result = await harness.invoke(channels.organizationMutate, {
      scope: SCOPE,
      expectedRevision: 0,
      mutation: createList()
    })
    expect(result).toEqual({ status: 'stale-identity' })
    expect(harness.notified).toEqual([])
    // Only the lock file may have touched the path; it is released, so at most
    // an empty directory is left and no sidecar, note or classification exists.
    expect(await readdir(notebookDir)).toEqual([])
  })

  it('writes under the real lock and the removal then deletes it', async () => {
    const notebookDir = join(directory, 'account', 'daily-notes')
    await mkdir(notebookDir, { recursive: true })
    const files = new DailyNoteFiles(notebookDir)
    const harness = createHarness(notebookDir, '', (run) => files.mutate(() => run()))

    const saved = await harness.invoke(channels.organizationMutate, {
      scope: SCOPE,
      expectedRevision: 0,
      mutation: createList()
    })
    expect(saved).toMatchObject({ status: 'saved' })
    expect(await readFile(join(notebookDir, DAILY_NOTES_ORGANIZATION_FILE), 'utf8')).toContain(LIST_ID)

    // remove-account-copy.ts: barrier on the same lock, then rename and delete.
    await files.mutate(async () => {})
    const closed = join(directory, 'closed-notebook')
    await rename(notebookDir, closed)
    await rm(closed, { recursive: true, force: true })
    await expect(readdir(notebookDir)).rejects.toMatchObject({ code: 'ENOENT' })
  })
})
