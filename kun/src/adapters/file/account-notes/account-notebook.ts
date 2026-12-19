import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { localTodoItems } from '@kun/remote-protocol'
import { DailyNoteFiles, accountNoteRevision, type DailyNoteEditRequest } from '../daily-note-files.js'
import { rolloverIncompleteDailyNoteTasks } from '../../../contracts/daily-notes-markdown.js'
import { isNoteDay, isNotePageKey, isUndatedNoteDay, UNDATED_NOTE_DAY, type DailyNoteSaveResult } from '../../../contracts/daily-notes.js'
import { AccountNoteStore } from './account-store.js'
import { projectMarkdown, renderMarkdown, type PageText, type Rows } from './account-markdown.js'
import { stageMarkdownChanges } from './account-changes.js'

const hash = (text: string) => createHash('sha256').update(text).digest('hex')
type Writer = (day: string, text: string) => Promise<void>
export class AccountNotebook {
  readonly store: AccountNoteStore
  readonly files: DailyNoteFiles
  readonly directory: string
  omitted = 0
  constructor(
    directory: string,
    readonly owner: string
  ) {
    this.directory = join(directory, 'daily-notes')
    this.files = new DailyNoteFiles(this.directory)
    this.store = new AccountNoteStore(directory, owner)
  }
  revision(day: string, markdown: string) {
    return accountNoteRevision(this.owner, day, markdown)
  }
  async read(day: string) {
    const markdown = await this.files.mutate(async (write) => {
      await this.recover(write)
      return this.files.readMarkdown(day)
    })
    return { markdown, revision: this.revision(day, markdown) }
  }
  async recover(write: Writer) {
    const pending = await this.store.serial(
      () =>
        this.store.db.prepare('SELECT * FROM file_journal ORDER BY day').all() as {
          day: string
          before_hash: string
          after_hash: string
          markdown: string
        }[]
    )
    for (const row of pending) {
      const actual = await this.files.readMarkdown(row.day)
      if (hash(actual) !== row.after_hash) {
        if (hash(actual) !== row.before_hash) {
          await this.store.serial(() => {
            const preserve = this.store.db.prepare('INSERT OR IGNORE INTO recovery(day,markdown) VALUES(?,?)')
            preserve.run(row.day, actual)
            preserve.run(row.day, row.markdown)
          })
          throw Error('todo_file_conflict')
        }
        await write(row.day, row.markdown)
      }
      await this.store.serial(() =>
        this.store.db
          .prepare('DELETE FROM file_journal WHERE day=? AND after_hash=?')
          .run(row.day, row.after_hash)
      )
    }
  }
  async resolveFileConflict(keepDisk: boolean) {
    await this.files.mutate(async (write) => {
      const journal = await this.store.serial(
        () =>
          this.store.db.prepare('SELECT * FROM file_journal').all() as {
            day: string
            before_hash: string
            after_hash: string
            markdown: string
          }[]
      )
      for (const row of journal) {
        const actual = await this.files.readMarkdown(row.day),
          digest = hash(actual)
        if (digest === row.before_hash || digest === row.after_hash) continue
        await this.store.serial(() => {
          const backup = this.store.db.prepare('INSERT OR IGNORE INTO recovery(day,markdown) VALUES(?,?)')
          backup.run(row.day, actual)
          backup.run(row.day, row.markdown)
          if (keepDisk) this.store.db.prepare('DELETE FROM file_journal WHERE day=?').run(row.day)
          else this.store.db.prepare('UPDATE file_journal SET before_hash=? WHERE day=?').run(digest, row.day)
        })
      }
      await this.recover(write)
    })
    return this.reconcile(undefined, true)
  }
  async reconcile(edit?: (pages: PageText) => void, trusted = false, onCommit?: () => void, authorizeCommit?: () => void) {
    return this.files.mutate(async (write) => {
      await this.recover(write)
      const docs = await this.store.serial(
        () =>
          this.store.db.prepare('SELECT day,markdown,rows FROM documents').all() as {
            day: string
            markdown: string
            rows: string
          }[]
      )
      const previous: Rows = {},
        disk: PageText = {}
      for (const doc of docs) Object.assign(previous, JSON.parse(doc.rows))
      for (const day of new Set([...(await this.files.listDays()), ...docs.map((d) => d.day)]))
        disk[day] = await this.files.readMarkdown(day)
      const diskUndated = await this.files.readMarkdown(UNDATED_NOTE_DAY)
      const changed: PageText = { ...disk, [UNDATED_NOTE_DAY]: diskUndated }
      edit?.(changed)
      const nextUndated = changed[UNDATED_NOTE_DAY] ?? ''
      delete changed[UNDATED_NOTE_DAY]
      const projected = projectMarkdown(changed, previous)
      this.omitted = projected.omitted
      const removed = Object.keys(previous).some((id) => !projected.rows[id] && !projected.privateIds.has(id))
      const unknown = Object.keys(projected.rows).some((id) => !previous[id])
      if (removed && (unknown || (!trusted && docs.some((d) => d.markdown && !disk[d.day]))))
        throw Error('ambiguous_todo_identity')
      const output = await this.store.transaction((s) => {
        stageMarkdownChanges(s, previous, projected)
        const desired = localTodoItems(s)
        const output = renderMarkdown(projected, desired)
        const final = projectMarkdown(output, desired)
        for (const [id, block] of projected.blocks)
          if (!desired[id] && block.task.link) {
            this.store.db
              .prepare('INSERT OR IGNORE INTO recovery(day,markdown) VALUES(?,?)')
              .run(block.day, changed[block.day])
          }
        for (const [day, text] of Object.entries(output)) {
          const current = disk[day] ?? ''
          if (text !== current)
            this.store.db
              .prepare('INSERT INTO file_journal(day,before_hash,after_hash,markdown) VALUES(?,?,?,?)')
              .run(day, hash(current), hash(text), text)
          const fields = Object.fromEntries(Object.entries(final.rows).filter(([, v]) => v.day === day))
          for (const id of final.privateIds) if (previous[id]?.day === day) fields[id] = previous[id]
          const encoded = JSON.stringify(fields)
          const doc = docs.find((d) => d.day === day)
          if (doc?.markdown !== text || doc.rows !== encoded)
            this.store.db
              .prepare('INSERT OR REPLACE INTO documents(day,markdown,rows) VALUES(?,?,?)')
              .run(day, text, encoded)
        }
        if (nextUndated !== diskUndated) {
          this.store.db
            .prepare('INSERT INTO file_journal(day,before_hash,after_hash,markdown) VALUES(?,?,?,?)')
            .run(UNDATED_NOTE_DAY, hash(diskUndated), hash(nextUndated), nextUndated)
        }
        output[UNDATED_NOTE_DAY] = nextUndated
        onCommit?.()
        return output
      }, authorizeCommit)
      await this.recover(write)
      return output
    })
  }
  /** Commit the tool receipt in the same SQLite transaction as the sync
   * intents and Markdown journal, including when the caller retries. */
  async edit<T>(request: DailyNoteEditRequest, update: (pages: PageText) => T, authorizeCommit?: () => void): Promise<T> {
    let result: T
    let replay = false
    await this.reconcile(pages => {
      const receipt = this.store.db.prepare('SELECT fingerprint,result FROM agent_edits WHERE id=?')
        .get(request.id) as { fingerprint: string; result: string } | undefined
      if (receipt) {
        if (receipt.fingerprint !== request.fingerprint) throw new Error('Daily note request reused with different input')
        replay = true
        result = JSON.parse(receipt.result) as T
      } else {
        result = update(pages)
      }
    }, false, () => {
      if (!replay) this.store.db.prepare('INSERT INTO agent_edits(id,fingerprint,result) VALUES(?,?,?)')
        .run(request.id, request.fingerprint, JSON.stringify(result ?? null))
    }, authorizeCommit)
    return result!
  }
  async save(day: string, text: string, expected: string): Promise<DailyNoteSaveResult> {
    if (!isNotePageKey(day) || typeof text !== 'string') throw Error('invalid_note')
    if (isUndatedNoteDay(day)) {
      return this.files.mutate(async (write) => {
        await this.recover(write)
        const current = await this.files.readMarkdown(day)
        const revision = this.revision(day, current)
        if (expected !== revision) return { status: 'conflict' as const, current: { markdown: current, revision } }
        if (text !== current) await write(day, text)
        return { status: 'saved' as const, revision: this.revision(day, text), markdown: text }
      })
    }
    let conflict: Awaited<ReturnType<AccountNotebook['read']>> | undefined
    const pages = await this.reconcile((all) => {
      const current = all[day] ?? '',
        revision = this.revision(day, current)
      if (expected !== revision) {
        conflict = { markdown: current, revision }
        return
      }
      all[day] = text
    }, true)
    if (conflict) return { status: 'conflict', current: conflict }
    const markdown = pages[day] ?? ''
    return { status: 'saved', revision: this.revision(day, markdown), markdown }
  }
  async mutateDay(day: string, fn: (text: string) => string | null) {
    if (isUndatedNoteDay(day)) {
      return this.files.mutate(async (write) => {
        await this.recover(write)
        const current = await this.files.readMarkdown(day)
        const result = fn(current)
        if (result == null || result === current) return false
        await write(day, result)
        return true
      })
    }
    let changed = false
    await this.reconcile((p) => {
      const result = fn(p[day] ?? '')
      if (result != null && result !== p[day]) {
        p[day] = result
        changed = true
      }
    }, true)
    return changed
  }
  async rollover(from: string, to: string) {
    if (!isNoteDay(from) || !isNoteDay(to)) throw Error('invalid_note')
    let count = 0
    const pages = await this.reconcile((p) => {
      if (from === to) return
      const r = rolloverIncompleteDailyNoteTasks(p[from] ?? '', p[to] ?? '')
      p[from] = r.nextFrom
      p[to] = r.nextTo
      count = r.movedCount
    }, true)
    return { movedCount: count, fromMarkdown: pages[from] ?? '', toMarkdown: pages[to] ?? '' }
  }
}
