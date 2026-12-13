import { WRITE_DOCUMENT_PANEL_IDS, type WriteRightPanelId } from '../../write/write-right-panel-state'

export type WriteRailBadge = { count: number; tone: 'accent' | 'neutral' }

export type WriteRailItem = {
  id: WriteRightPanelId
  group: 'primary' | 'secondary'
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
  const primary = (id: WriteRightPanelId, count: number, tone: WriteRailBadge['tone']): WriteRailItem => ({
    id, group: 'primary', ...(count > 0 ? { badge: { count, tone } } : {})
  })
  const items: WriteRailItem[] = [
    { id: 'assistant', group: 'primary', ...(assistantRunning ? { running: true } : {}) },
    primary('papers', paperCount, 'neutral'),
    { id: 'artifacts', group: 'primary' },
    primary('todos', todoCount, 'accent'),
    { id: 'notes', group: 'primary' },
    { id: 'outline', group: 'primary' },
    primary('review', reviewCount, 'accent'),
    primary('references', referenceCount, 'neutral'),
    { id: 'mcpSkills', group: 'secondary' },
    { id: 'usage', group: 'secondary' }
  ]
  return documentTools ? items : items.filter((item) => !WRITE_DOCUMENT_PANEL_IDS.has(item.id))
}

export function formatWriteRailBadge(count: number): string {
  return count > 99 ? '99+' : String(count)
}
