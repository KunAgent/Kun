// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createWriteDocumentSession, emptyWriteEditorLayout, projectFocusedDocument } from '../../../write/write-editor-layout'
import { initialState } from '../../../write/write-workspace-store-helpers'
import { useWriteWorkspaceStore as store } from '../../../write/write-workspace-store'
import { snapshotWorkText } from '../../../write/work-local-history'
import { openWorkLocation } from '../../../write/open-work-location'
import WorkProject from './WorkProject'
import { WorkProjectHost } from './WorkProjectHost'
import { closeProject, useProjectRequest, type ProjectPage } from './project-request'
import { scanDocuments } from './publish-checks'
import { WorkDiskConflict } from './WorkDiskConflict'

vi.mock('react-i18next', async (importOriginal) => ({
  ...await importOriginal<typeof import('react-i18next')>(),
  useTranslation: () => ({ i18n: { language: 'en' } })
}))
vi.mock('../../../store/chat-store', () => ({ useChatStore: { getState: () => ({ setRoute: vi.fn() }) } }))
vi.mock('../../../write/work-view-store', () => ({ useWorkViewStore: { getState: () => ({ showSession: vi.fn(), showDocument: vi.fn() }) } }))
vi.mock('../../../write/open-work-location', () => ({ openWorkLocation: vi.fn() }))
vi.mock('../../../write/work-local-history', () => ({
  workHistory: vi.fn(async () => [{ key: 'key', at: 1, content: 'earlier' }]), clearWorkHistory: vi.fn(),
  snapshotWorkText: vi.fn(async () => {})
}))

const container = document.createElement('div')
const path = '/repo/a.md'
const head = 'a'.repeat(40)
const stamp = { branch: 'main', head, tree: 'b'.repeat(40) }
const setInput = vi.fn()
const read = vi.fn()
const versions = vi.fn()
const confirm = vi.fn()
let root: ReturnType<typeof createRoot>
let sources: Record<string, string>
const dialog = HTMLDialogElement.prototype
const original = { showModal: dialog.showModal, close: dialog.close }

