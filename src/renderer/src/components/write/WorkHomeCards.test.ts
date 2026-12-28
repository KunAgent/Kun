// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { recordWorkRecentDocument, readWorkRecentDocuments } from '../../write/work-recent-documents'
import { readingPosition, saveReadingPosition } from '../../write/work-reading-position'
import { WorkHomeCards } from './WorkHomeCards'

const { workspace, open } = vi.hoisted(() => ({
  workspace: {
    workspaceRoot: '/work', whiteboards: {},
    documentsByPath: {} as Record<string, { kind: string; fileContent: string }>,
    entriesByDir: {} as Record<string, { path: string; size: number; mtimeMs: number }[]>
  },
  open: vi.fn()
}))
vi.mock('../../write/write-workspace-store', () => ({
  useWriteWorkspaceStore: (select: (state: typeof workspace) => unknown) => select(workspace),
  writeBasenameFromPath: (path: string) => path.split('/').pop()
}))
vi.mock('../../store/chat-store', () => ({ useChatStore: () => [] }))
vi.mock('../../paper/paper-mode-store', () => ({ usePaperModeStore: () => ({ total: 0 }) }))
vi.mock('../../write/write-thread-registry', () => ({ readWriteThreadRegistry: () => ({}) }))
vi.mock('../../write/work-sessions-model', () => ({ buildWorkSessions: () => [] }))
vi.mock('../../write/work-session-actions', () => ({}))
vi.mock('../../write/work-whiteboard', () => ({}))
vi.mock('./work-reading-actions', () => ({ openWorkReadingFile: open }))
vi.mock('react-i18next', async (original) => ({ ...await original<typeof import('react-i18next')>(), useTranslation: () => ({
  i18n: { language: 'en' },
  t: (key: string, data?: Record<string, string>) => data?.page ? `${data.page}/${data.total}`
    : data?.percent ? `${data.percent}%` : data?.defaultValue ?? key
}) }))

const host = document.createElement('div')
const notes = '/work/notes.md'
const pdf = '/work/book.pdf'
const gui = {
  readWorkspaceFile: vi.fn(async () => ({ ok: true, content: '# Intro\n## Results\n' + 'text'.repeat(250) })),
  readWorkspacePdf: vi.fn(async () => ({ ok: false, message: 'too large' })),
  resolveWorkspaceFile: vi.fn(async ({ path }: { path: string }) => ({ ok: path !== notes })),
  deleteWorkspaceEntry: vi.fn()
}
let root: Root
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('kunGui', gui)
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  workspace.documentsByPath = {}
  workspace.entriesByDir = {}
  localStorage.clear()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

it('shows progress before hover, skeletons during load and the Markdown chapter from one read', async () => {
  recordWorkRecentDocument('/work', pdf)
  recordWorkRecentDocument('/work', notes)
  saveReadingPosition('/work', pdf, { ratio: 0.35, page: 4, pages: 10, offset: 0.1 })
  saveReadingPosition('/work', notes, { ratio: 0.6 })
  gui.resolveWorkspaceFile.mockResolvedValueOnce({ ok: true })
  act(() => root.render(createElement(WorkHomeCards)))
  expect(host.querySelector('.work-thumbnail-skeleton')).not.toBeNull()
  expect(host.querySelectorAll('.work-home-resume')).toHaveLength(2)
  expect(host.textContent).toContain('60%')
  expect(host.textContent).toContain('4/10')
  expect(host.querySelector<HTMLElement>('.work-home-progress-track > span')?.style.width).toBe('35%')
  await act(async () => {})
  expect(host.querySelector('.work-thumbnail-skeleton')).toBeNull()
  expect(host.querySelector('.work-home-chapter')?.textContent).toBe('Results')
  expect(gui.readWorkspaceFile).toHaveBeenCalledTimes(1)
  expect(gui.readWorkspacePdf).toHaveBeenCalledExactlyOnceWith({ workspaceRoot: '/work', path: pdf, maxBytes: 24 * 1024 * 1024 })
  expect(host.querySelector('[data-unavailable]')).toBeNull()
  expect(open).not.toHaveBeenCalled()
})

it('removes only the unavailable shortcut and fills the fourth slot without affecting bookmarks or files', async () => {
  for (const name of ['fifth', 'fourth', 'third', 'second']) recordWorkRecentDocument('/work', `/work/${name}.txt`)
  recordWorkRecentDocument('/work/', notes)
  recordWorkRecentDocument('/other', notes)
  saveReadingPosition('/work', notes, { ratio: 0.6 })
  await act(async () => root.render(createElement(WorkHomeCards)))
  expect(host.textContent).not.toContain('fifth.txt')
  const remove = host.querySelector<HTMLButtonElement>('[data-unavailable] button')!
  expect(remove.textContent).toBe('移除记录')
  await act(async () => remove.click())
  expect(host.textContent).toContain('fifth.txt')
  expect(host.querySelectorAll('.work-home-document')).toHaveLength(4)
  expect(readWorkRecentDocuments('/work').some((item) => item.path === notes)).toBe(false)
  expect(readWorkRecentDocuments('/other')[0].path).toBe(notes)
  expect(readingPosition('/work', notes)).toEqual({ ratio: 0.6 })
  expect(gui.deleteWorkspaceEntry).not.toHaveBeenCalled()
  expect(open).not.toHaveBeenCalled()
})

it('keeps a missing file with an open draft readable and rejects known oversized PDFs before IPC', async () => {
  recordWorkRecentDocument('/work', notes)
  recordWorkRecentDocument('/work', pdf)
  saveReadingPosition('/work', notes, { ratio: 0.6 })
  workspace.documentsByPath[notes] = { kind: 'text', fileContent: '# Unsaved\nDraft text' }
  workspace.entriesByDir['/work'] = [{ path: pdf, size: 25 * 1024 * 1024, mtimeMs: 12 }]
  await act(async () => root.render(createElement(WorkHomeCards)))
  expect(host.querySelector('.work-home-chapter')?.textContent).toBe('Unsaved')
  expect(host.querySelector('[data-unavailable]')).toBeNull()
  expect(gui.readWorkspaceFile).not.toHaveBeenCalled()
  expect(gui.readWorkspacePdf).not.toHaveBeenCalled()
  expect(gui.resolveWorkspaceFile).toHaveBeenCalledExactlyOnceWith({ workspaceRoot: '/work', path: pdf })
  act(() => host.querySelector<HTMLButtonElement>(`button[title="${notes}"]`)!.click())
  expect(open).toHaveBeenCalledExactlyOnceWith('/work', notes, true)
})
