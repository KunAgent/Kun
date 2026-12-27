// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { WorkspaceEntry } from '@shared/workspace-file'
import { readingPosition, saveReadingPosition } from '../../write/work-reading-position'
import { WriteFileTree } from './WriteFileTree'

const { thumbnail, open } = vi.hoisted(() => ({ thumbnail: vi.fn(() => null), open: vi.fn(async () => {}) }))
vi.mock('./WorkDocumentThumbnail', () => ({ WorkDocumentThumbnail: thumbnail }))
vi.mock('./work-reading-actions', () => ({ openWorkReadingFile: open }))
vi.mock('react-i18next', async (original) => ({ ...await original<typeof import('react-i18next')>(), useTranslation: () => ({
  t: (key: string, data?: Record<string, string>) => data?.page ? `${data.page}/${data.total}` : key
}) }))

const host = document.createElement('div')
const editor = document.createElement('input')
const select = vi.fn()
const beside = vi.fn()
const pdf = { ratio: 0.4, page: 2, pages: 4, offset: 0.1 }
const files: WorkspaceEntry[] = ['book.pdf', 'a.md', 'b.markdown', 'c.MDX', 'd.txt', 'x.ts', 'y.png', 'folder.pdf']
  .map((name) => ({ name, path: `/dir/${name}`, ext: name.slice(name.lastIndexOf('.')).toLowerCase(), type: name === 'folder.pdf' ? 'directory' : 'file' }))
let root: ReturnType<typeof createRoot>
function render(readingRoot = '/space', entries = files): void {
  act(() => root.render(createElement(WriteFileTree, {
    rootDirectory: '/dir', readingRoot, entriesByDir: { '/dir': entries },
    expandedDirs: new Set<string>(), loadingDirs: {}, selectedFilePath: null, error: null, onToggleDir: vi.fn(),
    onSelectFile: select, onOpenBeside: beside, onRevealEntry: vi.fn(), onRefresh: vi.fn()
  })))
}
const row = (name = 'book.pdf') => host.querySelector<HTMLElement>(`[data-work-tree-path="/dir/${name}"]`)!
const eye = (name?: string) => row(name).querySelector<HTMLButtonElement>('.work-file-eye')!
const panel = () => document.querySelector<HTMLElement>('.work-file-peek')
const button = () => panel()!.querySelector<HTMLButtonElement>('.work-file-peek-read')!
function pointer(node: Element, type: string, pointerType = 'mouse', relatedTarget: Element | null = null): void {
  act(() => { node.dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: true, relatedTarget }), { pointerType })) })
}
function key(node: Element, name: string): void {
  act(() => { node.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true })) })
}
async function tick(ms = 500): Promise<void> {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms) })
}
async function clickEye(name?: string): Promise<void> {
  await act(async () => { eye(name).dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })) })
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  document.body.append(editor, host)
  root = createRoot(host)
  await import('./WorkFilePeekPanel')
  vi.useFakeTimers()
  saveReadingPosition('/space', '/dir/book.pdf', pdf)
  render()
  editor.focus()
})
afterEach(() => {
  act(() => root.unmount())
  editor.remove()
  host.remove()
  localStorage.clear()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

it('only marks supported documents with progress in this space, without loading documents', () => {
  expect(host.querySelectorAll('.work-file-eye')).toHaveLength(4)
  expect(host.querySelectorAll('.work-file-bookmark')).toHaveLength(1)
  expect(row().querySelector('.work-file-bookmark')).not.toBeNull()
  act(() => saveReadingPosition('/space', '/dir/a.md', { ratio: 0.51 }))
  expect(row('a.md').querySelector('.work-file-bookmark')).not.toBeNull()
  act(() => saveReadingPosition('/space', '/dir/a.md', { ratio: 0 }))
  expect(row('a.md').querySelector('.work-file-bookmark')).toBeNull()
  render('/other')
  expect(host.querySelector('.work-file-bookmark')).toBeNull()
  render('')
  expect(eye()).toBeNull()
  expect(thumbnail).not.toHaveBeenCalled()
})

it('ignores flyovers, previews at the saved page and allows crossing into the card without stealing focus', async () => {
  pointer(row('a.md'), 'pointerover')
  await tick(1000)
  expect(panel()).toBeNull()
  const name = row().querySelector('button')!
  act(() => name.focus())
  expect(panel()).toBeNull()
  act(() => editor.focus())
  pointer(eye('a.md'), 'pointerover')
  await tick(90)
  pointer(eye('a.md'), 'pointerout')
  await tick()
  expect(thumbnail).not.toHaveBeenCalled()
  pointer(eye(), 'pointerover')
  await tick(170)
  expect(panel()?.textContent).toContain('2/4')
  expect(thumbnail).toHaveBeenCalledWith({ workspaceRoot: '/space', path: '/dir/book.pdf', position: pdf }, undefined)
  pointer(eye(), 'pointerout', 'mouse', panel())
  await tick()
  expect(panel()).not.toBeNull()
  pointer(panel()!, 'pointerout')
  await tick()
  expect(panel()).toBeNull()
  expect(document.activeElement).toBe(editor)
  expect(open).not.toHaveBeenCalled()
  expect(select).not.toHaveBeenCalled()
  expect(readingPosition('/space', '/dir/book.pdf')).toEqual(pdf)
})

it('pins a hovered preview until a second click, outside click or Escape', async () => {
  pointer(eye(), 'pointerover')
  await tick()
  expect(eye().dataset.pinned).toBeUndefined()
  await clickEye()
  expect(eye().dataset.pinned).toBe('true')
  pointer(eye(), 'pointerout', 'mouse', eye('a.md'))
  await tick()
  expect(panel()?.textContent).toContain('book.pdf')
  pointer(panel()!, 'pointerout')
  await tick()
  expect(panel()).not.toBeNull()
  expect(thumbnail).toHaveBeenCalledTimes(1)
  await clickEye()
  expect(panel()).toBeNull()
  await clickEye()
  key(editor, 'Escape')
  expect(panel()).toBeNull()
  await clickEye()
  pointer(row(), 'pointerdown')
  expect(panel()).toBeNull()
  expect(select).not.toHaveBeenCalled()
})

it('switches to the next hovered eye after a dwell, mounting only one preview', async () => {
  pointer(eye(), 'pointerover')
  await tick()
  pointer(eye(), 'pointerout', 'mouse', eye('a.md'))
  await tick()
  expect(panel()?.textContent).toContain('a.md')
  expect(document.querySelectorAll('.work-file-peek')).toHaveLength(1)
})

it('ignores touch hover; the eye is passive until explicit start or continue reading', async () => {
  pointer(eye(), 'pointerover', 'touch')
  await tick()
  expect(panel()).toBeNull()
  await clickEye('a.md')
  expect(button().textContent).toContain('workFilePeekStart')
  expect(thumbnail).toHaveBeenCalledWith({ workspaceRoot: '/space', path: '/dir/a.md', position: undefined }, undefined)
  expect(document.activeElement).toBe(editor)
  expect(open).not.toHaveBeenCalled()
  pointer(document.body, 'pointerdown', 'touch')
  expect(panel()).toBeNull()
  act(() => saveReadingPosition('/space', '/dir/a.md', { ratio: 0.56 }))
  await clickEye('a.md')
  expect(panel()?.textContent).toContain('56%')
  expect(button().textContent).toContain('workFilePeekContinue')
  act(() => button().click())
  expect(panel()).toBeNull()
  expect(open).toHaveBeenCalledExactlyOnceWith('/space', '/dir/a.md')
  expect(select).not.toHaveBeenCalled()
})

it('keyboard preview supports entering the card, Escape and focus leaving the row', async () => {
  await act(async () => eye().focus())
  expect(eye().getAttribute('aria-expanded')).toBe('true')
  expect(document.activeElement).toBe(eye())
  key(eye(), 'Tab')
  expect(panel()?.contains(document.activeElement)).toBe(true)
  key(document.activeElement!, 'Escape')
  expect(panel()).toBeNull()
  expect(document.activeElement).toBe(eye())
  await act(async () => eye('a.md').focus())
  expect(panel()).not.toBeNull()
  act(() => editor.focus())
  expect(panel()).toBeNull()
  expect(open).not.toHaveBeenCalled()
})

it('allows keyboard activation and tabbing back from the card without reopening on filename focus', async () => {
  await act(async () => eye().focus())
  act(() => eye().click())
  expect(document.activeElement).toBe(button())
  key(button(), 'Tab')
  expect(document.activeElement).toBe(row().querySelector('.work-tree-more'))
  expect(panel()).toBeNull()
  await act(async () => eye().focus())
  key(eye(), 'Tab')
  act(() => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'Tab', shiftKey: true, bubbles: true, cancelable: true
  })) })
  expect(document.activeElement).toBe(eye())
  act(() => row().querySelector('button')!.focus())
  expect(panel()).toBeNull()
  expect(select).not.toHaveBeenCalled()
})

