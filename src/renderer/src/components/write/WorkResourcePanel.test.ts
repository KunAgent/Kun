// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatBlock } from '../../agent/types'
import type { ResearchPool } from '../../paper/paper-research-pool'
import { usePaperSpaceStore, type PaperSpaceItem } from '../../paper/paper-space-store'
import { WorkResourcePanel } from './WorkResourcePanel'

const actions = vi.hoisted(() => ({
  search: vi.fn(), import: vi.fn(), library: vi.fn(), read: vi.fn(), refresh: vi.fn(),
  page: vi.fn(), viewer: vi.fn(), board: vi.fn(), pick: vi.fn(), list: vi.fn(), file: vi.fn(),
  workspaceRoot: '/work/a', blocks: [] as ChatBlock[]
}))
vi.mock('react-i18next', async (importOriginal) => ({
  ...await importOriginal<typeof import('react-i18next')>(),
  useTranslation: () => ({
    t: (key: string, options?: { count?: number }) => key === 'workSearchResults' ? `${key}:${options?.count}` : key,
    i18n: { language: 'en' }
  })
}))
vi.mock('../../write/work-session-actions', () => ({
  startWorkPaperSearch: actions.search, openPaperImport: actions.import, openPaperView: actions.library
}))
vi.mock('../../paper/paper-space', () => ({ openPaperSpaceItem: actions.read, refreshPaperSpace: actions.refresh }))
vi.mock('../../artifacts/artifact-actions', () => ({ openWhiteboard: actions.board }))
vi.mock('../../artifacts/artifact-library-store', () => ({
  openArtifactsPage: actions.page, useArtifactLibraryStore: { getState: () => ({ openArtifact: actions.viewer }) }
}))
vi.mock('./use-work-directory-actions', () => ({ useWorkDirectoryActions: () => ({ pickWriteWorkspace: actions.pick }) }))
vi.mock('../../write/write-workspace-store', () => ({
  useWriteWorkspaceStore: (select: (state: { workspaceRoot: string }) => unknown) => select(actions)
}))
vi.mock('../../store/chat-store', () => ({
  useChatStore: Object.assign((select: (state: unknown) => unknown) => select({
    blocks: actions.blocks, busy: false, activeThreadId: 'thread', threads: [{ id: 'thread', title: 'Topic' }]
  }), { subscribe: () => () => undefined })
}))
vi.mock('../paper/research/PaperResearchPool', () => ({
  PaperResearchPool: ({ pool, scope, onClose, idleFooter }: { pool: ResearchPool; scope: string; onClose?: () => void; idleFooter?: ReactNode }) => [
    `${scope}:${pool.entries.map((entry) => entry.title).join(',')}:${onClose ? 'close' : 'embedded'}`, idleFooter]
}))

let mount: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('kunGui', { listWorkspaceDirectory: actions.list, readWorkspaceFile: actions.file })
  actions.workspaceRoot = '/work/a'
  actions.blocks = []
  actions.list.mockResolvedValue({ ok: true, entries: [] })
  actions.file.mockResolvedValue({ ok: false, message: 'missing' })
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(() => {
  act(() => root.unmount())
  mount.remove()
  usePaperSpaceStore.setState(usePaperSpaceStore.getInitialState(), true)
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})

async function render(kind: 'papers' | 'artifacts', active = true): Promise<void> {
  await act(async () => root.render(createElement(WorkResourcePanel, { kind, active })))
}

function click(text: string): void {
  const button = Array.from(mount.querySelectorAll('button')).find((node) => node.textContent?.includes(text))
  expect(button).toBeDefined()
  act(() => button!.click())
}

function filter(value: string): void {
  const input = mount.querySelector('input')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function escape(input: HTMLInputElement, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, ...init })
  act(() => { input.dispatchEvent(event) })
  return event
}

function expectSinglePaperActions(): void {
  const buttons = Array.from(mount.querySelectorAll('button'))
  for (const label of ['workPaperSearchChip', 'writePaperImport']) {
    const matches = buttons.filter((node) => node.textContent === label)
    expect(matches).toHaveLength(1)
    expect(matches[0].closest('[hidden]')).toBeNull()
  }
}

function paper(libraryRoot: string, title: string, author: string): PaperSpaceItem {
  return {
    key: libraryRoot, libraryRoot,
    entry: {
      unitDir: 'papers/unit', hasPdf: true, hasNotes: false, interpretationCount: 0, group: '',
      meta: { version: 2, slug: 'unit', title, authors: [author], importedAt: '2026-01-01T00:00:00Z' }
    }
  }
}

