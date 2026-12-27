import { SquareTerminal } from 'lucide-react'
import type { NormalizedThread } from '../../agent/types'
import type { RecentProjectSession } from '../../history-reference/use-recent-project-history'
import { threadDisplayUpdatedAtMs } from '../../lib/empty-thread-activation'
import { SidebarTreeRow } from '../sidebar/SidebarPrimitives'
import type { ListExitController, ListExitEntry } from '../sidebar/use-list-exit-motion'
import { sidebarThreadActivity, type SidebarThreadActivityContext } from './sidebar-project-selectors'

export type ProjectRow = NormalizedThread | RecentProjectSession

/** Weave summaries into the existing ordering without making them draggable or changing Kun thread order. */
export function withProjectHistory(
  threads: NormalizedThread[], history: RecentProjectSession[], context: SidebarThreadActivityContext
): ProjectRow[] {
  if (!history.length) return threads
  const rows: ProjectRow[] = []
  let next = 0
  for (const thread of threads) {
    if (next < history.length && !thread.pinned && sidebarThreadActivity(thread, context) === 'read') {
      const time = threadDisplayUpdatedAtMs(thread)
      while (next < history.length && history[next]!.updatedAtMs > time) rows.push(history[next++]!)
    }
    rows.push(thread)
  }
  return rows.concat(history.slice(next))
}

/** Local summaries must not be retained by the deletion/exit animation registry. */
export function projectRowsWithExits(
  rows: ProjectRow[], exits: ListExitController<NormalizedThread>, scope: string
): ListExitEntry<ProjectRow>[] {
  const threads = rows.filter((row): row is NormalizedThread => !('session' in row))
  const result: ListExitEntry<ProjectRow>[] = exits.merge(scope, threads)
  if (threads.length !== rows.length) {
    rows.forEach((row, index) => {
      if ('session' in row) result.splice(index, 0, { item: row, exiting: false })
    })
  }
  return result
}

export function SidebarProjectHistoryRow({ row, readOnlyLabel, active, onOpen }: {
  row: RecentProjectSession; readOnlyLabel: string; active: boolean; onOpen: () => void
}) {
  const title = row.session.title || row.session.sessionId
  const description = `${title} · ${row.label} · ${readOnlyLabel}`
  return (
    <SidebarTreeRow className="min-h-[34px]" buttonClassName="sidebar-project-thread items-center py-1.5 pr-3"
      active={active} ariaLabel={description} title={description} onClick={onOpen}>
      <span className="sidebar-project-leading shrink-0"><SquareTerminal className="h-3.5 w-3.5" aria-hidden /></span>
      <span className="ds-type-ui min-w-0 flex-1 truncate">{title}</span>
      <span className="ml-1.5 max-w-[38%] truncate text-[11px] text-ds-faint">{row.label}</span>
    </SidebarTreeRow>
  )
}
