import { orcaAvailable } from '../../extensions/orca-available'
import { WRITE_DOCUMENT_PANEL_IDS, type WriteRightPanelId } from '../../write/write-right-panel-state'

export type WriteRailBadge = { count: number; tone: 'accent' | 'neutral' }

export type WriteRailItem = {
  id: WriteRightPanelId
  /** Space resources, tools of the open document, then shared tools. */
  group: 'primary' | 'document' | 'secondary'
  badge?: WriteRailBadge
  running?: boolean
}

/** Resource and daily tools are always available, even in an empty session. */
export function resolveWriteRailItems({
  reviewCount,
  referenceCount,
  assistantRunning,
  paperCount = 0,
  todoCount = 0,
  documentTools
}: {
  reviewCount: number
  referenceCount: number
  assistantRunning: boolean
  paperCount?: number
  todoCount?: number
  documentTools: boolean
}): WriteRailItem[] {
  const counted = (id: WriteRightPanelId, count: number, tone: WriteRailBadge['tone'], group: WriteRailItem['group'] = 'primary'): WriteRailItem => ({
    id, group, ...(count > 0 ? { badge: { count, tone } } : {})
  })
  const items: WriteRailItem[] = [
    { id: 'assistant', group: 'primary', ...(assistantRunning ? { running: true } : {}) },
    counted('papers', paperCount, 'neutral'),
    { id: 'artifacts', group: 'primary' },
    counted('todos', todoCount, 'accent'),
    { id: 'notes', group: 'primary' },
    { id: 'outline', group: 'document' },
    counted('review', reviewCount, 'accent', 'document'),
    counted('references', referenceCount, 'neutral', 'document'),
    { id: 'mcpSkills', group: 'secondary' },
    ...(orcaAvailable() ? [{ id: 'orca', group: 'secondary' } as const] : []),
    { id: 'usage', group: 'secondary' }
  ]
  return documentTools ? items : items.filter((item) => !WRITE_DOCUMENT_PANEL_IDS.has(item.id))
}

export function formatWriteRailBadge(count: number): string {
  return count > 99 ? '99+' : String(count)
}