function doc(name: string, mtimeMs: number) {
  return { name: `${name}.docx`, path: `${name}.docx`, ext: '.docx', type: 'file', mtimeMs }
}

describe('WorkResourcePanel', () => {
  it('keeps search and import available without papers and embeds the active session pool without another close button', async () => {
    await render('papers')
    expect(mount.querySelector('[data-work-session-papers] h3')?.textContent).toBe('workPaperEmptyTitle')
    expect(mount.textContent).toContain('workPaperEmptyHint')
    expect(mount.querySelector('[data-work-session-papers] svg[aria-hidden="true"] rect')).not.toBeNull()
    expectSinglePaperActions()
    expect(actions.refresh).not.toHaveBeenCalled()
    click('workPaperSearchChip')
    click('writePaperImport')
    expect(actions.search).toHaveBeenCalledOnce()
    expect(actions.import).toHaveBeenCalledOnce()
    actions.blocks = [{
      kind: 'tool', id: 'b', summary: 'paper_search', status: 'success',
      meta: { toolName: 'mcp__kun__paper_search', paperSearch: { version: 1, query: 'q', total: 1, sources: [],
        papers: [{ id: '2401.00001', title: 'Session result', authors: [], sources: ['arxiv'], arxivId: '2401.00001' }] } }
    }]
    await render('papers')
    expect(mount.textContent).toContain('thread:Session result:embedded')
    expect(mount.textContent).not.toContain('workPaperEmptyHint')
    expectSinglePaperActions()
    click('writePaperModeLibraryView')
    expectSinglePaperActions()
    click('workPaperSearchChip')
    click('writePaperImport')
    expect(actions.search).toHaveBeenCalledTimes(2)
    expect(actions.import).toHaveBeenCalledTimes(2)
    expect(actions.refresh).toHaveBeenCalledOnce()
    expect(mount.textContent).toContain('writePaperLibraryEmpty')
    click('paperNextLibrary')
    expect(actions.library).toHaveBeenCalledWith('library')
  })

  it.each(['papers', 'artifacts'] as const)('counts %s matches, restores focus and consumes only the first ordinary Escape', async (kind) => {
    usePaperSpaceStore.setState({ items: [paper('/first', 'BERT', 'Devlin'), paper('/second', 'Attention', 'Vaswani')] })
    actions.list.mockImplementation(async ({ path }) => ({ ok: true, entries: path ? [] : [doc('BERT', 1), doc('Attention', 2)] }))
    await render(kind)
    if (kind === 'papers') click('writePaperModeLibraryView')
    const input = mount.querySelector('input')!
    const recent = kind === 'papers' ? 'paperSpaceRecentlyImported' : 'artifactsSortRecent'
    expect(mount.textContent).toContain(recent)
    filter('bert')
    expect(mount.textContent).toContain('workSearchResults:1')
    expect(mount.textContent).not.toContain(recent)
    expect(mount.textContent).not.toContain('Attention')
    filter('zz-no-match')
    expect(mount.textContent).toContain('workSearchResults:0')
    expect(mount.textContent).toContain(kind === 'papers' ? 'paperSpaceNoResults' : 'workArtifactNoMatch')
    expect(mount.textContent).toContain('workSearchNoMatchHint')
    expect(mount.querySelector('kbd')?.textContent).toBe('Esc')
    click('workClearSearch')
    expect(document.activeElement).toBe(input)
    expect(input.value).toBe('')
    expect(mount.textContent).toContain(recent)
    expect(mount.textContent).toContain('Attention')
    filter('bert')
    const clear = mount.querySelector<HTMLButtonElement>('button[aria-label="workClearSearch"]')!
    clear.focus()
    act(() => clear.click())
    expect(document.activeElement).toBe(input)
    expect(input.value).toBe('')
    filter('bert')
    expect(escape(input, { isComposing: true }).defaultPrevented).toBe(false)
    expect(escape(input, { keyCode: 229 }).defaultPrevented).toBe(false)
    expect(escape(input, { repeat: true }).defaultPrevented).toBe(false)
    expect(input.value).toBe('bert')
    expect(escape(input).defaultPrevented).toBe(true)
    expect(input.value).toBe('')
    expect(document.activeElement).toBe(input)
    expect(escape(input).defaultPrevented).toBe(false)
  })

  it('does not replace an empty, loading or failed paper library with a no-match state', async () => {
    await render('papers')
    click('writePaperModeLibraryView')
    filter('zz-no-match')
    expect(mount.textContent).toContain('writePaperLibraryEmpty')
    act(() => usePaperSpaceStore.setState({ loading: true, items: [paper('/first', 'BERT', 'Devlin')] }))
    expect(mount.querySelector('[aria-busy="true"]')).not.toBeNull()
    expect(mount.textContent).not.toContain('workSearchResults')
    act(() => usePaperSpaceStore.setState({ loading: false, errorsByRoot: { '/second': 'failed' } }))
    expect(mount.textContent).toContain('paperSpacePartialError')
    expect(mount.textContent).not.toContain('paperSpaceNoResults')
    act(() => usePaperSpaceStore.setState({ status: 'error', items: [] }))
    expect(mount.textContent).toContain('paperSpaceLoadError')
    expect(mount.textContent).not.toContain('workSearchNoMatchHint')
  })

  it('retains a local author filter across tabs and activation and opens the right source for equal unit paths', async () => {
    const target = paper('/second', 'Attention', 'Vaswani')
    usePaperSpaceStore.setState({ items: [paper('/first', 'BERT', 'Devlin'), target] })
    usePaperSpaceStore.getState().setFilter({ query: 'global' })
    await render('papers')
    click('writePaperModeLibraryView')
    filter('vaswani')
    click('conversationBoardCurrent')
    click('writePaperModeLibraryView')
    await render('papers', false)
    await render('papers')
    expect(mount.querySelector('input')?.value).toBe('vaswani')
    expect(mount.textContent).not.toContain('BERT')
    expect(usePaperSpaceStore.getState().filter.query).toBe('global')
    click('Attention')
    expect(actions.read).toHaveBeenCalledWith(target)
  })

  it('scans only active Work roots and opens boards directly and files in the scoped viewer', async () => {
    actions.list.mockImplementation(async ({ path }) => ({ ok: true, entries: path ? [] : [doc('notes', 1), doc('draft', 2)] }))
    actions.file.mockImplementation(async ({ path }) => path === '.kun-whiteboards/index.json' ? {
      ok: true, content: JSON.stringify({ version: 1, whiteboards: [{
        id: 'wb_1', title: 'Runtime map', threadId: 'thread_board', phase: 'blank', revision: 1,
        createdAt: '2026-10-18T00:00:00.000Z', updatedAt: '2026-10-19T00:00:00.000Z'
      }] })
    } : { ok: false })
    await render('artifacts', false)
    expect(actions.list).not.toHaveBeenCalled()
    await render('artifacts')
    expect(new Set(actions.list.mock.calls.map(([target]) => target.workspaceRoot))).toEqual(new Set(['/work/a']))
    expect(mount.textContent!.indexOf('draft')).toBeLessThan(mount.textContent!.indexOf('notes'))
    click('Runtime map')
    expect(actions.board).toHaveBeenCalledWith(expect.objectContaining({ whiteboardId: 'wb_1' }))
    expect(actions.page).not.toHaveBeenCalled()
    filter('NOTES')
    await render('artifacts', false)
    await render('artifacts')
    expect(mount.querySelector('input')?.value).toBe('NOTES')
    expect(mount.textContent).not.toContain('draft')
    click('notes')
    expect(actions.page).toHaveBeenCalledWith({ from: 'work', workRoot: '/work/a' })
    expect(actions.viewer).toHaveBeenCalledWith('doc:/work/a:notes.docx')
  })

  it('ignores stale scans and provides actions for an empty or unmounted space', async () => {
    let finish!: () => void
    const pending = new Promise<void>((resolve) => { finish = resolve })
    actions.list.mockImplementation(async ({ workspaceRoot, path }) => {
      if (workspaceRoot !== '/work/a' || path) return { ok: true, entries: [] }
      await pending
      return { ok: true, entries: [doc('stale', 1)] }
    })
    await render('artifacts')
    filter('zz-no-match')
    expect(mount.querySelector('[aria-busy="true"]')).not.toBeNull()
    expect(mount.textContent).not.toContain('workSearchResults')
    actions.workspaceRoot = '/work/b'
    await render('artifacts')
    await act(async () => finish())
    expect(mount.textContent).not.toContain('stale')
    expect(mount.textContent).toContain('artifactsWorkEmptyTitle')
    expect(mount.textContent).not.toContain('workArtifactNoMatch')
    click('whatsNewArtifactsOpen')
    expect(actions.page).toHaveBeenCalledWith({ from: 'work', workRoot: '/work/b' })
    expect(actions.viewer).not.toHaveBeenCalled()
    vi.stubGlobal('kunGui', {})
    actions.workspaceRoot = '/work/c'
    await render('artifacts')
    expect(mount.textContent).toContain('artifactsError')
    expect(mount.textContent).not.toContain('workArtifactNoMatch')
    actions.workspaceRoot = ''
    await render('artifacts')
    click('workSpaceAdd')
    expect(actions.pick).toHaveBeenCalledOnce()
  })
})
