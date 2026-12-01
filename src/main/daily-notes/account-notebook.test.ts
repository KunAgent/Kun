import { describe, it, expect } from 'vitest'
import { mkdtemp, rm, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID, createHash } from 'node:crypto'
import { localTodoItems } from '@kun/remote-protocol'
import { AccountNotebook } from './account-notebook'
import { projectMarkdown, renderMarkdown } from './account-markdown'
import { parseDailyNoteTasks } from '../../../kun/src/contracts/daily-notes-markdown'

describe('account-scoped markdown', () => {
  it('keeps local prose, code and private links out of task fields and preserves CRLF', () => {
    const markdown =
      '日记\r\n- [ ] 回访 [线程](kun://thread/local) !1\r\n  普通备注\r\n  - [x] 查合同\r\n\r\n- [ ] 本机片段\r\n    ~~~js\r\n    localExample()\r\n    ~~~\r\n'
    const day = '2026-11-30',
      p = projectMarkdown({ [day]: markdown })
    expect(Object.values(p.rows).map((t) => t.title)).toEqual(['回访', '查合同'])
    expect(JSON.stringify(p.rows)).not.toMatch(/localExample|kun:\/\/|日记|本机片段/)
    expect(renderMarkdown(p, p.rows)[day]).toBe(p.pages[day])
    const parent = Object.values(p.rows).find((t) => t.title === '回访')!
    const result = renderMarkdown(p, { ...p.rows, [parent.taskId]: { ...parent, title: '跟进' } })[day]
    expect(result).toContain('[线程](kun://thread/local) !1\r\n')
    expect(result).toContain('localExample()')
    expect(parseDailyNoteTasks(result)[0].text).toBe('跟进')
  })
  it('normalizes a saved task once and moves a same-title subtree through the shared durable queue', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'account-note-'))
    const owner = randomUUID(),
      book = new AccountNotebook(dir, owner)
    const from = '2026-11-29',
      to = '2026-11-30'
    try {
      for (const [day, md] of [
        [from, '本地正文\n- [ ] 回访\n  - [x] 查合同\n'],
        [to, '- [ ] 回访\n']
      ]) {
        const r = await book.save(day, md, (await book.read(day)).revision)
        expect(r.status).toBe('saved')
      }
      const before = await book.store.transaction((s) => ({ rows: localTodoItems(s), count: s.queue.length }))
      expect(before.count).toBe(3)
      await book.reconcile()
      expect(await book.store.transaction((s) => s.queue.length)).toBe(3)
      const moved = await book.rollover(from, to)
      expect(moved.movedCount).toBe(1)
      expect(parseDailyNoteTasks(moved.toMarkdown).map((t) => t.text)).toEqual(['回访', '回访', '查合同'])
      const after = await book.store.transaction((s) => ({ rows: localTodoItems(s), queue: s.queue }))
      expect(Object.keys(after.rows).sort()).toEqual(Object.keys(before.rows).sort())
      expect(after.queue.at(-1)?.intent).toBe('move')
      expect(after.queue.at(-1)?.changes.length).toBe(2)
      expect(await readFile(join(book.directory, from + '.md'), 'utf8')).toContain('本地正文')
    } finally {
      await book.store.close()
      await rm(dir, { recursive: true, force: true })
    }
  })
  it('recovers a partially applied file journal and retains an external editor version for explicit resolution', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'account-note-recover-'))
    const book = new AccountNotebook(dir, randomUUID()),
      day = '2026-11-30'
    const hash = (v: string) => createHash('sha256').update(v).digest('hex')
    try {
      await mkdir(book.directory, { recursive: true })
      const path = join(book.directory, day + '.md')
      const insert = (before: string, after: string) =>
        book.store.db
          .prepare('INSERT INTO file_journal(day,before_hash,after_hash,markdown) VALUES(?,?,?,?)')
          .run(day, hash(before), hash(after), after)
      insert('', '本地日记')
      expect((await book.read(day)).markdown).toBe('本地日记')
      insert('本地日记', '待写内容')
      await writeFile(path, '外部编辑')
      await expect(book.read(day)).rejects.toThrow('todo_file_conflict')
      expect(await readFile(path, 'utf8')).toBe('外部编辑')
      await book.resolveFileConflict(true)
      expect((await book.read(day)).markdown).toBe('外部编辑')
      const versions = book.store.db
        .prepare('SELECT markdown FROM recovery')
        .all()
        .map((r) => r.markdown)
      expect(versions).toEqual(expect.arrayContaining(['待写内容', '外部编辑']))
    } finally {
      await book.store.close()
      await rm(dir, { recursive: true, force: true })
    }
  })
})