function install(content: string, external?: string): void {
  const editorLayout = emptyWriteEditorLayout()
  editorLayout.groups = [{ id: 'primary', activePath: path, tabs: [{ path, viewMode: 'rich' }] }]
  const documentsByPath = { [path]: createWriteDocumentSession({
    path, kind: 'text', fileContent: content, persistedContent: external ?? content, documentEpoch: 1,
    saveStatus: external ? 'error' : 'saved', reviewActive: !!external,
    pendingAgentReview: external ? { workspaceRoot: '/repo', filePath: path, documentEpoch: 1, nextContent: external } : null
  }) }
  store.setState({ ...initialState(), workspaceRoot: '/repo', editorLayout, documentsByPath, ...projectFocusedDocument(editorLayout, documentsByPath) })
}
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  Object.assign(dialog, {
    showModal(this: HTMLDialogElement) { this.open = true }, close(this: HTMLDialogElement) { this.open = false }
  })
  sources = { 'a.md': '# A\n\nchapter text\n![pic](cover.png)', 'b.md': '# B\n\nprivate notes' }
  install(sources['a.md'])
  read.mockImplementation(async ({ path }: { path: string }) => ({ ok: true, path, content: sources[path.slice(6)] }))
  confirm.mockReturnValue(true)
  vi.stubGlobal('confirm', confirm)
  vi.stubGlobal('kunGui', {
    listWorkspaceFiles: async () => ({ ok: true, root: '/repo', files: [...Object.keys(sources), 'cover.png'], untracked: ['cover.png'], writingScope: 'git' }),
    readWorkspaceFile: read, writingVersion: versions,
    getGitWorkingState: async () => ({ ok: true, branch: 'main', repositoryRoot: '/repo', head: head.slice(0, 7), headOid: head,
      upstream: 'origin/main', pushRemote: 'origin', ahead: 1, behind: 0, staged: [],
      unstaged: ['a.md', 'cover.png', 'other.ts'].map((path) => ({ path, status: 'modified', additions: 1, deletions: 1 })) })
  })
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  Object.assign(dialog, original)
  closeProject()
  store.setState(initialState())
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})
const button = (label: string) => {
  const match = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.trim().startsWith(label))
  if (!match) throw new Error(`Missing ${label}: ${container.textContent?.slice(0, 300)}`)
  return match
}
async function click(target: string | HTMLElement) {
  await act(async () => { (typeof target === 'string' ? button(target) : target).click() })
}
async function type(selector: string, value: string) {
  const el = container.querySelector<HTMLInputElement>(selector)!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
async function show(page: ProjectPage) {
  await act(async () => root.render(createElement(WorkProject, { root: '/repo', initialPage: page, onAsk: setInput })))
}

it('opens from the Work shortcut, previews only checked chapters and appends to the existing input', async () => {
  await act(async () => root.render(createElement(WorkProjectHost, { input: 'my question', setInput })))
  const key = new KeyboardEvent('keydown', { key: 'F', shiftKey: true, ctrlKey: true, cancelable: true })
  await act(async () => { window.dispatchEvent(key); await import('./WorkProject') })
  expect(key.defaultPrevented).toBe(true)
  expect(container.querySelector('dialog[open]')).not.toBeNull()
  await click('Book')
  await type('[aria-label="Terminology"]', 'chapter,Chapter')
  expect(container.textContent).toContain('chapter × 1 · Chapter × 0')
  await click(container.querySelector<HTMLInputElement>('[aria-label="For AI a.md"]')!)
  await click('Review excerpts')
  expect(setInput).not.toHaveBeenCalled()
  await click('Add to Kun draft')
  expect(setInput).toHaveBeenCalledOnce()
  const draft = setInput.mock.calls[0][0]
  expect(draft).toMatch(/^my question\n\n/)
  expect(draft).toContain('3: chapter text')
  expect(draft).not.toContain('private notes')
  expect(useProjectRequest.getState()).toBeNull()
})

it('copies a cross-chapter source line for every heading without a usable name', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal('navigator', { clipboard: { writeText } })
  sources['b.md'] = '---\ntitle: Chapter\n---\n\n# 🎨\n\n# 🚀\n\n## !!!'
  await show('book')
  const sections = container.querySelectorAll('.wj-headings')[1]
  for (const button of sections.querySelectorAll<HTMLButtonElement>('button:not(.wj-main)')) await click(button)
  expect(writeText.mock.calls).toEqual([['[🎨](b.md#L5)'], ['[🚀](b.md#L7)'], ['[!!!](b.md#L9)']])
})

it('resolves references and opens the correct search result with its source location', async () => {
  await show('assets')
  expect(container.textContent).toContain('a.md:4')
  await click('Preflight')
  expect(container.textContent).toContain('Target not tracked by Git')
  await click('Search')
  await type('input[type=search]', 'private')
  await click(container.querySelector<HTMLButtonElement>('.wj-row .wj-main')!)
  expect(openWorkLocation).toHaveBeenCalledWith('/repo', '/repo/b.md', undefined, undefined, 3, 'private', undefined)
})

it('rejects late worker replies after refresh and falls back when a worker cannot load', async () => {
  const workers: Scanner[] = []
  class Scanner {
    onmessage!: (e: { data: ReturnType<typeof scanDocuments> }) => void
    onerror!: () => void
    terminate = vi.fn()
    postMessage = vi.fn()
    constructor() { workers.push(this) }
  }
  vi.stubGlobal('Worker', Scanner)
  sources['b.md'] = 'text '.repeat(11000)
  await show('search')
  expect(workers[0].postMessage).toHaveBeenCalledOnce()
  await click(container.querySelector<HTMLButtonElement>('[aria-label="Refresh"]')!)
  expect(workers[0].terminate).toHaveBeenCalled()
  await act(async () => { workers[1].onerror() })
  expect(container.textContent).toContain('2 files')
  await act(async () => workers[0].onmessage({ data: new Map() }))
  expect(container.textContent).toContain('2 files')
})

