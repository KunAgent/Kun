import { useChatStore } from '../../store/chat-store'
import { activeComposerDraft } from '../../store/composer-draft-store'
import { updateDraftField } from '../../store/composer-drafts'
import type { ComposerAttachmentScope } from '../workbench-composer-attachments'
import type { UseWorkbenchComposerSubmitControllerParams } from './workbench-composer-submit-types'

type Composer = Pick<UseWorkbenchComposerSubmitControllerParams,
  'route' | 'activeThreadId' | 'input' | 'setInput' | 'composerAttachments' | 'composerFileReferences' |
  'clearComposerAttachments' | 'clearComposerFileReferences' | 'restoreComposerAttachments' | 'restoreComposerFileReferences'>

/** Capture before any async preparation. The store follows a blank composer to its first real thread. */
export function captureChatComposer(composer: Composer, scope: ComposerAttachmentScope) {
  const owner = activeComposerDraft()
  const initial = owner.getState()
  const text = composer.input ?? initial.text
  const { route, activeThreadId, composerAttachments, composerFileReferences } = composer
  const startedInThread = useChatStore.getState().activeThreadId === activeThreadId
  let consumed = false

  function submissionGuard(): boolean {
    if (!startedInThread || useChatStore.getState().route !== route || activeComposerDraft() !== owner) return false
    // Don't clear newer edits while waiting for a file read or a confirmation dialog.
    const current = owner.getState()
    return consumed || (current.text === initial.text && current.attachments[scope] === initial.attachments[scope] &&
      (route !== 'chat' || current.fileReferences === initial.fileReferences))
  }

  function consumeComposer(): void {
    if (consumed || !submissionGuard()) return
    consumed = true
    composer.setInput('')
    composer.clearComposerAttachments(scope)
    if (route === 'chat') composer.clearComposerFileReferences()
  }

  function restoreComposer(): void {
    if (!consumed) return
    consumed = false
    const restore = (current: string): string => {
      if (!text || current === text || current.startsWith(`${text}\n\n`)) return current
      return current ? `${text}\n\n${current}` : text
    }
    // Attachment and file callbacks already bind to the store that rendered them.
    // The command setter follows the selection, so never use it for an inactive owner.
    if (activeComposerDraft() === owner) composer.setInput(restore)
    else updateDraftField(owner, 'text', restore)
    if (composerAttachments.length) void composer.restoreComposerAttachments(composerAttachments, scope)
    if (route === 'chat' && composerFileReferences.length) composer.restoreComposerFileReferences(composerFileReferences)
  }

  return { text, submissionGuard, consumeComposer, restoreComposer }
}
