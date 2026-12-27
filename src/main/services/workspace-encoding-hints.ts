import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { WORKSPACE_TEXT_ENCODINGS, type WorkspaceTextEncoding } from '../../shared/workspace-file'

const limit = 2048

// Key by both the resolved path and the exact bytes. A replacement from another
// program must not inherit a forced decoder (especially after a binary change).
function revision(path: string, bytes: Buffer): string {
  return createHash('sha256').update(path).update('\0').update(bytes).digest('hex')
}

/** Local-only, bounded hints for ambiguous, BOM-less revisions. No filenames
 * or document contents are written to the profile or the workspace. */
export class WorkspaceEncodingHints {
  private entries = new Map<string, WorkspaceTextEncoding>()
  private queue: Promise<void>

  constructor(private readonly file?: string) {
    this.queue = file ? this.load(file) : Promise.resolve()
  }

  private async load(file: string): Promise<void> {
    try {
      const rows: unknown = JSON.parse(await readFile(file, 'utf8'))
      if (!Array.isArray(rows)) return
      for (const row of rows.slice(-limit)) {
        if (Array.isArray(row) && typeof row[0] === 'string' && /^[a-f0-9]{64}$/.test(row[0]) &&
            WORKSPACE_TEXT_ENCODINGS.includes(row[1])) this.entries.set(row[0], row[1])
      }
    } catch { /* First use or invalid cache: fall back to normal detection. */ }
  }

  async get(path: string, bytes: Buffer): Promise<WorkspaceTextEncoding | undefined> {
    await this.queue
    return this.entries.size ? this.entries.get(revision(path, bytes)) : undefined
  }

  remember(path: string, bytes: Buffer, encoding?: WorkspaceTextEncoding): Promise<void> {
    const update = this.queue.then(async () => {
      if (!encoding && !this.entries.size) return
      const key = revision(path, bytes)
      if (this.entries.get(key) === encoding) return
      const next = new Map(this.entries)
      next.delete(key)
      if (encoding) next.set(key, encoding)
      if (next.size > limit) next.delete(next.keys().next().value!)
      if (this.file) {
        await mkdir(dirname(this.file), { recursive: true })
        const temp = `${this.file}.${randomUUID()}.tmp`
        try {
          await writeFile(temp, JSON.stringify([...next]), { mode: 0o600, flag: 'wx' })
          await rename(temp, this.file)
        } catch (error) {
          await unlink(temp).catch(() => undefined)
          throw error
        }
      }
      this.entries = next
    })
    this.queue = update.catch(() => undefined)
    return update
  }
}

export const sessionEncodingHints = new WorkspaceEncodingHints()
