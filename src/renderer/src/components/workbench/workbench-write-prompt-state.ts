import { useChatStore } from '../../store/chat-store'
import { activeComposerDraft } from '../../store/composer-draft-store'
import { updateDraftField, type ComposerDraft } from '../../store/composer-drafts'
import type { UseWorkbenchComposerSubmitControllerParams } from './workbench-composer-submit-types'

export function restoreWorkbenchWritePrompt(
  value: string,
  setInput: UseWorkbenchComposerSubmitControllerParams['setInput'],
  owner: ComposerDraft
): void {
  const restore = (current: string): string => {
    if (!value) return current
    if (!current) return value
    if (current === value || current.startsWith(`${value}\n\n`)) return current
    return `${value}\n\n${current}`
  }
  if (useChatStore.getState().route === 'write' && activeComposerDraft() === owner) setInput(restore)
  else updateDraftField(owner, 'text', restore)
}
