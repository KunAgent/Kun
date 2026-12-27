import { DatabaseSync } from 'node:sqlite'
import { assertLegacyIndex } from '../../../shared/native-store-boundary.js'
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
    const path = join(directory, 'todos.sqlite')
    assertLegacyIndex(directory, path)
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    this.db = new DatabaseSync(path)
    this.db.exec(
      'PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;' +
        TODO_LOCAL_SCHEMA +
        'CREATE TABLE IF NOT EXISTS documents(day TEXT PRIMARY KEY, markdown TEXT NOT NULL, rows TEXT NOT NULL);' +
        'CREATE TABLE IF NOT EXISTS file_journal(day TEXT PRIMARY KEY, before_hash TEXT NOT NULL, after_hash TEXT NOT NULL, markdown TEXT NOT NULL);' +
        'CREATE TABLE IF NOT EXISTS recovery(id INTEGER PRIMARY KEY, day TEXT NOT NULL, markdown TEXT NOT NULL, UNIQUE(day,markdown));' +
        'CREATE TABLE IF NOT EXISTS uploaded_attachments(attachment_id TEXT PRIMARY KEY, sha256 TEXT NOT NULL, uploaded_at INTEGER NOT NULL);' +
        'CREATE TABLE IF NOT EXISTS agent_edits(id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, result TEXT NOT NULL);'
    )
  }
  isAttachmentUploaded(id: string, sha256: string): Promise<boolean> {
    return this.serial(() => {
      const row = this.db
        .prepare('SELECT sha256 FROM uploaded_attachments WHERE attachment_id=?')
        .get(id) as { sha256?: string } | undefined
      return row?.sha256 === sha256
    })
  }
  markAttachmentUploaded(id: string, sha256: string): Promise<void> {
    return this.serial(() => {
      this.db
        .prepare(
          'INSERT OR REPLACE INTO uploaded_attachments(attachment_id, sha256, uploaded_at) VALUES(?,?,?)'
        )
        .run(id, sha256, Date.now())
    })
  }
  serial<T>(fn: () => Promise<T> | T): Promise<T> {
    const result = this.pending.then(fn)
    this.pending = result.catch(() => {})
    return result
  }
  transaction<T>(fn: (s: TodoReplica) => T, authorizeCommit?: () => void): Promise<T> {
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
        authorizeCommit?.()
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
