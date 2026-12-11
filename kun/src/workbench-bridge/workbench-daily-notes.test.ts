import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { localTodoItems } from '@kun/remote-protocol'
import { AccountNotebook } from '../adapters/file/account-notes/account-notebook.js'
import { DailyNoteFiles } from '../adapters/file/daily-note-files.js'
import { CapabilityRegistry } from '../adapters/tool/capability-registry.js'
import { LocalToolHost } from '../adapters/tool/local-tool-host.js'
import { InMemoryEventBus } from '../adapters/in-memory-event-bus.js'
import { InMemorySessionStore } from '../adapters/in-memory-session-store.js'
import { createKunToolBridgeHost } from '../harness/kun-tool-bridge-host.js'
import { roomResultProvider } from '../rooms/room-result-tools.js'
import { RuntimeEventRecorder } from '../services/runtime-event-recorder.js'
import { parseDailyNoteTasks } from '../contracts/daily-notes-markdown.js'
import { applyRoomToolPolicy } from '../loop/room-turn-policy.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { workbenchFixture, type WorkbenchFixture } from './workbench-test-support.js'

const open: WorkbenchFixture[] = []
beforeEach(() => {
  // A test launched inside Kun can inherit the running desktop's notebook.
  vi.stubEnv('KUN_TODO_BINDING', undefined)
  vi.stubEnv('KUN_DAILY_NOTES_DIR', undefined)
  vi.stubEnv('KUN_TODO_SESSION', undefined)
})
afterEach(async () => {
  for (const f of open.splice(0)) await f.cleanup()
  vi.unstubAllEnvs()
})
async function fixture(options?: Parameters<typeof workbenchFixture>[0]) {
  const value = await workbenchFixture(options)
  open.push(value)
  return value
}

