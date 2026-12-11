// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { TFunction } from 'i18next'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkspaceEntry, WorkspaceFileCreateResult } from '@shared/workspace-file'
import { ChatFileTreePanel } from './ChatFileTreePanel'
import { fileTreeCreateNameError } from './ChatFileTreeCreateRow'

const t = ((key: string) => key) as TFunction
const base = '/workspace/repo'
const nested = `${base}/src`
const extra = '/workspace/shared'
const entry = (path: string, type: WorkspaceEntry['type']): WorkspaceEntry => ({
  name: path.split('/').at(-1)!, path, type, ext: ''
})
const onPreviewFile = vi.fn()
let host: HTMLDivElement
let root: Root
let entries: Map<string, WorkspaceEntry[]>
const list = vi.fn(async ({ path }: { path: string }) => ({ ok: true, entries: entries.get(path) ?? [], root: path }))
const createFile = vi.fn(async ({ path, workspaceRoot }: { path: string; workspaceRoot: string }): Promise<WorkspaceFileCreateResult> => {
  const absolute = `${workspaceRoot}/${path}`
  const parent = absolute.slice(0, absolute.lastIndexOf('/'))
  entries.get(parent)?.push(entry(absolute, 'file'))
  return { ok: true, path: absolute, createdAt: '' }
})
const createFolder = vi.fn(async ({ path, workspaceRoot }: { path: string; workspaceRoot: string }) => {
  const absolute = `${workspaceRoot}/${path}`
  const parent = absolute.slice(0, absolute.lastIndexOf('/'))
  entries.get(parent)?.push(entry(absolute, 'directory'))
  return { ok: true, path: absolute, createdAt: '' }
})

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('kunGui', { listWorkspaceDirectory: list, createWorkspaceFile: createFile, createWorkspaceDirectory: createFolder })
  window.localStorage.setItem('kun.fileTree.recentOpen', 'false')
  entries = new Map([[base, [entry(nested, 'directory')]], [nested, []], [extra, []]])
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

const render = async (extraRoots: string[] = []) => act(async () => root.render(createElement(ChatFileTreePanel, {
  workspaceRoot: base, extraRoots, onPreviewFile, onAddReference: vi.fn(), t, fill: true
})))
const button = (label: string): HTMLButtonElement => document.querySelector(`button[aria-label="${label}"]`)!
const row = (path: string): HTMLButtonElement => host.querySelector(`[data-tree-row="${path}"]`)!
const click = async (element: HTMLElement) => act(async () => element.click())
const context = async (element: HTMLElement) => { await act(async () => { element.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })) }) }
const menuItem = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((item) => item.textContent?.startsWith(label))!
const input = (): HTMLInputElement => host.querySelector('form input')!
async function name(value: string): Promise<void> {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), value)
    input().dispatchEvent(new Event('input', { bubbles: true }))
  })
}

describe('file tree creation', () => {
  it('opens the target under a collapsed directory, keeps conflicting input and opens the new file in edit mode', async () => {
    await render()
    await context(row(nested))
    await click(menuItem('fileTreeNewFile'))
    expect(row(nested).getAttribute('aria-expanded')).toBe('true')
    expect(document.activeElement).toBe(input())
    await name('.env')
    createFile.mockResolvedValueOnce({ ok: false, code: 'already_exists', message: 'exists' })
    await click(button('fileTreeCreateConfirm'))
    expect(input().value).toBe('.env')
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('fileTreeCreateExists')
    expect(onPreviewFile).not.toHaveBeenCalled()
    await name('.env.local')
    await click(button('fileTreeCreateConfirm'))
    expect(createFile).toHaveBeenLastCalledWith({ workspaceRoot: base, path: 'src/.env.local', requireExistingParent: true })
    expect(onPreviewFile).toHaveBeenCalledWith(`${nested}/.env.local`, base, true)
    expect(row(`${nested}/.env.local`)).not.toBeNull()
  })

  it('creates a folder from blank space at the root, selects it and uses it for the next creation', async () => {
    await render()
    await click(row(nested))
    await context(host.querySelector('[role="tree"]')!)
    await click(menuItem('fileTreeNewDirectory'))
    await name('config')
    await click(button('fileTreeCreateConfirm'))
    expect(createFolder).toHaveBeenCalledWith({ workspaceRoot: base, path: 'config' })
    expect(row(`${base}/config`).getAttribute('aria-selected')).toBe('true')
    expect(row(`${base}/config`).getAttribute('aria-expanded')).toBe('true')
    expect(document.activeElement).toBe(row(`${base}/config`))
    await click(button('fileTreeNewFile'))
    await name('settings.json')
    await click(button('fileTreeCreateConfirm'))
    expect(createFile).toHaveBeenCalledWith({ workspaceRoot: base, path: 'config/settings.json', requireExistingParent: true })
  })

  it('asks which root to use and Escape cancels without writing', async () => {
    await render([extra])
    const trigger = button('fileTreeNewDirectory')
    await click(trigger)
    expect(input()).toBeNull()
    await click(menuItem('shared'))
    expect(host.querySelector('form code')?.textContent).toBe(`${extra}/`)
    await name('config')
    await act(async () => { input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    expect(input()).toBeNull()
    expect(createFolder).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(trigger)
  })

  it('allows dotfiles and extensionless names, but not paths or invalid names', () => {
    for (const valid of ['.env', 'LICENSE', '开发 配置.ts']) expect(fileTreeCreateNameError(valid)).toBeNull()
    for (const invalid of ['.', '..', 'src/file', 'src\\file', 'CON.txt', 'file.', 'file\u0000']) expect(fileTreeCreateNameError(invalid)).toBe('fileTreeCreateInvalidName')
    expect(fileTreeCreateNameError(' ')).toBe('fileTreeCreateNameRequired')
  })
})
