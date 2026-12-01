import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { TODO_LOCAL_SCHEMA, todoTransaction, type TodoReplica, type TodoStore } from '@kun/remote-protocol'

export class AccountNoteStore implements TodoStore {
  readonly db: DatabaseSync
  private pending = Promise.resolve<unknown>(undefined)
  constructor(
    directory: string,
    readonly owner: string
  ) {
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    this.db = new DatabaseSync(join(directory, 'todos.sqlite'))
    this.db.exec(
      'PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;' +
        TODO_LOCAL_SCHEMA +
        'CREATE TABLE IF NOT EXISTS documents(day TEXT PRIMARY KEY, markdown TEXT NOT NULL, rows TEXT NOT NULL);' +
        'CREATE TABLE IF NOT EXISTS file_journal(day TEXT PRIMARY KEY, before_hash TEXT NOT NULL, after_hash TEXT NOT NULL, markdown TEXT NOT NULL);' +
        'CREATE TABLE IF NOT EXISTS recovery(id INTEGER PRIMARY KEY, day TEXT NOT NULL, markdown TEXT NOT NULL, UNIQUE(day,markdown));'
    )
  }
  serial<T>(fn: () => Promise<T> | T): Promise<T> {
    const result = this.pending.then(fn)
    this.pending = result.catch(() => {})
    return result
  }
  transaction<T>(fn: (s: TodoReplica) => T): Promise<T> {
    return this.serial(async () => {
      this.db.exec('BEGIN IMMEDIATE')
      try {
        const value = await todoTransaction(
          {
            rows: (sql, p) => this.db.prepare(sql).all(...p) as { payload: string }[],
            run: (sql, p) => this.db.prepare(sql).run(...p)
          },
          this.owner,
          fn
        )
        this.db.exec('COMMIT')
        return value
      } catch (e) {
        this.db.exec('ROLLBACK')
        throw e
      }
    })
  }
  close() {
    return this.serial(() => this.db.close())
  }
}
