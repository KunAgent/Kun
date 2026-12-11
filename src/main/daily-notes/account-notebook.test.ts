import { describe, it, expect } from 'vitest'
import { mkdtemp, rm, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID, createHash } from 'node:crypto'
import { localTodoItems } from '@kun/remote-protocol'
import { AccountNotebook } from '../../../kun/src/adapters/file/account-notes/account-notebook'
import { projectMarkdown, renderMarkdown } from '../../../kun/src/adapters/file/account-notes/account-markdown'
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

  it('projects, diffs, renders, and tracks cloud upload receipts for task attachments', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'account-note-att-'))
    const owner = randomUUID()
    const book = new AccountNotebook(dir, owner)
    const day = '2026-12-01'
    const att1 = randomUUID()
    const att2 = randomUUID()
    try {
      const initial = [
        '- [ ] hub ui优化',
        '  1. 双击标签可以立正',
        '  2. 会话首页提示做工单，师师提供图',
        `  <!--kun:attachment=${att1}-->`,
        '  3. 待补充',
        '- [ ] 纯文本待办',
        ''
      ].join('\n')
      const saved = await book.save(day, initial, (await book.read(day)).revision)
      expect(saved.status).toBe('saved')
      if (saved.status !== 'saved' || saved.markdown === undefined) throw new Error('expected saved')
      const savedMd = saved.markdown
      // Local inline position of the attachment between lines 2 and 3 is preserved.
      expect(savedMd).toContain(`2. 会话首页提示做工单，师师提供图\n  <!--kun:attachment=${att1}-->\n  3. 待补充`)

      const state = await book.store.transaction((s) => ({ rows: localTodoItems(s), queue: s.queue }))
      const withAtt = Object.values(state.rows).find((t) => t.title === 'hub ui优化')!
      const plain = Object.values(state.rows).find((t) => t.title === '纯文本待办')!
      expect(withAtt.attachments).toEqual([att1])
      expect(plain.attachments).toBeUndefined()

      // Remote attachment addition renders cleanly into markdown.
      const projected = projectMarkdown({ [day]: savedMd }, state.rows)
      const remoteRendered = renderMarkdown(projected, {
        ...state.rows,
        [withAtt.taskId]: { ...withAtt, attachments: [att1, att2] }
      })[day]
      expect(remoteRendered).toContain(`  <!--kun:attachment=${att1}-->`)
      expect(remoteRendered).toContain(`  <!--kun:attachment=${att2}-->`)

      // Removing the last attachment stages patch.attachments = [].
      const clearedMd = savedMd.replace(`  <!--kun:attachment=${att1}-->\n`, '')
      const cleared = await book.save(day, clearedMd, saved.revision)
      expect(cleared.status).toBe('saved')
      const afterClear = await book.store.transaction((s) => s.queue.at(-1))
      const clearedChange = afterClear?.changes[0]
      expect(clearedChange?.kind === 'update' ? clearedChange.patch.attachments : undefined).toEqual([])

      // Upload receipt cache in AccountNoteStore.
      const sha = 'a'.repeat(64)
      expect(await book.store.isAttachmentUploaded(att1, sha)).toBe(false)
      await book.store.markAttachmentUploaded(att1, sha)
      expect(await book.store.isAttachmentUploaded(att1, sha)).toBe(true)
      expect(await book.store.isAttachmentUploaded(att1, 'b'.repeat(64))).toBe(false)
    } finally {
      await book.store.close()
      await rm(dir, { recursive: true, force: true })
    }
  })
})
