import { createHash } from 'node:crypto'
import { access, readFile, readdir, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { isDailyNoteRevision, isNoteDay, isNotePageKey, UNDATED_NOTE_DAY, type DailyNoteSaveResult, type DailyNoteSnapshot } from '../../contracts/daily-notes.js'
import { atomicWriteFile } from './atomic-write.js'
import { withExclusiveFileLock } from './exclusive-file-lock.js'

export function dailyNoteRevision(day: string, markdown: string): string {
  const normalized = markdown.replace(/\r\n/g, '\n')
  return 'daily-v1:' + createHash('sha256').update(`${day}\n${normalized}`).digest('hex')
}

export function accountNoteRevision(owner: string, day: string, markdown: string): string {
  return 'account:' + owner + ':' + dailyNoteRevision(day, markdown)
}

type WriteDailyNote = (day: string, markdown: string) => Promise<void>
export type DailyNotePages = Record<string, string>
export type DailyNoteEditRequest = { id: string; fingerprint: string }
type EditReceipt = DailyNoteEditRequest & { result: unknown }
type EditJournal = EditReceipt & { changes: { day: string; before: string; markdown: string }[] }

const durableWrite = { durable: true, allowDirectWriteFallback: false }

async function readJson<T>(path: string): Promise<T | undefined> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as T
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

export class DailyNoteFiles {
  constructor(private readonly directory: string) {}

  async readMarkdown(day: string): Promise<string> {
    const path = this.notePath(day)
    try {
      return await readFile(path, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return ''
      throw error
    }
  }

  async read(day: string): Promise<DailyNoteSnapshot> {
    // Opening the editor after a crash must also finish any pending transfer.
    const pending = await access(this.journalPath).then(() => true, error => {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      return false
    })
    if (pending) await this.mutate(async () => {})
    const markdown = await this.readMarkdown(day)
    return { markdown, revision: dailyNoteRevision(day, markdown) }
  }

  async listDays(): Promise<string[]> {
    try {
      const entries = await readdir(this.directory, { withFileTypes: true })
      return entries.filter(entry => entry.isFile() && entry.name.endsWith('.md'))
        .map(entry => entry.name.slice(0, -3)).filter(isNoteDay).sort().reverse()
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
  }

  async listPageKeys(): Promise<string[]> {
    const days = await this.listDays()
    try {
      await access(this.notePath(UNDATED_NOTE_DAY))
      return [UNDATED_NOTE_DAY, ...days]
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return days
      throw error
    }
  }

  async save(day: string, markdown: string, expectedRevision: string): Promise<DailyNoteSaveResult> {
    if (!isNotePageKey(day)) throw new Error('Invalid note date')
    if (typeof markdown !== 'string') throw new Error('Invalid note content')
    if (!isDailyNoteRevision(expectedRevision)) throw new Error('Invalid note revision')
    return this.mutate(async write => {
      const text = await this.readMarkdown(day)
      const current = { markdown: text, revision: dailyNoteRevision(day, text) }
      if (markdown === current.markdown) return { status: 'saved', revision: current.revision }
      if (current.revision !== expectedRevision) return { status: 'conflict', current }
      await write(day, markdown)
      return { status: 'saved', revision: dailyNoteRevision(day, markdown) }
    })
  }

  // Desktop, remote, and agent writes hold the same directory lock from read
  // through commit. A directory lock also covers rollover and task moves.
  mutate<T>(operation: (write: WriteDailyNote) => Promise<T>): Promise<T> {
    return withExclusiveFileLock(join(this.directory, '.daily-notes-write.lock'), async () => {
      const write: WriteDailyNote = (day, markdown) => atomicWriteFile(this.notePath(day), markdown, durableWrite)
      const pending = await readJson<EditJournal>(this.journalPath)
      if (pending) await this.finishEdit(pending, write)
      return operation(write)
    })
  }

  /** The destination is first in days. Publish the receipt only when every
   * page has landed. All other notebook writers recover an interrupted edit
   * before they can observe it as the base for another mutation. */
  edit<T>(request: DailyNoteEditRequest, days: string[] | ((saved: string[]) => string[]),
    update: (pages: DailyNotePages) => T): Promise<T> {
    return this.mutate(async write => {
      const receiptPath = this.receiptPath(request.id)
      const receipt = await readJson<EditReceipt>(receiptPath)
      if (receipt) {
        if (receipt.fingerprint !== request.fingerprint) throw new Error('Daily note request reused with different input')
        return receipt.result as T
      }
      if (await readJson(receiptPath + '.conflict')) throw new Error('Daily note edit conflicted with an external change. Read the affected notes again.')
      const keys = typeof days === 'function' ? days(await this.listDays()) : days
      const before: DailyNotePages = {}
      for (const day of new Set(keys)) before[day] = await this.readMarkdown(day)
      const pages = { ...before }
      const result = update(pages)
      const changes = Object.keys(before).filter(day => pages[day] !== before[day]).map(day => ({
        day, before: dailyNoteRevision(day, before[day]), markdown: pages[day]
      }))
      const journal = { ...request, result, changes }
      await atomicWriteFile(this.journalPath, JSON.stringify(journal), durableWrite)
      await this.finishEdit(journal, write)
      return result
    })
  }

  private get journalPath(): string { return join(this.directory, '.daily-notes-edit.json') }

  private receiptPath(id: string): string {
    if (!/^[a-f0-9]{64}$/.test(id)) throw new Error('Invalid daily note request id')
    return join(this.directory, '.agent-edits', id + '.json')
  }

  private async finishEdit(journal: EditJournal, write: WriteDailyNote): Promise<void> {
    const { id, fingerprint, result, changes } = journal
    const receiptPath = this.receiptPath(id)
    const committed = await readJson<EditReceipt>(receiptPath)
    if (committed) {
      if (committed.fingerprint !== fingerprint) throw new Error('Conflicting daily note edit receipt')
      await unlink(this.journalPath)
      return
    }
    for (const { day, before, markdown } of changes) {
      const current = await this.readMarkdown(day)
      if (current === markdown) continue
      if (dailyNoteRevision(day, current) !== before) {
        // Keep both the external edit and the intended transfer for recovery.
        const conflictPath = receiptPath + '.conflict'
        await atomicWriteFile(conflictPath, JSON.stringify(journal), durableWrite)
        await unlink(this.journalPath)
        throw new Error(`Daily note ${day} changed during the edit. Its contents were preserved. Read both dates before retrying.`)
      }
      await write(day, markdown)
    }
    await atomicWriteFile(receiptPath, JSON.stringify({ id, fingerprint, result }), durableWrite)
    await unlink(this.journalPath)
  }

  private notePath(day: string): string {
    if (!isNotePageKey(day)) throw new Error('Invalid note date; expected YYYY-MM-DD or inbox')
    return join(this.directory, `${day}.md`)
  }
}
