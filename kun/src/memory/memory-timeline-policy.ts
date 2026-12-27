// Shared with the renderer. Keep this module independent of filesystem and store code.
export function allowsTimelineConsolidation(record: { type?: unknown; consolidation?: unknown }) {
  const evidence = record.consolidation
  // Distillation also attaches evidence to a single fact. A memory-derived summary is not one.
  return evidence === undefined || (record.type === 'fact' && !!evidence && typeof evidence === 'object' &&
    'sourceMemoryIds' in evidence && Array.isArray(evidence.sourceMemoryIds) && evidence.sourceMemoryIds.length === 0)
}

// The strict v1 proposal contract requires both reason and change. This reserved pair is
// a response-only placeholder, never a replacement for the stored change or its receipt.
export const hiddenProposal = {
  reason: 'kun:memory-timeline:forgotten', change: { kind: 'set', content: '[unavailable]' }
} as const

export function isHiddenProposal(item: { reason: string; change: { kind: string; content?: string } }) {
  return item.reason === hiddenProposal.reason && item.change.kind === hiddenProposal.change.kind &&
    item.change.content === hiddenProposal.change.content
}
