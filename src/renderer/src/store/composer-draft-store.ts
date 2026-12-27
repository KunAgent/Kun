import { useCallback, type SetStateAction } from 'react'
import { useStore } from 'zustand'
import { useChatStore } from './chat-store'
import { useWriteWorkspaceStore } from '../write/write-workspace-store'
import {
  composerDraftFor, composerDraftKey, updateDraftField,
  type ComposerDraft, type ComposerDraftState
} from './composer-drafts'

// Resolve at event time for commands (prefill, slash menu, queued edits). A
// rendered input or asynchronous action instead captures its draft below.
export function activeComposerDraft(): ComposerDraft {
  return composerDraftFor(composerDraftKey(useChatStore.getState(), useWriteWorkspaceStore.getState().workspaceRoot))
}

export function setComposerDraft(update: SetStateAction<string>): void {
  updateDraftField(activeComposerDraft(), 'text', update)
}

export function readComposerDraft(): string {
  return activeComposerDraft().getState().text
}

export function useActiveComposerDraft(): ComposerDraft {
  const writeRoot = useWriteWorkspaceStore((state) => state.workspaceRoot)
  return composerDraftFor(useChatStore((state) => composerDraftKey(state, writeRoot)))
}

export function useDraftSetter<K extends keyof ComposerDraftState>(draft: ComposerDraft, field: K) {
  return useCallback((update: SetStateAction<ComposerDraftState[K]>) => {
    updateDraftField(draft, field, update)
  }, [draft, field])
}

export function useDraftField<K extends keyof ComposerDraftState>(draft: ComposerDraft, field: K) {
  const value = useStore(draft, (state) => state[field])
  return [value, useDraftSetter(draft, field)] as const
}

// Keep the shell subscribed only to the derived flags it needs, not keystrokes.
export function useComposerDraftStore<T>(selector: (state: ComposerDraftState) => T): T {
  return useStore(useActiveComposerDraft(), selector)
}

export function useComposerDraftText(): string {
  return useComposerDraftStore((state) => state.text)
}

export function useComposerDraftStarted(): boolean {
  return useComposerDraftStore((state) => state.text.trim().length > 0)
}
