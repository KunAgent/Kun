import { create } from 'zustand'
import { subscribeKnowledgeSourceNavigation, type KnowledgeSourceNavigationLocation } from '../lib/knowledge-source-navigation'
import type { WriteDocumentContext } from './write-document-context'

export type AnswerUndo = () => boolean
export type TextLocation = Extract<KnowledgeSourceNavigationLocation, { kind: 'text' }>
export type AnswerEditor = WriteDocumentContext & {
  editable: boolean
  reveal: (location: TextLocation) => void
  append: (markdown: string, baseline: string) => AnswerUndo | null
}

// The editor, not the timeline, owns the transaction and its undo boundary.
// Release by identity: group focus changes can publish before the old cleanup.
export const useAnswerEditor = create<AnswerEditor | null>(() => null)
export function publishAnswerEditor(editor: AnswerEditor): () => void {
  useAnswerEditor.setState(editor, true)
  const unsubscribe = subscribeKnowledgeSourceNavigation(editor.filePath, (location) => {
    if (location.kind !== 'text' || editor !== useAnswerEditor.getState()) return false
    editor.reveal(location)
    return true
  })
  return () => {
    unsubscribe()
    if (editor === useAnswerEditor.getState()) useAnswerEditor.setState(null, true)
  }
}

export function revealSourceElement(node: HTMLElement, alsoHighlight: HTMLElement[] = []): void {
  node.dispatchEvent(new Event('work-source-jump', { bubbles: true }))
  node.scrollIntoView?.({ block: 'center', behavior: 'instant' })
  const blocks = [node, ...alsoHighlight]
  blocks.forEach((block) => block.classList.add('write-outline-flash'))
  window.setTimeout(() => blocks.forEach((block) => block.classList.remove('write-outline-flash')), 1800)
}
