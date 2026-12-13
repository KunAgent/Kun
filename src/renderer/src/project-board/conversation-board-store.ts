import { create } from 'zustand'
import { projectBoardApi, ProjectBoardApiError } from './project-board-api'
import type { ProjectBoardSnapshot } from './project-board-types'

export type ConversationBoardScope = { workspace: string; threadId: string }
type Write = (input: ConversationBoardScope & { expectedRevision: number }) => Promise<ProjectBoardSnapshot>

type State = {
  scope: ConversationBoardScope | null
  snapshot: ProjectBoardSnapshot | null
  loading: boolean
  saving: boolean
  error: string | null
  load: (scope: ConversationBoardScope, force?: boolean) => Promise<void>
  change: (scope: ConversationBoardScope, write: Write) => Promise<boolean>
}

export function sameConversation(left: ConversationBoardScope | null, right: ConversationBoardScope): boolean {
  return left?.workspace === right.workspace && left.threadId === right.threadId
}

async function collect(scope: ConversationBoardScope, first: ProjectBoardSnapshot, current: () => boolean) {
  const cards = new Map(first.cards.filter(c => c.source.threadId === scope.threadId && !c.archived).map(c => [c.id, c]))
  const cursors = new Set<string>()
  let page = first
  while (page.truncated && current()) {
    if (!page.nextCursor || cursors.has(page.nextCursor)) throw new Error('Invalid conversation board cursor')
    cursors.add(page.nextCursor)
    page = await projectBoardApi.snapshot(scope.workspace, { threadId: scope.threadId, cursor: page.nextCursor })
    if (page.revision !== first.revision) throw new Error('The board changed during loading. Please refresh.')
    for (const card of page.cards) if (card.source.threadId === scope.threadId && !card.archived) cards.set(card.id, card)
  }
  return { ...first, cards: [...cards.values()], truncated: false, nextCursor: undefined }
}

// Keep only the currently viewed conversation. A late read/write from A must not publish into B, even after A → B → A.
let generation = 0
export const useConversationBoard = create<State>((set, get) => ({
  scope: null, snapshot: null, loading: false, saving: false, error: null,
  async load(scope, force = false) {
    if (!scope.threadId || !scope.workspace) return
    const previous = get()
    const same = sameConversation(previous.scope, scope)
    if (same && (previous.loading || previous.saving || (!force && previous.snapshot))) return
    const token = ++generation
    const current = () => generation === token
    set({ scope, loading: true, ...(same ? {} : { snapshot: null, saving: false, error: null }) })
    try {
      const first = await projectBoardApi.snapshot(scope.workspace, { threadId: scope.threadId })
      const snapshot = await collect(scope, first, current)
      if (current()) set({ snapshot, loading: false, error: null })
    } catch (cause) {
      if (current()) set({ error: cause instanceof Error ? cause.message : String(cause), loading: false })
    }
  },
  async change(scope, write) {
    const previous = get()
    if (!sameConversation(previous.scope, scope) || !previous.snapshot || previous.snapshot.warning || previous.saving) return false
    const token = ++generation
    const current = () => generation === token
    set({ saving: true, loading: false, error: null })
    try {
      const first = await write({ ...scope, expectedRevision: previous.snapshot.revision })
      if (!current()) return false
      // Once the write is acknowledged, never invite a duplicate submission because a subsequent page failed.
      set({ snapshot: { ...first, cards: first.cards.filter(c => c.source.threadId === scope.threadId && !c.archived) }, saving: false })
      if (first.truncated) await get().load(scope, true)
      return current() || sameConversation(get().scope, scope)
    } catch (cause) {
      if (!current()) return false
      if (cause instanceof ProjectBoardApiError && cause.status === 409 && cause.snapshot) {
        const latest = cause.snapshot
        set({ snapshot: { ...latest, cards: latest.cards.filter(c => c.source.threadId === scope.threadId && !c.archived) } })
      }
      set({ error: cause instanceof Error ? cause.message : String(cause), saving: false })
      return false
    }
  }
}))
