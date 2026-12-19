import { randomUUID } from 'node:crypto'
import { parseDailyNoteTasks } from '../../../kun/src/contracts/daily-notes-markdown'
import {
  dailyNoteTaskIdChange,
  readDailyNoteTaskId,
  type DailyNotesOrganizationMutationResult
} from '../../shared/daily-notes-organization'
import {
  dailyNotesOrganizationAdoptTaskRequestSchema,
  dailyNotesOrganizationMutateRequestSchema,
  dailyNotesOrganizationReadRequestSchema,
  type DailyNotesOrganizationMutateResult,
  type DailyNotesOrganizationReadResult,
  type DailyNotesTaskAdoptionResult
} from '../../shared/daily-notes-organization-ipc'
import {
  DAILY_NOTES_CHANNELS as channels,
  isNotePageKey,
  type DailyNoteSnapshot
} from '../../shared/daily-notes'
import { DailyNotesOrganizationStore } from './organization-store'

/**
 * Main-process handlers for the local Daily Notes classification.
 *
 * Trust, notebook identity and the notes directory all come from the caller's
 * injected surface, never from the renderer:
 * - `requireSurface` rejects frames that are not the quick-note window or the
 *   workbench main frame (the note IPC's existing helpers).
 * - `verifyScope` is the account layer's notebook check; it throws
 *   `ACCOUNT_CHANGED` when the renderer's scope is stale.
 * - `notebook()` resolves the *active* notebook once, so a client cannot
 *   choose a directory and a switch always writes the older notebook's own
 *   files.
 *
 * Every handler re-checks the identity after each await, before it returns
 * Markdown, a revision, an assigned id or a conflict snapshot: a reply that
 * describes a notebook which is no longer active is never rendered, and a
 * committed change is never announced to a surface that has moved on.
 *
 * Reads and mutations are compare-and-swap on the sidecar revision. The only
 * note write is the explicit id adoption, which goes through the shared parser
 * and the revision-checked note writer.
 */

export type DailyNotesOrganizationSaveResult =
  | { status: 'saved'; revision: string; markdown?: string }
  | { status: 'conflict'; current: DailyNoteSnapshot }

export type DailyNotesOrganizationNotes = {
  read(day: string): Promise<DailyNoteSnapshot>
  save(
    day: string,
    markdown: string,
    expectedRevision: string
  ): Promise<DailyNotesOrganizationSaveResult>
}

export type DailyNotesOrganizationNotebook = {
  /** Notes directory of the notebook this call resolved. */
  directory: string
  /** Reader/writer for the same notebook, captured before any write. */
  notes: DailyNotesOrganizationNotes
  /**
   * The notebook's file lock, when the surface has one. Account removal takes
   * the same lock before it deletes the directory, so a sidecar write inside
   * the lock cannot recreate a notebook that was just removed.
   */
  runExclusive?<T>(run: () => Promise<T>): Promise<T>
}

export type DailyNotesOrganizationSurface = {
  /** Throws unless the IPC frame is a trusted Daily Notes surface. */
  requireSurface(event: unknown): void
  /** Throws ACCOUNT_CHANGED unless `scope` is still the active notebook. */
  verifyScope(scope: string): void
  /** The active notebook for this call, decided by the main process. */
  notebook(): DailyNotesOrganizationNotebook
  /** Refresh hint for trusted surfaces after a committed change. */
  notifyChanged(scope: string): void
}

/** Minimal structural view of `ipcMain`, so handlers stay testable. */
export type DailyNotesIpcRegistrar = {
  handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): void
}

type Options = {
  surface: DailyNotesOrganizationSurface
  /** Stable id source for adopted legacy tasks; tests inject a deterministic one. */
  createTaskId?: () => string
}

const MAX_CACHED_STORES = 4