describe('workbench daily notes tools & dispatch binding', () => {
  it('rolls all earlier dates forward once, preserving groups, checked children, links, attachments, prose and same-title tasks', async () => {
    const f = await fixture()
    const directory = await f.makeDirectory('notes')
    await f.bridge.directory.set({ workRoots: [], codeProjects: [], dailyNotesRoot: directory })
    const files = new DailyNoteFiles(directory)
    const first = '2020-02-29', second = '2026-12-01', today = '2026-12-11', future = '2026-12-12'
    const id = randomUUID(), attachment = randomUUID()
    const group = '- 原生移动端 TODO', pending = `  - [ ] <!--kun:todo=${id}--> 发布 [讨论](kun://thread/ios) !2`
    const old = ['日志', group, pending, `    <!--kun:attachment=${attachment}-->`, '    - [x] 已验收',
      '  - [x] 已合并', '- [ ]', '- [ ] ', '```md', '- [ ] 示例', '```', ''].join('\r\n')
    for (const [day, text] of [[first, old], [second, '- [ ] 发布 [任务](kun://dispatch/r/abc)'],
      [today, '- [ ] 发布'], [future, '- [ ] 明天处理']]) await writeFile(join(directory, day + '.md'), text)
    const firstList = (await f.run('list_daily_notes', { toDay: second, openOnly: true, limit: 1 })).output
    expect(firstList).toMatchObject({ days: [{ day: second }], nextBeforeDay: second })
    expect((await f.run('list_daily_notes', { beforeDay: second, openOnly: true })).output)
      .toMatchObject({ days: [{ day: first }], nextBeforeDay: null })
    const roll = () => f.run('rollover_daily_note_tasks', { toDay: today }, 'move-all')
    const [one, replay] = await Promise.all([roll(), roll()])
    expect(one.output).toMatchObject({ toDay: today, movedCount: 2, prunedCount: 2, url: 'kun://daily-note/' + today })
    expect(replay.output).toEqual(one.output)
    expect(await files.readMarkdown(first)).toBe(['日志', group, '  - 发布', '    - [x] 已验收',
      '  - [x] 已合并', '```md', '- [ ] 示例', '```', ''].join('\r\n'))
    expect(await files.readMarkdown(second)).toBe('')
    expect(await files.readMarkdown(future)).toBe('- [ ] 明天处理')
    const current = await files.readMarkdown(today)
    expect(current).toContain([group, pending, `    <!--kun:attachment=${attachment}-->`].join('\r\n'))
    expect(parseDailyNoteTasks(current).map(t => [t.text, t.link?.url])).toEqual([
      ['发布', undefined], ['发布', 'kun://thread/ios'], ['发布', 'kun://dispatch/r/abc']
    ])
    expect((await f.run('rollover_daily_note_tasks', { toDay: today }, 'rerun')).output)
      .toMatchObject({ movedCount: 0, prunedCount: 0 })
  })

  it('rejects stale line edits, moves a selected subtree and deletes only the selected task', async () => {
    const f = await fixture()
    const directory = await f.makeDirectory('notes')
    await f.bridge.directory.set({ workRoots: [], codeProjects: [], dailyNotesRoot: directory })
    const files = new DailyNoteFiles(directory)
    const day = '2026-12-01', toDay = '2026-12-03', id = randomUUID(), attachment = randomUUID()
    await writeFile(join(directory, day + '.md'), `- [ ] <!--kun:todo=${id}--> 同名 [会话](kun://thread/t) !1\n  笔记\n  <!--kun:attachment=${attachment}-->\n  - [x] 子项\n- [ ] 同名`)
    const revision = (await files.read(day)).revision
    const edit = { day, task: { taskId: id }, expectedRevision: revision, title: '新标题', done: true, notes: ['新笔记'], quadrant: 3 }
    expect((await f.run('update_daily_note_task', edit)).output).toMatchObject({ updated: true })
    const saved = await files.read(day)
    expect(parseDailyNoteTasks(saved.markdown)[0]).toMatchObject({ taskId: id, done: true, text: '新标题',
      link: { url: 'kun://thread/t' }, quadrant: 3, notes: ['新笔记'], attachmentIds: [attachment] })
    expect((await f.run('delete_daily_note_task', { day, task: { line: 0 }, expectedRevision: revision })).isError).toBe(true)
    expect((await f.run('move_daily_note_tasks', { fromDay: day, toDay, tasks: [{ taskId: id }, { line: 3 }],
      expectedRevision: saved.revision })).output).toMatchObject({ movedCount: 2 })
    expect(await files.readMarkdown(day)).toBe('- [ ] 同名')
    expect(parseDailyNoteTasks(await files.readMarkdown(toDay)).map(t => t.text)).toEqual(['新标题', '子项'])
    expect((await f.run('delete_daily_note_task', { day, task: { line: 0 }, expectedRevision: (await files.read(day)).revision },
      'delete-selected')).output).toMatchObject({ deleted: true })
    expect(await files.readMarkdown(day)).toBe('')
  })

  it('uses the bound account transaction and retains task IDs in the sync queue across a split and replay', async () => {
    const f = await fixture()
    const owner = randomUUID(), session = randomUUID(), binding = join(f.directory, 'binding.json')
    vi.stubEnv('KUN_TODO_BINDING', binding)
    vi.stubEnv('KUN_TODO_SESSION', session)
    await writeFile(binding, JSON.stringify({ owner, session }))
    const book = new AccountNotebook(join(f.directory, owner), owner)
    const day = '2026-12-01', toDay = '2026-12-11'
    try {
      await book.save(day, '- [ ] 项目\n  - [x] 完成\n  - [ ] 验收', (await book.read(day)).revision)
      const baseline = await book.store.transaction(s => localTodoItems(s))
      const move = () => f.run('rollover_daily_note_tasks', { toDay }, 'account-move')
      expect((await move()).output).toMatchObject({ movedCount: 2 })
      const after = await book.store.transaction(s => ({ items: localTodoItems(s), count: s.queue.length }))
      expect(Object.keys(after.items).sort()).toEqual(Object.keys(baseline).sort())
      for (const task of Object.values(after.items)) expect(task.day).toBe(task.done ? day : toDay)
      expect((await move()).output).toMatchObject({ movedCount: 2 })
      expect(await book.store.transaction(s => s.queue.length)).toBe(after.count)
      const checked = parseDailyNoteTasks((await book.read(day)).markdown)[0]
      expect((await f.run('delete_daily_note_task', { day, task: { taskId: checked.taskId },
        expectedRevision: (await book.read(day)).revision })).output).toMatchObject({ deleted: true })
      await book.reconcile()
      expect(await book.store.transaction(s => Object.keys(localTodoItems(s)).length)).toBe(2)
    } finally { await book.store.close() }
  })

  it('exposes the notebook in a direct desktop turn while excluding workers, restricted paths and read-only writes', async () => {
    const f = await fixture()
    const dir = await f.makeDirectory('notes')
    await f.bridge.directory.set({ workRoots: [], codeProjects: [], dailyNotesRoot: dir })
    const ordinary = { ...f.thread, roomContext: undefined }
    ordinary.turns[0] = { ...ordinary.turns[0], clientSurface: 'gui', harnessId: 'codex',
      approvalPolicy: 'auto', actingModelRoute: { model: 'test', providerId: 'test' } }
    await f.deps.threadStore.upsert(ordinary)
    const base = { ...f.context(), roomStepKind: undefined, roomAgent: undefined, clientSurface: 'gui' as const }
    const context = applyRoomToolPolicy(base, ordinary)
    expect(f.tool('list_daily_notes').shouldAdvertise!(context)).toBe(true)
    const tool = f.tool('add_daily_note_task')
    const threadStore = f.deps.threadStore
    const registry = new CapabilityRegistry([roomResultProvider(threadStore)])
    const sessionStore = new InMemorySessionStore(), eventBus = new InMemoryEventBus()
    const host = createKunToolBridgeHost({
      threadStore, sessionStore, registry, toolHost: new LocalToolHost({ registry, threadStore }),
      events: new RuntimeEventRecorder({ sessionStore, eventBus, allocateSeq: id => eventBus.allocateSeq(id), nowIso: () => new Date().toISOString() }),
      turns: { applyItem: async () => {}, updateItem: async () => null }, ids: { next: () => randomUUID() },
      defaultApprovalPolicy: 'on-request'
    })
    const turn = ordinary.turns[0]
    expect((await host.listTools(ordinary.id, turn.id)).map(entry => entry.name)).toContain('rollover_daily_note_tasks')
    const added = await host.execute(ordinary.id, turn.id, { toolName: tool.name, callId: 'desktop-add',
      args: { day: '2026-01-04', text: '桌面对话' }, signal: new AbortController().signal })
    expect(added.output).toMatchObject({ added: true })
    expect(await new DailyNoteFiles(dir).readMarkdown('2026-01-04')).toBe('- [ ] 桌面对话')
    for (const blocked of [
      applyRoomToolPolicy(base, { ...ordinary, relation: 'task' }),
      applyRoomToolPolicy({ ...base, allowedReadPaths: ['.'] }, ordinary),
      applyRoomToolPolicy({ ...base, clientSurface: 'api' }, ordinary),
      { ...context, threadMode: 'plan' as const }, { ...context, sandboxMode: 'read-only' as const }
    ]) {
      expect(tool.shouldAdvertise!(blocked)).toBe(false)
      expect((await tool.execute({ text: 'blocked' }, blocked)).isError).toBe(true)
    }
  })

  it('reads, appends idempotently, marks tasks done, and auto-binds kun://dispatch links on create_code_task', async () => {
    const f = await fixture()
    const project = await f.makeDirectory('gui-repo')
    const notesDir = join(f.directory, 'daily-notes')
    f.addCodeThread('t1', project)
    await f.bridge.directory.set({ workRoots: [], codeProjects: [project], dailyNotesRoot: notesDir })

    const day = '2026-11-26'
    await writeFile(join(notesDir, `${day}.md`), '- [ ] 修复会话折叠跳转 bug !1\n  - 复现路径：折叠侧边栏后点击通知\n', 'utf8')

    const read = await f.run('read_daily_notes', { day })
    expect(read.isError).not.toBe(true)
    expect(read.output).toMatchObject({
      authority: 'reference_only',
      day,
      recentDays: [day],
      tasks: [{
        line: 0,
        done: false,
        text: '修复会话折叠跳转 bug',
        quadrant: 1,
        notes: ['- 复现路径：折叠侧边栏后点击通知']
      }]
    })

    // Dispatching a code task from this daily note automatically binds kun://dispatch/<roomId>/<linkId>.
    const created = await f.run('create_code_task', {
      title: '修复会话折叠跳转 bug',
      goal: '排查并修复侧边栏折叠后的跳转异常',
      projectRoot: project,
      dailyNote: { day, taskText: '修复会话折叠跳转 bug' }
    }, 'call-dispatch')
    expect(created.isError).not.toBe(true)
    const { linkId } = created.output as { linkId: string }

    const afterBind = await readFile(join(notesDir, `${day}.md`), 'utf8')
    expect(afterBind).toContain(`[Bot](kun://dispatch/${f.room.id}/${linkId}) !1`)
    expect(afterBind).toContain('  - 复现路径：折叠侧边栏后点击通知')

    // Adding a task is idempotent for the same toolCallId.
    const added = await f.run('add_daily_note_task', { day, text: '补充回归冒烟用例', quadrant: 2 }, 'call-add')
    const replay = await f.run('add_daily_note_task', { day, text: '补充回归冒烟用例', quadrant: 2 }, 'call-add')
    expect(added.output).toEqual({ added: true, day, text: '补充回归冒烟用例', quadrant: 2 })
    expect(replay.output).toEqual(added.output)

    // Marking done by linkId updates `[ ]` -> `[x]` while keeping link and quadrant intact.
    const checked = await f.run('set_daily_note_task_done', { day, linkId, done: true }, 'call-check')
    expect(checked.output).toEqual({ updated: true, day, text: '修复会话折叠跳转 bug', done: true })

    const finalMd = await readFile(join(notesDir, `${day}.md`), 'utf8')
    expect(finalMd).toBe([
      `- [x] 修复会话折叠跳转 bug [Bot](kun://dispatch/${f.room.id}/${linkId}) !1`,
      '  - 复现路径：折叠侧边栏后点击通知',
      '- [ ] 补充回归冒烟用例 !2'
    ].join('\n'))
  })

  it('withholds personal daily notes from repository-restricted Agents and disabled policies', async () => {
    const allowed = await (await fixture()).makeDirectory('only-this-repo')
    const restricted = await fixture({ allowedRoots: [allowed] })
    await restricted.bridge.directory.set({
      workRoots: [],
      codeProjects: [allowed],
      dailyNotesRoot: join(restricted.directory, 'daily-notes')
    })
    expect((await restricted.run('read_daily_notes', {})).isError).toBe(true)

    const off = await fixture({ policy: { code: 'off', work: 'off' } })
    await off.bridge.directory.set({
      workRoots: [],
      codeProjects: [],
      dailyNotesRoot: join(off.directory, 'daily-notes')
    })
    expect((await off.run('read_daily_notes', {})).isError).toBe(true)
  })
})