it('cancels pending and visible previews on scroll, Escape, workspace change or row removal', async () => {
  pointer(eye(), 'pointerover')
  key(editor, 'Escape')
  await tick()
  expect(panel()).toBeNull()
  pointer(eye(), 'pointerover')
  act(() => { host.dispatchEvent(new Event('scroll')) })
  await tick()
  expect(panel()).toBeNull()
  await clickEye()
  act(() => { host.dispatchEvent(new Event('scroll')) })
  expect(panel()).toBeNull()
  await clickEye()
  render('/other')
  expect(panel()).toBeNull()
  expect(thumbnail).not.toHaveBeenCalledWith(expect.objectContaining({ workspaceRoot: '/other' }), undefined)
  await clickEye()
  render('/other', files.slice(1))
  expect(panel()).toBeNull()
})

it('fits narrow windows and closes on the second click, the close button or resize', async () => {
  vi.stubGlobal('innerWidth', 360)
  vi.stubGlobal('innerHeight', 600)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return this.matches('.work-file-peek') ? new DOMRect(0, 0, 278, 400) : new DOMRect(0, 480, 260, 32)
  })
  await clickEye()
  expect(panel()?.style.left).toBe('41px')
  expect(panel()?.style.top).toBe('190px')
  await clickEye()
  expect(panel()).toBeNull()
  await clickEye()
  act(() => panel()!.querySelector('button')!.click())
  expect(panel()).toBeNull()
  await clickEye()
  act(() => { window.dispatchEvent(new Event('resize')) })
  expect(panel()).toBeNull()
  expect(document.activeElement).toBe(editor)
  expect(open).not.toHaveBeenCalled()
})

it('does not hijack ordinary or Alt clicks and cancels pending previews on drag', async () => {
  const main = row().querySelector('button')!
  pointer(eye(), 'pointerover')
  act(() => { main.dispatchEvent(new Event('dragstart', { bubbles: true })) })
  await tick()
  expect(panel()).toBeNull()
  await clickEye()
  act(() => main.click())
  expect(select).toHaveBeenCalledExactlyOnceWith('/dir/book.pdf')
  expect(panel()).toBeNull()
  act(() => { main.dispatchEvent(new MouseEvent('click', { altKey: true, bubbles: true })) })
  expect(beside).toHaveBeenCalledExactlyOnceWith('/dir/book.pdf')
  expect(open).not.toHaveBeenCalled()
})