it.each(['-----BEGIN PRIVATE KEY-----', '[demo](missing.md?token=placeholder-for-test)',
  '[demo](missing.md?%74oken%3Dplaceholder-for-test)'])('does not put flagged content into a review draft (%#)', async (content) => {
  sources['b.md'] = content
  await show('book')
  await click(container.querySelector<HTMLInputElement>('[aria-label="For AI b.md"]')!)
  expect(button('Review excerpts').disabled).toBe(true)
  expect(container.querySelector('[role=alert]')?.textContent).toContain('Possible secret')
  expect(setInput).not.toHaveBeenCalled()
})

it('backs up before restoring and refuses a draft that changed during the backup', async () => {
  await show('history')
  expect(read).not.toHaveBeenCalled()
  vi.mocked(snapshotWorkText).mockImplementationOnce(async () => { store.getState().setFileContent('new edit') })
  await click('Restore draft')
  expect(store.getState().fileContent).toBe('new edit')
  expect(container.querySelector('[role=alert]')).not.toBeNull()
  await click('Restore draft')
  expect(snapshotWorkText).toHaveBeenLastCalledWith('/repo', path, 'new edit', true)
  expect(store.getState()).toMatchObject({ fileContent: 'earlier', persistedContent: sources['a.md'], saveStatus: 'dirty' })
})

it('does not discard a conflicting draft when backup fails and the author cancels', async () => {
  install('new edit', 'disk')
  await act(async () => root.render(createElement(WorkDiskConflict, { root: '/repo', document: store.getState().documentsByPath[path] })))
  await click('Compare')
  vi.mocked(snapshotWorkText).mockRejectedValueOnce(new Error('full'))
  confirm.mockReturnValueOnce(true).mockReturnValueOnce(false)
  await click('Use disk version')
  expect(read).not.toHaveBeenCalled()
  expect(store.getState()).toMatchObject({ fileContent: 'new edit', reviewActive: true })
  sources['a.md'] = 'disk'
  await click('Use disk version')
  expect(store.getState()).toMatchObject({ fileContent: 'disk', reviewActive: false, pendingAgentReview: null })
})

it('requires a fresh diff when selection changes, then separates local commit and confirmed push', async () => {
  await show('versions')
  expect(read).not.toHaveBeenCalled()
  const boxes = container.querySelectorAll<HTMLInputElement>('input[type=checkbox]')
  expect(boxes).toHaveLength(2)
  await click(boxes[0])
  await type('[aria-label="Commit message"]', 'Revise')
  const review = { ok: true, type: 'review', stamp, diff: '@@ -1 +1 @@\n-before\n+after' }
  versions.mockResolvedValueOnce(review).mockResolvedValueOnce(review).mockResolvedValue({ ok: true, type: 'done', message: 'abc1234' })
  expect(button('Commit locally').disabled).toBe(true)
  await click('Review ·')
  expect(container.querySelector('[data-tone=added]')?.textContent).toContain('after')
  expect(button('Commit locally').disabled).toBe(false)
  await click(boxes[1])
  expect(button('Commit locally').disabled).toBe(true)
  await click('Review ·')
  await click('Commit locally')
  expect(versions).toHaveBeenLastCalledWith({ action: 'commit', workspaceRoot: '/repo', paths: ['a.md', 'cover.png'], stamp, message: 'Revise' })
  expect(container.textContent).toContain('not pushed')
  confirm.mockReturnValueOnce(false)
  await click('Push branch')
  expect(versions).toHaveBeenCalledTimes(3)
  await click('Push branch')
  expect(versions).toHaveBeenLastCalledWith({ action: 'push', workspaceRoot: '/repo', branch: 'main', head, remote: 'origin' })
})
