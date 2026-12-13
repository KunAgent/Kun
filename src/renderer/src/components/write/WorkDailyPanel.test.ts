// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { localNoteDay, type DailyNotesWorkbenchBridge } from '@shared/daily-notes'
import { dailyNotesCopy } from '../../daily-notes/copy'
import { WorkDailyPanel, useWorkTodoCount } from './WorkDailyPanel'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }) }))

const copy = dailyNotesCopy('en')
const id = '00000000-0000-0000-0000-000000000001'
const source = `First note\n- [ ] Same\n- [ ] <!--kun:todo=${id}--> Same [Session](kun://thread/one) !2\n  Context\n  <!--kun:attachment=${id}-->\n- [x] Done`

function setup() {
  const read = vi.fn<DailyNotesWorkbenchBridge['read']>().mockResolvedValue({ markdown: source, revision: 'r1' })
  const save = vi.fn<DailyNotesWorkbenchBridge['save']>().mockResolvedValue({ status: 'saved', revision: 'r2' })
  const cloudStatus = vi.fn().mockResolvedValue({ identity: 'account:1' })
  let changed: Parameters<DailyNotesWorkbenchBridge['onExternalChange']>[0]
  let switched: () => void
  const off = vi.fn()
  const api = {
    read, save, cloudStatus,
    onExternalChange: vi.fn((notify: typeof changed) => { changed = notify; return off }),
    onCloudScopeChanged: (notify: () => void) => { switched = notify; return off }
  }
  vi.stubGlobal('kunGui', { dailyNotes: api })
  return { ...api, off, change: (day = localNoteDay()) => changed({ day, days: [day] }), switch: () => switched() }
}

function Count() {
  return createElement('output', null, useWorkTodoCount())
}

