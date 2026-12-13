import type { ProjectBoardCard } from './project-board-types'
import { compareProjectBoardCards } from './project-board-selectors'

export const conversationSections = ['attention', 'running', 'pending', 'completed'] as const
export type ConversationSection = typeof conversationSections[number]
export type ConversationBoardRow = {
  id: string
  plan: boolean
  title: string
  cards: ProjectBoardCard[]
  current?: ProjectBoardCard
  done: number
}

/** Group by the durable plan identity before searching: matching a step must not change its plan's progress. */
export function conversationBoardRows(cards: readonly ProjectBoardCard[], threadId: string, query: string) {
  const groups = new Map<string, ConversationBoardRow>()
  for (const card of cards) {
    if (!threadId || card.archived || card.source.threadId !== threadId) continue
    const plan = card.kind === 'thread_todo' && (card.source.planId || card.source.planRelativePath)
    const id = plan ? `plan:${plan}` : card.id
    const group = groups.get(id)
    if (group) group.cards.push(card)
    else groups.set(id, { id, plan: Boolean(plan), cards: [card], title: card.title, done: 0 })
  }
  const result: Record<ConversationSection, ConversationBoardRow[]> = { attention: [], running: [], pending: [], completed: [] }
  const term = query.trim().toLocaleLowerCase()
  for (const row of groups.values()) {
    const steps = row.cards
    const card = steps[0]!
    if (row.plan) {
      steps.sort((a, b) => (a.source.ordinal ?? Infinity) - (b.source.ordinal ?? Infinity) || a.id.localeCompare(b.id))
      const pathName = card.source.planRelativePath?.split(/[\\/]/).pop()?.replace(/\.md$/i, '')
      row.title = pathName || card.source.sectionTitle || card.source.planId || card.title
    }
    row.done = steps.filter(s => s.status === 'completed').length
    row.current = steps.find(s => s.status === 'in_progress')
    if (term && ![row.title, ...steps.flatMap(s => [s.title, s.description, s.source.sectionTitle, s.source.agentName,
      s.source.question, s.source.seq === undefined ? '' : `#${s.source.seq}`])].some(s => s?.toLocaleLowerCase().includes(term))) continue
    const phase: ConversationSection = !row.plan && card.source.waitingOnYou ? 'attention' :
      row.current || card.phase === 'needs_confirmation' ? 'running' : row.done === steps.length ? 'completed' : 'pending'
    result[phase].push(row)
  }
  for (const rows of Object.values(result)) rows.sort((a, b) => compareProjectBoardCards(a.current ?? a.cards[0]!, b.current ?? b.cards[0]!))
  return result
}
