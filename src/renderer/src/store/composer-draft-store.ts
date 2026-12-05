import { create } from 'zustand'

/**
 * The workbench composer draft is shared by every workbench route (chat,
 * design, write, papers, colab), so it lives outside any component: typing must
 * not re-render the workbench shell, only the surfaces that show the text.
 */
type ComposerDraftState = {
  text: string
}

export const useComposerDraftStore = create<ComposerDraftState>(() => ({ text: '' }))

type ComposerDraftUpdate = string | ((current: string) => string)

function resolveDraftUpdate(update: ComposerDraftUpdate, current: string): string {
  return typeof update === 'function' ? update(current) : update
}

/** Stable setter; matches `Dispatch<SetStateAction<string>>` for functional updates. */
export function setComposerDraft(update: ComposerDraftUpdate): void {
  useComposerDraftStore.setState((state) => {
    const next = resolveDraftUpdate(update, state.text)
    return next === state.text ? state : { text: next }
  })
}

/** Event-time read: callers never subscribe to keystrokes. */
export function readComposerDraft(): string {
  return useComposerDraftStore.getState().text
}

export function useComposerDraftText(): string {
  return useComposerDraftStore((state) => state.text)
}

export function useComposerDraftStarted(): boolean {
  return useComposerDraftStore((state) => state.text.trim().length > 0)
}