let mount: HTMLDivElement
let root: Root
let api: ReturnType<typeof setup>

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  api = setup()
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})
afterEach(() => {
  act(() => root.unmount())
  mount.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function render(kind: 'todos' | 'notes', active = true) {
  await act(async () => root.render(createElement('div', null,
    createElement(Count), createElement(WorkDailyPanel, { kind, active })
  )))
}
const count = () => mount.querySelector('output')!.textContent
const editor = () => mount.querySelector<HTMLInputElement | HTMLTextAreaElement>('input[type=text], textarea')!
function type(text: string) {
  const input = editor()
  act(() => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!.set!.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
async function submit() {
  await act(async () => mount.querySelector<HTMLButtonElement>('button[type=submit]')!.click())
}
async function enter(options: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key: 'Enter', cancelable: true, bubbles: true, ...options })
  await act(async () => { editor().dispatchEvent(event) })
  return event.defaultPrevented
}
const undo = () => mount.querySelector<HTMLButtonElement>('.work-daily-undo button')

describe('Work daily notebook', () => {
  it('shares a scoped read with the rail, toggles the selected duplicate, and adds against the returned revision', async () => {
    await render('todos')
    expect(api.read).toHaveBeenCalledExactlyOnceWith(localNoteDay(), 'account:1')
    expect(api.onExternalChange).toHaveBeenCalledOnce()
    expect(count()).toBe('2')
    const second = mount.querySelectorAll<HTMLInputElement>('input[type=checkbox]')[1]
    await act(async () => second.click())
    const toggled = source.replace('- [ ] <!--', '- [x] <!--')
    expect(api.save).toHaveBeenCalledWith(localNoteDay(), toggled, 'r1', 'account:1')
    expect(count()).toBe('1')
    type('   ')
    await submit()
    expect(api.save).toHaveBeenCalledOnce()
    type('Next')
    await submit()
    expect(api.save).toHaveBeenLastCalledWith(localNoteDay(), `${toggled}\n- [ ] Next`, 'r2', 'account:1')
    expect(editor().value).toBe('')
    expect(count()).toBe('2')
  })

  it('updates progress, collapses completed tasks, and undoes just the selected duplicate from the saved revision', async () => {
    await render('todos')
    const progress = mount.querySelector('progress')!
    expect([progress.value, progress.max]).toEqual([1, 3])
    const group = mount.querySelector<HTMLButtonElement>('.work-daily-group')!
    act(() => group.click())
    expect(group.getAttribute('aria-expanded')).toBe('false')
    expect(document.getElementById(group.getAttribute('aria-controls')!)?.hidden).toBe(true)
    const normalized = `Extra note\n${source}`
    api.save.mockResolvedValueOnce({ status: 'saved', revision: 'r2', markdown: normalized.replace('- [ ] <!--', '- [x] <!--') })
    await act(async () => mount.querySelectorAll<HTMLInputElement>('input[type=checkbox]')[1].click())
    expect(progress.value).toBe(2)
    expect(count()).toBe('1')
    expect(undo()?.textContent).toBe('workTodoUndo')
    type('Next task in progress')
    await act(async () => undo()!.click())
    expect(api.save).toHaveBeenLastCalledWith(localNoteDay(), normalized, 'r2', 'account:1')
    expect(editor().value).toBe('Next task in progress')
    expect(progress.value).toBe(1)
    expect(count()).toBe('2')
    expect(undo()).toBeNull()
  })

  it('expires undo on an external revision and never replays a conflicting toggle', async () => {
    await render('todos')
    const check = () => mount.querySelector<HTMLInputElement>('input[type=checkbox]')!
    await act(async () => check().click())
    expect(undo()).not.toBeNull()
    api.read.mockResolvedValue({ revision: 'r3', markdown: '- [ ] Other' })
    await act(async () => api.change())
    expect(undo()).toBeNull()
    expect(api.save).toHaveBeenCalledOnce()
    await act(async () => check().click())
    api.save.mockResolvedValueOnce({ status: 'conflict', current: { revision: 'r5', markdown: '- [ ] New task' } })
    await act(async () => undo()!.click())
    expect(undo()).toBeNull()
    expect(mount.textContent).toContain('New task')
    expect(mount.textContent).toContain(copy.streamConflict)
    expect(api.save).toHaveBeenCalledTimes(3)
  })

  it('keeps the task field ready for successive submissions and ignores IME and key repeats', async () => {
    await render('todos')
    type('First')
    await enter({ isComposing: true })
    await enter({ keyCode: 229 })
    await enter({ repeat: true })
    expect(api.save).not.toHaveBeenCalled()
    await submit()
    expect(document.activeElement).toBe(editor())
    type('Second')
    expect(await enter()).toBe(true)
    expect(api.save).toHaveBeenLastCalledWith(localNoteDay(), `${source}\n- [ ] First\n- [ ] Second`, 'r2', 'account:1')
    expect(editor().value).toBe('')
    expect(document.activeElement).toBe(editor())
  })

  it('preserves drafts across panels and appends a note without rewriting Markdown metadata', async () => {
    await render('todos')
    type('Unsent task')
    await render('notes')
    expect(mount.textContent).toContain('First note')
    expect(mount.textContent).not.toContain('<!--kun:')
    type('First line\nSecond line')
    await render('notes', false)
    await render('todos')
    expect(editor().value).toBe('Unsent task')
    await render('notes')
    expect(editor().value).toBe('First line\nSecond line')
    await submit()
    expect(api.save).toHaveBeenCalledWith(localNoteDay(), `${source}\n\nFirst line\nSecond line`, 'r1', 'account:1')
    expect(mount.textContent).toContain('Second line')
    expect(editor().value).toBe('')
  })

  it('keeps unsent text on failure and conflict and uses the latest version only after explicit resubmission', async () => {
    api.save.mockRejectedValueOnce(new Error('internal')).mockResolvedValueOnce({
      status: 'conflict', current: { revision: 'r3', markdown: 'Changed elsewhere' }
    })
    await render('notes')
    type('Draft')
    await submit()
    expect(mount.querySelector('[role=alert]')?.textContent).toBe('workNoteDraftSafe')
    expect(mount.querySelector('button[type=submit]')?.textContent).toBe('workNoteRetry')
    expect(editor().value).toBe('Draft')
    await render('todos')
    expect(mount.querySelector('[role=alert]')).toBeNull()
    await render('notes')
    expect(mount.textContent).toContain('workNoteRetry')
    expect(api.save).toHaveBeenCalledOnce()
    await submit()
    expect(mount.textContent).toContain(copy.streamConflict)
    expect(mount.textContent).toContain('Changed elsewhere')
    expect(editor().value).toBe('Draft')
    expect(count()).toBe('0')
    await submit()
    expect(api.save).toHaveBeenLastCalledWith(localNoteDay(), 'Changed elsewhere\n\nDraft', 'r3', 'account:1')
  })

  it('shows the shortcut, keeps Enter for newlines and only retries the current text', async () => {
    api.save.mockRejectedValueOnce(new Error('offline'))
    await render('notes')
    expect(mount.querySelector('kbd')?.textContent).toContain('Enter')
    expect(mount.textContent).toContain('workNotesRecorded')
    type('Old')
    expect(await enter()).toBe(false)
    await enter({ ctrlKey: true, isComposing: true })
    await enter({ metaKey: true, repeat: true })
    expect(api.save).not.toHaveBeenCalled()
    await enter({ ctrlKey: true })
    expect(mount.textContent).toContain('workNoteRetry')
    type('Updated')
    expect(mount.textContent).not.toContain('workNoteDraftSafe')
    expect(await enter({ metaKey: true })).toBe(true)
    expect(api.save).toHaveBeenLastCalledWith(localNoteDay(), `${source}\n\nUpdated`, 'r1', 'account:1')
    expect(editor().value).toBe('')
    expect(mount.querySelector('.work-daily-meta')?.textContent).toContain('writeSaved')
  })

  it('keeps edits made while saving and applies the server-normalized page to the rail', async () => {
    await render('notes')
    let complete!: () => void
    api.save.mockImplementationOnce(() => new Promise(resolve => {
      complete = () => resolve({ status: 'saved', revision: 'r2', markdown: 'Saved by notebook' })
    }))
    type('Sent')
    await submit()
    type('Next draft')
    await submit()
    expect(api.save).toHaveBeenCalledOnce()
    await act(async () => complete())
    expect(editor().value).toBe('Next draft')
    expect(mount.querySelector('.work-daily-meta')?.textContent).toContain('writeUnsaved')
    expect(mount.textContent).toContain('Saved by notebook')
    expect(count()).toBe('0')
  })

  it('does not expose a remote bridge or read without a confirmed cloud identity', async () => {
    vi.stubGlobal('kunGui', { isRemoteWeb: true, dailyNotes: api })
    await render('todos')
    expect(api.cloudStatus).not.toHaveBeenCalled()
    expect(count()).toBe('0')
    vi.stubGlobal('kunGui', { dailyNotes: api })
    api.cloudStatus.mockRejectedValueOnce(new Error('internal'))
    await render('notes')
    expect(api.read).not.toHaveBeenCalled()
    expect(mount.textContent).toContain(copy.notebookIdentityUnknown)
    await act(async () => mount.querySelector('button')!.click())
    expect(api.read).toHaveBeenCalledOnce()
  })

  it('ignores obsolete read results after account changes and clears the prior draft', async () => {
    await render('notes')
    type('Private')
    let resolve!: (value: { revision: string; markdown: string }) => void
    api.read.mockImplementationOnce(() => new Promise(done => { resolve = done }))
    await act(async () => api.change())
    api.cloudStatus.mockResolvedValue({ identity: 'account:2' })
    api.read.mockResolvedValue({ markdown: 'Other notebook', revision: 'r4' })
    await act(async () => api.switch())
    await act(async () => resolve({ revision: 'r5', markdown: 'Obsolete' }))
    expect(mount.textContent).toContain('Other notebook')
    expect(mount.textContent).not.toContain('Obsolete')
    expect(editor().value).toBe('')
    expect(api.read).toHaveBeenLastCalledWith(localNoteDay(), 'account:2')
  })

  it('updates the badge with no active panel, including at local midnight, and releases subscriptions', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(new Date(2026, 4, 3, 23, 59, 59))
    await render('todos', false)
    expect(count()).toBe('2')
    api.read.mockResolvedValue({ revision: 'r2', markdown: '- [ ] A' })
    await act(async () => api.change())
    expect(count()).toBe('1')
    api.read.mockResolvedValue({ revision: 'r3', markdown: '' })
    await act(async () => { await vi.advanceTimersByTimeAsync(1100) })
    expect(api.read).toHaveBeenLastCalledWith('2026-05-04', 'account:1')
    expect(count()).toBe('0')
    act(() => root.render(null))
    expect(api.off).toHaveBeenCalledTimes(2)
  })
})
