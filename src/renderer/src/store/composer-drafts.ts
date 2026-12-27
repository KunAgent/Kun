import { createStore } from 'zustand/vanilla'
import type { SetStateAction } from 'react'
import { createEmptyComposerAttachmentsByScope } from '../components/workbench-composer-attachments'
import type { ComposerFileReference } from '../lib/composer-file-references'
import type { ChatState } from './chat-store-types'

type DraftOwner = Pick<ChatState, 'activeThreadId' | 'workspaceRoot' | 'route' | 'adeDraftOpen' | 'activeClawChannelId'>

export function composerDraftKey(state: DraftOwner, writeRoot?: string): string {
  if (state.activeThreadId) return `thread:${state.activeThreadId}`
  if (state.route === 'write') return `blank:write:${writeRoot || state.workspaceRoot}`
  if (state.route === 'claw') return `claw:${state.activeClawChannelId}`
  const surface = state.adeDraftOpen ? 'ade' : state.route
  return `blank:${surface}:${state.workspaceRoot}`
}

function createDraft() {
  return createStore(() => ({
    text: '',
    // An ACP selection has no quoted text, but is not an empty landing page.
    nativeHistorySelected: false,
    attachments: createEmptyComposerAttachmentsByScope(),
    fileReferences: [] as ComposerFileReference[],
    uploadBusy: false,
    uploadError: null as string | null
  }))
}

export type ComposerDraft = ReturnType<typeof createDraft>
export type ComposerDraftState = ReturnType<ComposerDraft['getState']>

// Renderer memory only. A callback retains its own store across awaits, even if
// the user switches conversations or the blank page gets its first thread id.
const drafts = new Map<string, ComposerDraft>()

export function composerDraftFor(key: string): ComposerDraft {
  let draft = drafts.get(key)
  if (!draft) {
    draft = createDraft()
    drafts.set(key, draft)
  }
  return draft
}

export function updateDraftField<K extends keyof ComposerDraftState>(
  draft: ComposerDraft, field: K, update: SetStateAction<ComposerDraftState[K]>
): void {
  draft.setState((state) => {
    const value = typeof update === 'function' ? update(state[field]) : update
    return value === state[field] ? state : { ...state, [field]: value }
  })
}

// Unsent work makes a conversation ineligible for empty-thread reuse, even
// when the runtime has never seen a turn. Looking it up must not create a draft.
export function threadHasComposerDraft(threadId: string): boolean {
  const draft = drafts.get(`thread:${threadId}`)?.getState()
  return Boolean(draft && (draft.nativeHistorySelected || draft.text || draft.uploadBusy || draft.fileReferences.length ||
    Object.values(draft.attachments).some((items) => items.length)))
}

/** Only creation may claim a blank page, never ordinary sidebar selection. */
export function adoptBlankComposerDraft(state: DraftOwner, threadId: string, writeRoot?: string): void {
  if (state.activeThreadId) return
  if (writeRoot ? state.route !== 'write' : state.route !== 'chat' && state.route !== 'ade') return
  const key = composerDraftKey(state, writeRoot)
  const draft = drafts.get(key)
  if (!draft || threadHasComposerDraft(threadId)) return
  drafts.delete(key)
  drafts.set(`thread:${threadId}`, draft)
}

export function forgetThreadComposerDraft(threadId: string): void {
  drafts.delete(`thread:${threadId}`)
}
