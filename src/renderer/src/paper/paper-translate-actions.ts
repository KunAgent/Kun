import { useWriteWorkspaceStore } from '../write/write-workspace-store'
import { nextPaperMarkId, usePaperMarksStore } from './paper-marks-store'
import type { PaperRect } from '@shared/paper/paper-marks-types'
import type { PaperTranslateTextResult } from '@shared/paper/paper-library-types'

export const PAPER_SELECTION_LIMIT = 2000

/** Previewing a search hit or a loose PDF must never create marks in the open paper. */
export async function translatePaperText(text: string): Promise<PaperTranslateTextResult> {
  const translate = useWriteWorkspaceStore.getState().paperMode.translate
  try {
    return await window.kunGui.paperTranslateSelection({
      text,
      targetLanguage: translate.targetLanguage,
      providerId: translate.inheritModel ? undefined : translate.providerId || undefined,
      model: translate.inheritModel ? undefined : translate.model || undefined
    })
  } catch (error) {
    return { ok: false, code: 'io', message: String(error) }
  }
}

/**
 * Translation actions: selection → translate card (saved as a
 * `marks/<id>.json` translate mark), document → chunked `<slug>-译文.md` job
 * surfaced through `paper:progress` events.
 */

export type PaperTranslateSelectionResult =
  | { ok: true; markId: string; translation: string }
  | { ok: false; code?: string; message: string }

export async function translatePaperSelection(input: {
  workspaceRoot?: string
  unitDir: string
  page: number
  rects: PaperRect[]
  text: string
  signal?: AbortSignal
}): Promise<PaperTranslateSelectionResult> {
  const translate = useWriteWorkspaceStore.getState().paperMode.translate
  const owner = usePaperMarksStore.getState()
  const root = input.workspaceRoot ?? owner.workspaceRoot
  const stillCurrent = (): boolean => !input.signal?.aborted && usePaperMarksStore.getState().workspaceRoot === root &&
    usePaperMarksStore.getState().unitDir === input.unitDir
  if (!stillCurrent()) return { ok: false, code: 'source-changed', message: 'The open paper has changed.' }
  const result = await translatePaperText(input.text)
  if (!result.ok) return { ok: false, code: result.code, message: result.message }
  if (!stillCurrent()) return { ok: false, code: 'source-changed', message: 'The open paper has changed.' }
  const markId = nextPaperMarkId()
  // Register a translate card locally; the marks-write IPC persists cards
  // alongside annotations (per-id files under marks/).
  usePaperMarksStore.setState((s) => ({
    dirty: true,
    cards: {
      ...s.cards,
      [markId]: {
        id: markId,
        kind: 'translate',
        page: input.page,
        rects: input.rects,
        quote: input.text.slice(0, 8000),
        translation: result.translation,
        targetLanguage: translate.targetLanguage,
        model: result.model,
        createdAt: new Date().toISOString()
      }
    }
  }))
  return { ok: true, markId, translation: result.translation }
}

export async function translatePaperDocument(input: {
  workspaceRoot: string
  unitDir: string
  requestId: string
}): Promise<{ ok: true; outputPath: string } | { ok: false; code?: string; message: string }> {
  const state = useWriteWorkspaceStore.getState()
  const translate = state.paperMode.translate
  if (typeof window.kunGui?.paperTranslateDocument !== 'function') {
    return { ok: false, message: 'Translation bridge unavailable.' }
  }
  const result = await window.kunGui.paperTranslateDocument({
    workspaceRoot: input.workspaceRoot,
    unitDir: input.unitDir,
    targetLanguage: translate.targetLanguage,
    providerId: translate.inheritModel ? undefined : translate.providerId || undefined,
    model: translate.inheritModel ? undefined : translate.model || undefined,
    requestId: input.requestId
  })
  if (!result.ok) return { ok: false, code: result.code, message: result.message }
  return { ok: true, outputPath: result.outputPath }
}
