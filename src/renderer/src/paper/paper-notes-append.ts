import type { PaperHighlight } from '@shared/paper/paper-marks-types'
import i18n from '../i18n'
import { paperSpaceItemKey } from './paper-space-store'
import { editPaperNotesDraft, loadPaperNotesDraft, savePaperNotesDraft, usePaperNotesDraftStore } from './paper-notes-draft'

type NoteMark = Pick<PaperHighlight, 'id' | 'page' | 'quote'> & { label: string; comment?: string }

function cardMark(card: unknown): NoteMark[] {
  const item = card as { id?: string; kind?: string; page?: number; quote?: string; translation?: string; question?: string }
  if (!item?.id || !item.page || (item.kind !== 'translate' && item.kind !== 'ask')) return []
  return [{ id: item.id, page: item.page, quote: item.quote ?? '',
    label: i18n.t(item.kind === 'translate' ? 'common:paperSpaceTranslation' : 'common:writePaperReaderAsk'),
    comment: item.kind === 'translate' ? item.translation : item.question }]
}

/** One source of truth for the editor, selection excerpts and bulk export. Never write a legacy slug file. */
export async function appendPaperNotes(input: {
  workspaceRoot: string
  unitDir: string
  pdfFile?: string
  items: readonly PaperHighlight[]
  cards: Record<string, unknown>
}): Promise<{ ok: boolean; appended: number }> {
  const { workspaceRoot, unitDir, items, cards } = input
  const key = paperSpaceItemKey(workspaceRoot, unitDir)
  const getDraft = () => usePaperNotesDraftStore.getState().drafts[key]
  const failed = { ok: false, appended: 0 }
  const marks: NoteMark[] = [...items.map((mark) => ({ ...mark, label: mark.color })), ...Object.values(cards).flatMap(cardMark)]
  if (!marks.length) return { ok: true, appended: 0 }
  if (!getDraft() || getDraft().status === 'error') await loadPaperNotesDraft(workspaceRoot, unitDir)
  const draft = getDraft()
  if (!draft || draft.status !== 'ready' || draft.saving) return failed
  const pdf = input.pdfFile?.replaceAll('\\', '/').split('/').map(encodeURIComponent).join('/')
  const existing = draft.text
  const anchors = new Set<string>()
  const blocks: string[] = []
  for (const mark of marks) {
    const anchor = `<!-- paper-mark:${encodeURIComponent(mark.id)} -->`
    if (anchors.has(anchor)) continue
    anchors.add(anchor)
    if (existing.includes(anchor)) continue
    const page = pdf ? `[p.${mark.page}](${pdf}#page=${mark.page})` : `p.${mark.page}`
    const lines = [anchor, `> ${mark.quote.replace(/\r?\n/g, '\n> ')}`, '', `- ${page} · ${mark.label}`]
    if (mark.comment) lines.push(`- ${mark.comment.replace(/\r?\n/g, '\n  ')}`)
    blocks.push(lines.join('\n'))
  }
  // A failed save already put the excerpt in the draft. Retry it instead of claiming 'nothing new'.
  const unsaved = [...anchors].filter((anchor) => !draft.saved.includes(anchor)).length
  if (!blocks.length && !unsaved) return { ok: true, appended: 0 }
  if (blocks.length) {
    const heading = existing.includes('<!-- paper-mark:') ? '' : `## ${i18n.t('common:writePaperReaderTab_annotations')}\n\n`
    const suffix = `${existing ? '\n\n' : ''}${heading}${blocks.join('\n\n')}\n`
    editPaperNotesDraft(key, existing + (existing.includes('\r\n') ? suffix.replaceAll('\n', '\r\n') : suffix))
  }
  await savePaperNotesDraft(key)
  const saved = getDraft()
  if (!saved || saved.error || ![...anchors].every((anchor) => saved.saved.includes(anchor))) return failed
  return { ok: true, appended: Math.max(unsaved, blocks.length) }
}