export function registerDailyNotesOrganizationIpc(
  registrar: DailyNotesIpcRegistrar,
  options: Options
): void {
  const { surface } = options
  const createTaskId = options.createTaskId ?? randomUUID
  const stores = new Map<string, DailyNotesOrganizationStore>()

  const storeFor = (directory: string): DailyNotesOrganizationStore => {
    const existing = stores.get(directory)
    if (existing) {
      stores.delete(directory)
      stores.set(directory, existing)
      return existing
    }
    const store = new DailyNotesOrganizationStore(directory)
    stores.set(directory, store)
    if (stores.size > MAX_CACHED_STORES) stores.delete(stores.keys().next().value!)
    return store
  }

  const isCurrent = (scope: string): boolean => {
    try {
      surface.verifyScope(scope)
      return true
    } catch {
      return false
    }
  }

  registrar.handle(
    channels.organizationRead,
    async (event, input): Promise<DailyNotesOrganizationReadResult> => {
      surface.requireSurface(event)
      const parsed = dailyNotesOrganizationReadRequestSchema.safeParse(input)
      if (!parsed.success) throw new Error('Invalid organization request')
      const { scope } = parsed.data
      surface.verifyScope(scope)
      const notebook = surface.notebook()
      const snapshot = await storeFor(notebook.directory).read()
      if (!isCurrent(scope)) return { status: 'stale-identity' }
      return { status: 'ok', scope, snapshot }
    }
  )

  registrar.handle(
    channels.organizationMutate,
    async (event, input): Promise<DailyNotesOrganizationMutateResult> => {
      surface.requireSurface(event)
      const parsed = dailyNotesOrganizationMutateRequestSchema.safeParse(input)
      if (!parsed.success) throw new Error('Invalid organization request')
      const { scope, expectedRevision, mutation } = parsed.data
      surface.verifyScope(scope)
      const notebook = surface.notebook()
      const commit = async (): Promise<DailyNotesOrganizationMutationResult | 'stale-identity'> => {
        // Re-check inside the notebook's file lock. Account removal bumps the
        // identity before it deletes the directory, and it waits on the same
        // lock, so this write either lands before the removal is deleted with
        // it, or stops here instead of writing a sidecar into it.
        if (!isCurrent(scope)) return 'stale-identity'
        return storeFor(notebook.directory).mutate(expectedRevision, mutation)
      }
      // Refuse before taking the lock as well: acquiring it creates the
      // notebook directory, so a notebook that is already gone must not reach
      // the lock at all.
      if (!isCurrent(scope)) return { status: 'stale-identity' }
      const result = notebook.runExclusive ? await notebook.runExclusive(commit) : await commit()
      if (result === 'stale-identity') return { status: 'stale-identity' }
      // A write that committed after the account changed still belongs to the
      // captured notebook, so it is safe; its snapshot is simply not published
      // to a renderer that has already moved on.
      if (!isCurrent(scope)) return { status: 'stale-identity' }
      if (result.status === 'rejected') return result
      if (result.status === 'saved' && result.changed) surface.notifyChanged(scope)
      return { ...result, scope }
    }
  )

  registrar.handle(
    channels.organizationAdoptTask,
    async (event, input): Promise<DailyNotesTaskAdoptionResult> => {
      surface.requireSurface(event)
      const parsed = dailyNotesOrganizationAdoptTaskRequestSchema.safeParse(input)
      if (!parsed.success) throw new Error('Invalid organization request')
      const { scope, day, expectedRevision, task } = parsed.data
      if (!isNotePageKey(day)) throw new Error('Invalid note day')
      surface.verifyScope(scope)
      const notes = surface.notebook().notes
      const snapshot = await notes.read(day)
      // Nothing rendered from the old notebook leaves this call after a switch.
      if (!isCurrent(scope)) return { status: 'stale-identity' }
      if (snapshot.revision !== expectedRevision) {
        return { status: 'conflict', scope, current: snapshot }
      }

      const tasks = parseDailyNoteTasks(snapshot.markdown)
      const matches = tasks.filter(
        (candidate) =>
          candidate.line === task.line &&
          normalizeTaskText(candidate.text) === normalizeTaskText(task.text)
      )
      if (matches.length !== 1) return { status: 'stale-task', scope }
      const target = matches[0]!
      const existing = readDailyNoteTaskId(snapshot.markdown.slice(target.lineFrom, target.end))
      if (existing) {
        if (!isCurrent(scope)) return { status: 'stale-identity' }
        return {
          status: 'adopted',
          scope,
          taskId: existing,
          revision: snapshot.revision,
          markdown: snapshot.markdown,
          changed: false
        }
      }

      const taskId = createTaskId()
      const change = dailyNoteTaskIdChange(
        snapshot.markdown,
        { lineFrom: target.lineFrom, end: target.end, bodyFrom: target.bodyFrom },
        taskId
      )
      // `null` means the parser already saw an id; never write twice.
      if (!change) return { status: 'stale-task', scope }
      const markdown =
        snapshot.markdown.slice(0, change.from) + change.insert + snapshot.markdown.slice(change.to)
      // Re-check right before the write so a switch cannot interleave with the
      // revision that was just validated.
      if (!isCurrent(scope)) return { status: 'stale-identity' }
      const saved = await notes.save(day, markdown, expectedRevision)
      if (!isCurrent(scope)) return { status: 'stale-identity' }
      if (saved.status !== 'saved') return { status: 'conflict', scope, current: saved.current }
      // The real notebook writer returns the canonical text it stored; use it
      // so the renderer adopts exactly what is on disk.
      const savedMarkdown = typeof saved.markdown === 'string' ? saved.markdown : markdown
      const savedTask = parseDailyNoteTasks(savedMarkdown).find(
        (candidate) => candidate.line === target.line
      )
      const keptId = savedTask
        ? readDailyNoteTaskId(savedMarkdown.slice(savedTask.lineFrom, savedTask.end))
        : null
      if (keptId !== taskId) throw new Error('The saved note does not keep the adopted task id')
      surface.notifyChanged(scope)
      return {
        status: 'adopted',
        scope,
        taskId,
        revision: saved.revision,
        markdown: savedMarkdown,
        changed: true
      }
    }
  )
}

/**
 * Compare rendered text with the current parse without depending on which
 * parser build produced the render: both the identity marker and the literal
 * escape are presentation-only noise.
 */
function normalizeTaskText(text: string): string {
  return text
    .replace(/<!--kun:todo=[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}-->/g, '')
    .replace(/<!--kun:literal-->/g, '')
    .trim()
}
