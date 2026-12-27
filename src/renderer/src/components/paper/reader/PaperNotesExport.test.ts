/** @vitest-environment jsdom */
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import type { TFunction } from 'i18next'
import { expect, it, vi } from 'vitest'
import { subscribeKnowledgeSourceNavigation } from '../../../lib/knowledge-source-navigation'
import { usePaperMarksStore } from '../../../paper/paper-marks-store'
import { editPaperNotesDraft, loadPaperNotesDraft, usePaperNotesDraftStore } from '../../../paper/paper-notes-draft'
import { paperSpaceItemKey } from '../../../paper/paper-space-store'
import { PapersNotesPane } from './PapersNotesPane'
import { usePaperTranslateCard } from './use-paper-translate-card'

vi.mock('react-i18next', async (original) => ({
  ...await original<typeof import('react-i18next')>(), useTranslation: () => ({ t: (key: string) => key })
}))

it('shows a failed export, retries into the open draft and jumps from preview to the same PDF', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const workspaceRoot = '/fixture', unitDir = 'papers/a', pdfFile = 'A study.pdf'
  const draftKey = paperSpaceItemKey(workspaceRoot, unitDir)
  const pdfPath = `${workspaceRoot}/${unitDir}/${pdfFile}`
  const jump = vi.fn(() => true)
  const unsubscribe = subscribeKnowledgeSourceNavigation(pdfPath, jump)
  const write = vi.fn().mockResolvedValueOnce({ ok: false, message: 'disk full' }).mockResolvedValue({ ok: true, mtimeMs: 2 })
  Object.assign(window, { kunGui: { readWorkspaceFile: async () => ({ ok: true, content: 'saved', mtimeMs: 1 }), writeWorkspaceFile: write } })
  usePaperMarksStore.setState({ workspaceRoot, unitDir, cards: {}, items: [{ id: 'one', kind: 'highlight', color: 'blue',
    page: 3, quote: 'Original text', rects: [[0, 0, 1, 1]], createdAt: '', updatedAt: '' }] })
  const host = document.createElement('div')
  const root = createRoot(host)
  let exportNotes!: () => Promise<void>
  function Reader() {
    const card = usePaperTranslateCard({ workspaceRoot, unitDir, pdfFile, t: ((key: string) => key) as TFunction })
    exportNotes = card.exportAnnotations
    return h('div', null, h('output', null, card.translateNotice?.message), h(PapersNotesPane, { draftKey, pdfFile, pdfPath }))
  }
  try {
    await loadPaperNotesDraft(workspaceRoot, unitDir)
    editPaperNotesDraft(draftKey, 'my edits')
    await act(async () => root.render(h(Reader)))
    const notice = () => host.querySelector('output')?.textContent
    await act(exportNotes)
    expect(notice()).toBe('paperNotesExportFailed')
    expect(host.querySelector('textarea')?.value).toContain('my edits')
    expect(host.querySelector('textarea')?.value).toContain('Original text')
    await act(exportNotes)
    expect(notice()).toBe('writePaperReaderNotesExported')
    await act(exportNotes)
    expect(notice()).toBe('paperNotesNoNew')
    expect(write).toHaveBeenCalledTimes(2)
    await act(async () => host.querySelectorAll<HTMLButtonElement>('[role=tab]')[1].click())
    const link = host.querySelector('a')!
    expect(link.textContent).toBe('p.3')
    expect(link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))).toBe(false)
    expect(jump).toHaveBeenCalledWith({ kind: 'pdf', pageStart: 3, pageEnd: 3 })
  } finally {
    act(() => root.unmount())
    unsubscribe()
    usePaperNotesDraftStore.setState({ drafts: {} })
    usePaperMarksStore.setState(usePaperMarksStore.getInitialState(), true)
    Reflect.deleteProperty(window, 'kunGui')
    vi.unstubAllGlobals()
  }
})
