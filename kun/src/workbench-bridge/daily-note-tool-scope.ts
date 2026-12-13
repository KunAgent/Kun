import { dirname } from 'node:path'
import { DailyNoteFiles, accountNoteRevision, dailyNoteRevision, type DailyNotePages } from '../adapters/file/daily-note-files.js'
import { LOOK_AROUND_REFUSAL_MESSAGE } from '../agents/agent-look-around.js'
import { isDesktopDailyNotesTurn } from '../loop/room-turn-policy.js'
import type { DailyNoteSnapshot } from '../contracts/daily-notes.js'
import { DEFAULT_SANDBOX_MODE } from '../contracts/policy.js'
import type { ThreadStore } from '../ports/thread-store.js'
import type { ToolHostContext } from '../ports/tool-host.js'
import { interactionFingerprint } from '../rooms/room-interaction-store.js'
import { workbenchBridgeBinding } from './bridge.js'
import { advertiseWorkbenchTool, workbenchToolScope } from './tool-scope.js'

export interface DailyNoteToolNotebook {
  listDays(): Promise<string[]>
  read(day: string): Promise<DailyNoteSnapshot>
  revision(day: string, markdown: string): string
  edit<T>(days: string[] | ((saved: string[]) => string[]), update: (pages: DailyNotePages) => T): Promise<T>
}

export function advertiseDailyNoteTool(context: ToolHostContext, write: boolean): boolean {
  const sandbox = context.sandboxMode ?? DEFAULT_SANDBOX_MODE
  return (context.roomStepKind ? advertiseWorkbenchTool(context) : context.guiDailyNotes === true) &&
    (!write || (context.threadMode !== 'plan' && !context.guiPlan &&
      (sandbox === 'workspace-write' || sandbox === 'danger-full-access')))
}

export async function withDailyNoteNotebook<T>(threads: ThreadStore, context: ToolHostContext,
  name: string, args: unknown, write: boolean, run: (notes: DailyNoteToolNotebook) => Promise<T>): Promise<T> {
  let bridge = workbenchBridgeBinding(threads)
  let roots: readonly string[] | undefined
  if (context.roomStepKind) {
    const scope = await workbenchToolScope(threads, context, { needsToolCall: write })
    if (scope.lookAround && write) throw new Error(LOOK_AROUND_REFUSAL_MESSAGE)
    const { code, work } = scope.agent.policy
    if (code === 'off' && (work === 'off' || (write && work === 'read'))) throw new Error('Workbench access is turned off for this Agent')
    roots = scope.agent.allowedRoots
    bridge = scope.bridge
  } else {
    const thread = await (threads.getMetadata?.(context.threadId) ?? threads.get(context.threadId))
    if (!thread || !isDesktopDailyNotesTurn(context, thread)) throw new Error('Active desktop conversation required')
  }
  if (!advertiseDailyNoteTool(context, write)) throw new Error('Daily note operation unavailable for this turn')
  if (write && !context.activeToolCallId) throw new Error('Daily note tool call identity unavailable')
  const target = await bridge?.directory.dailyNotesTarget(roots)
  if (!target) throw new Error(roots ? 'Repository-restricted Agents cannot access personal daily notes' : 'Open the daily notebook in Kun first')
  const request = {
    id: interactionFingerprint([context.threadId, context.turnId, name, context.activeToolCallId]),
    fingerprint: interactionFingerprint(args)
  }
  const files = new DailyNoteFiles(target.directory)
  const revision = (day: string, md: string) => target.owner ? accountNoteRevision(target.owner, day, md) : dailyNoteRevision(day, md)
  return run({
    listDays: () => files.listDays(), read: async day => {
      const markdown = await files.readMarkdown(day)
      return { markdown, revision: revision(day, markdown) }
    }, revision,
    edit: async (days, update) => {
      if (!write) throw new Error('Read-only daily note tool')
      const apply = (pages: DailyNotePages) => {
        context.abortSignal.throwIfAborted()
        return update(pages)
      }
      if (!target.owner) return files.edit(request, days, apply)
      const { AccountNotebook } = await import('../adapters/file/account-notes/account-notebook.js')
      const book = new AccountNotebook(dirname(target.directory), target.owner)
      try {
        return await book.edit(request, pages => {
          const keys = typeof days === 'function' ? days(Object.keys(pages).sort().reverse()) : days
          const selected = Object.fromEntries(keys.map(day => [day, pages[day] ?? '']))
          const result = apply(selected)
          Object.assign(pages, selected)
          return result
        })
      } finally {
        await book.store.close()
      }
    }
  })
}
