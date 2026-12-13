/** @vitest-environment jsdom */
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountDesktop, organization, slots, tasks, today } from './desktop-test-fixture'
import { DesktopNoteSurface, type DesktopHostProps } from './host/desktop-host'
import { toBatchTask } from './host/task-batch'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.restoreAllMocks()
})

function one<T extends HTMLElement>(selector: string, container: ParentNode = host) {
  const element = container.querySelector<T>(selector)
  if (!element) throw new Error(`Expected ${selector}`)
  return element
}

function button(name: string, container: ParentNode = host) {
  const match = [...container.querySelectorAll<HTMLButtonElement>('button')].find(element =>
    (element.getAttribute('aria-label') ?? (element.querySelector('.dnt-ellipsis')?.textContent || element.textContent))?.trim() === name)
  if (!match) throw new Error(`Expected button: ${name}`)
  return match
}

async function click(element: HTMLElement) {
  await act(async () => { element.focus(); element.click() })
}

async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function press(element: HTMLElement, key: string, shiftKey = false) {
  const event = new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true })
  act(() => { element.dispatchEvent(event) })
  return event
}

const sidebar = () => one('.dnt-side')
const main = () => one('.dnt-main')
const modal = () => one<HTMLDialogElement>('dialog[open]')
const picker = () => one('.dnt-popover[role="dialog"]')
const search = () => one<HTMLInputElement>('input[type="search"]', picker())
const rows = () => [...main().querySelectorAll('.dnt-task-button strong')].map(element => element.textContent)

describe('DailyNotesDesktop', () => {
  it('uses journal dates, skips descendants, and gives older unclassified tasks to Inbox', async () => {
    await mountDesktop(root)
    expect(rows()).toEqual(['Review mockup', 'Legacy task'])
    await click(button('Next 7 days', sidebar()))
    expect(rows()).toEqual(['Review mockup', 'Legacy task', 'Compile notes'])
    await click(button('Inbox', sidebar()))
    expect(rows()).toEqual(['Legacy task', 'Done task'])
    await click(button('Completed', sidebar()))
    expect(rows()).toEqual(['Done task'])
    await click(button('Work', sidebar()))
    expect(button('Roadmap', sidebar()).closest('[hidden]')).not.toBeNull()
  })

  it('uses tag intersection across lists, shows no results, and clearing does not write', async () => {
    const { onChange } = await mountDesktop(root)
    await click(button('Design', sidebar()))
    await click(button('Review', sidebar()))
    expect(rows()).toEqual(['Review mockup', 'Compile notes'])
    expect(main().textContent).toContain('Work / Roadmap')
    expect(main().textContent).toContain('Personal / Reading')
    await click(button('Urgent', sidebar()))
    expect(rows()).toEqual([])
    expect(main().textContent).toContain('No tasks match these filters')
    await click(button('Clear tags', main()))
    expect(rows()).toContain('Legacy task')
    expect(onChange).not.toHaveBeenCalled()
  })

  it('searches by group and commits on activation, with Undo preserving tags and day', async () => {
    const { onChange } = await mountDesktop(root, { initialScope: { kind: 'list', id: 'roadmap' } })
    await click(one('.dnt-task-button'))
    const trigger = button('Move to list')
    await click(trigger)
    expect(picker().getAttribute('aria-modal')).toBeNull()
    expect(trigger.getAttribute('aria-controls')).toBe(picker().id)
    expect(document.activeElement).toBe(search())
    expect(picker().textContent).toContain('Current list: Work / Roadmap')
    expect(button('Roadmap', picker()).disabled).toBe(true)
    await click(button('Roadmap', picker()))
    expect(onChange).not.toHaveBeenCalled()
    await type(search(), 'pERsonal')
    expect(picker().querySelectorAll('.dnt-destination')).toHaveLength(1)
    const destination = button('Reading', picker())
    expect(press(search(), 'ArrowDown').defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(destination)
    // jsdom does not synthesize native Enter-to-click on buttons.
    await click(destination)
    expect(onChange).toHaveBeenLastCalledWith({ type: 'move-task', taskId: 'review', listId: 'reading', expectedListId: 'roadmap' })
    expect(rows()).toEqual([])
    expect(document.activeElement).toBe(trigger)
    expect(one('.dnt-inspector').textContent).toContain('Personal / Reading')
    expect(one('time', one('.dnt-inspector')).getAttribute('datetime')).toBe(today)
    await click(button('Undo', main()))
    expect(onChange).toHaveBeenLastCalledWith({ type: 'move-task', taskId: 'review', listId: 'roadmap', expectedListId: 'reading' })
    expect(rows()).toEqual(['Review mockup'])
    expect(main().textContent).toContain('Design')
  })

  it('keeps a pending or rejected move visible, then supports keyboard and outside dismissal', async () => {
    const { onChange } = await mountDesktop(root)
    let settle!: (ok: boolean) => void
    onChange.mockReturnValueOnce(new Promise(resolve => { settle = resolve }))
    await click(one('.dnt-task-button'))
    const trigger = button('Move to list')
    await click(trigger)
    const reading = button('Reading', picker())
    await click(reading)
    expect(picker().textContent).toContain('Saving')
    press(reading, 'Escape')
    await click(reading)
    act(() => { main().dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })) })
    expect(onChange).toHaveBeenCalledTimes(1)
    await act(async () => settle(false))
    expect(one('[role="alert"]', picker()).textContent).toContain('Could not save')
    expect(main().querySelector('.dnt-toast')).toBeNull()
    expect(picker().textContent).toContain('Current list: Work / Roadmap')
    expect(press(search(), 'Tab', true).defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(trigger)
    await click(trigger)
    expect(press(search(), 'Tab').defaultPrevented).toBe(false)
    act(() => button('Edit task tags').focus())
    expect(host.querySelector('.dnt-popover')).toBeNull()
    expect(document.activeElement).toBe(button('Edit task tags'))
    await click(trigger)
    act(() => { main().dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })) })
    expect(host.querySelector('.dnt-popover')).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })

  it('flips and clamps to the rail, then follows inspector scroll', async () => {
    await mountDesktop(root)
    await click(one('.dnt-task-button'))
    const rect = (x: number, y: number, w: number, ht: number) => DOMRect.fromRect({ x, y, width: w, height: ht })
    const trigger = button('Move to list')
    vi.spyOn(one('.dnt-shell'), 'getBoundingClientRect').mockReturnValue(rect(100, 20, 520, 380))
    const inspector = one('.dnt-inspector')
    vi.spyOn(inspector, 'getBoundingClientRect').mockReturnValue(rect(300, 72, 320, 328))
    const anchorRect = vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue(rect(308, 348, 304, 32))
    await click(trigger)
    const panel = picker()
    Object.defineProperty(panel, 'scrollHeight', { configurable: true, value: 140 })
    vi.spyOn(panel, 'getBoundingClientRect').mockReturnValue(rect(0, 0, 292, 140))
    act(() => { inspector.dispatchEvent(new Event('scroll')) })
    expect(panel.style.left).toBe('320px')
    expect(panel.style.top).toBe('202px')
    expect(panel.style.maxHeight).toBe('264px')
    anchorRect.mockReturnValue(rect(308, 95, 304, 32))
    act(() => { inspector.dispatchEvent(new Event('scroll')) })
    expect(panel.style.top).toBe('133px')
    expect(panel.style.maxHeight).toBe('261px')
  })

  it('remounts notebook state before a stale selection or pending move can affect the next scope', async () => {
    const { onChange, rerender } = await mountDesktop(root, { notebookScopeKey: 'a' })
    let settle!: (ok: boolean) => void
    onChange.mockReturnValueOnce(new Promise(resolve => { settle = resolve }))
    await click(one('.dnt-task-button'))
    await click(button('Move to list'))
    const staleDestination = button('Reading', picker())
    await click(staleDestination)
    const nextWrite = vi.fn().mockReturnValue(true)
    await rerender({ notebookScopeKey: 'b', organization: structuredClone(organization), onOrganizationChange: nextWrite })
    await click(staleDestination)
    await act(async () => settle(true))
    expect(nextWrite).not.toHaveBeenCalled()
    expect(host.querySelector('.dnt-popover, [data-detail-id], .dnt-toast')).toBeNull()
    await click(one('.dnt-task-button'))
    await click(button('Move to list'))
    const unsubmittedDestination = button('Reading', picker())
    const thirdWrite = vi.fn().mockReturnValue(true)
    await rerender({ notebookScopeKey: 'c', organization: structuredClone(organization), onOrganizationChange: thirdWrite })
    await click(unsubmittedDestination)
    expect(nextWrite).not.toHaveBeenCalled()
    expect(thirdWrite).not.toHaveBeenCalled()
    await click(one('.dnt-task-button'))
    await click(button('Move to list'))
    await click(button('Reading', picker()))
    expect(thirdWrite).toHaveBeenCalledTimes(1)
  })

  it('keeps management creation, rename and destructive confirmations separate from the detail picker', async () => {
    const { onChange } = await mountDesktop(root, { initialScope: { kind: 'list', id: 'roadmap' } })
    await click(button('New tag', sidebar()))
    await type(one('input', modal()), 'Planning')
    await click(button('Save', modal()))
    expect(onChange).toHaveBeenLastCalledWith({ type: 'create-tag', name: 'Planning' })
    await click(button('Manage tags', sidebar()))
    await click(button('Rename: Planning', modal()))
    await type(one('input', modal()), 'Planning review')
    await click(button('Save', modal()))
    expect(onChange).toHaveBeenLastCalledWith({ type: 'rename-tag', id: 'new-tag', name: 'Planning review' })
    await click(button('Delete: Design', modal()))
    expect(modal().textContent).toContain('This tag will be removed from tasks')
    await click(button('Delete', modal()))
    expect(onChange).toHaveBeenLastCalledWith({ type: 'delete-tag', id: 'design' })
    await click(button('Close', modal()))
    expect(main().textContent).not.toContain('Design')
    await click(button('Manage lists and groups', sidebar()))
    await click(button('Dissolve group: Work', modal()))
    expect(modal().textContent).toContain('No lists or tasks will be deleted')
    await click(button('Dissolve group', modal()))
    expect(onChange).toHaveBeenLastCalledWith({ type: 'delete-group', id: 'work' })
    await click(button('Delete: Roadmap', modal()))
    const cancel = button('Cancel', modal())
    expect(document.activeElement).toBe(cancel)
    expect(modal().textContent).toContain('Its tasks will move to Inbox')
    press(cancel, 'Escape')
    expect(onChange).toHaveBeenLastCalledWith({ type: 'delete-group', id: 'work' })
    await click(button('Delete: Roadmap', modal()))
    onChange.mockReturnValueOnce(false)
    await click(button('Delete', modal()))
    expect(one('[role="alert"]', modal()).textContent).toContain('Could not save')
    expect(rows()).toEqual(['Review mockup'])
    await click(button('Delete', modal()))
    expect(onChange).toHaveBeenLastCalledWith({ type: 'delete-list', id: 'roadmap' })
    await click(button('Close', modal()))
    expect(main().textContent).toContain('Inbox')
    expect(rows()).toContain('Review mockup')
  })

  it('writes tag toggles immediately and preserves committed tags when either write fails', async () => {
    const { onChange, onCreate } = await mountDesktop(root)
    await click(one('.dnt-task-button'))
    const trigger = button('Edit task tags')
    await click(trigger)
    const byTag = (name: string) => [...picker().querySelectorAll<HTMLInputElement>('input[type="checkbox"]')]
      .find(item => item.labels?.[0]?.textContent === name)!
    expect(byTag('Design').checked).toBe(true)
    onChange.mockReturnValueOnce(false)
    await click(byTag('Urgent'))
    expect(byTag('Urgent').checked).toBe(false)
    expect(one('[role="alert"]', picker()).textContent).toContain('Could not save')
    await click(byTag('Urgent'))
    expect(onChange).toHaveBeenLastCalledWith({ type: 'set-task-tags', taskId: 'review', tagIds: ['design', 'review', 'urgent'] })
    expect(byTag('Urgent').checked).toBe(true)
    await type(search(), ' Planning ')
    const create = button('Create and select “Planning”', picker())
    onCreate.mockReturnValueOnce(false)
    await click(create)
    expect(one('[role="alert"]', picker()).textContent).toContain('Could not create')
    expect(trigger.textContent).not.toContain('Planning')
    expect(search().value).toBe(' Planning ')
    await click(create)
    expect(onCreate).toHaveBeenLastCalledWith({ taskId: 'review', name: 'Planning' })
    expect(byTag('Planning').checked).toBe(true)
    expect(byTag('Design').checked && byTag('Review').checked && byTag('Urgent').checked).toBe(true)
    await click(byTag('Review'))
    expect(onChange).toHaveBeenLastCalledWith({ type: 'set-task-tags', taskId: 'review', tagIds: ['design', 'urgent', 'new:Planning'] })
    press(search(), 'Escape')
    expect(document.activeElement).toBe(trigger)
    expect(trigger.textContent).toContain('Planning')
  })

  it('keeps the medium drawer open on picker Escape and returns focus on drawer Escape', async () => {
    await mountDesktop(root, { layout: 'medium' })
    const trigger = one('.dnt-task-button')
    await click(trigger)
    const drawer = one('.dnt-inspector[aria-modal="true"]')
    const close = button('Close', drawer)
    const tags = button('Edit task tags', drawer)
    expect(document.activeElement).toBe(close)
    press(close, 'Tab', true)
    expect(document.activeElement).toBe(tags)
    await click(tags)
    press(search(), 'Escape')
    expect(host.querySelector('.dnt-popover')).toBeNull()
    expect(document.activeElement).toBe(tags)
    expect(drawer.isConnected).toBe(true)
    await click(tags)
    const backdrop = one('.dnt-drawer-backdrop')
    act(() => { backdrop.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })); backdrop.click() })
    expect(host.querySelector('.dnt-popover')).toBeNull()
    expect(drawer.isConnected).toBe(true)
    press(tags, 'Escape')
    expect(host.querySelector('.dnt-inspector')).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })

  it('does not offer in-place creation before the host provides create-and-select', async () => {
    await mountDesktop(root, { onCreateAndSelectTaskTag: undefined })
    await click(one('.dnt-task-button'))
    await click(button('Edit task tags'))
    await type(search(), 'Planning')
    expect(picker().querySelector('button[type="submit"]')).toBeNull()
    expect(picker().textContent).toContain('No matching tags')
  })

  it('changes date order only in the view and renders quick-note collapse only when wired in expanded layouts', async () => {
    const { onChange, onAdd, rerender } = await mountDesktop(root, { initialScope: { kind: 'all' } })
    expect(host.querySelector('[aria-label="Collapse to Quick Note"]')).toBeNull()
    const sort = button('By date', main())
    expect(rows()).toEqual(['Review mockup', 'Legacy task', 'Compile notes', 'Outside this week', 'Done task'])
    await click(sort)
    expect(sort.getAttribute('aria-pressed')).toBe('true')
    expect(rows()).toEqual(['Outside this week', 'Compile notes', 'Review mockup', 'Legacy task', 'Done task'])
    await click(sort)
    expect(rows()[0]).toBe('Review mockup')
    expect(onChange).not.toHaveBeenCalled()
    expect(onAdd).not.toHaveBeenCalled()
    const onCollapseToQuickNote = vi.fn().mockReturnValue(true)
    await rerender({ onCollapseToQuickNote, nativeWindowControls: h('button', { 'aria-label': 'Native control' }) })
    expect(button('Native control').closest('.dnt-brand')).not.toBeNull()
    await click(button('Collapse to Quick Note'))
    expect(onCollapseToQuickNote).toHaveBeenCalledOnce()
    await rerender({ onCollapseToQuickNote, layout: 'medium' })
    await click(button('Collapse to Quick Note'))
    expect(onCollapseToQuickNote).toHaveBeenCalledTimes(2)
  })

  it('keeps the wide inspector mounted with or without a selection and groups Today by completion', async () => {
    await mountDesktop(root, { tasks: [...tasks, { ...tasks[4]!, id: 'done-today', day: today, text: 'Done today' }] })
    const rail = one('.dnt-inspector')
    expect(rail.textContent).toContain('Select a task to see its details.')
    const [pending, completed] = main().querySelectorAll<HTMLElement>('.dnt-date-section')
    expect(pending?.textContent).toContain('To do')
    expect(pending?.textContent).toContain('1 of 3 completed')
    expect(completed?.textContent).toContain('Done today')
    expect(pending?.textContent).not.toContain('Done today')
    await click(one('[data-task-id="review"]'))
    expect(one('.dnt-inspector')).toBe(rail)
    expect(rail.querySelector('[data-detail-id="review"]')).not.toBeNull()
    await click(button('Close', rail))
    expect(one('.dnt-inspector')).toBe(rail)
    expect(rail.textContent).toContain('Select a task to see its details.')
    const toggle = button('Task navigation')
    await click(toggle)
    expect(sidebar().hidden).toBe(true)
    expect(one('.dnt-inspector')).toBe(rail)
    await click(toggle)
    expect(sidebar().hidden).toBe(false)
  })

  it('shows full Today progress even when no tasks are left to do', async () => {
    await mountDesktop(root, { tasks: [{ ...tasks[0]!, done: true }] })
    expect(main().querySelector('.dnt-section-progress')?.textContent).toBe('1 of 1 completed')
  })

  it('links to earlier open tasks without mutating them', async () => {
    const { onChange, onToggle } = await mountDesktop(root, {
      tasks: [...tasks, { ...tasks[4]!, id: 'earlier-open', done: false, text: 'Earlier open task' }]
    })
    expect(main().textContent).toContain('1 open task from earlier days')
    await click(button('View earlier tasks'))
    expect(rows()).toEqual(['Earlier open task'])
    expect(document.activeElement).toBe(main().querySelector('h1'))
    expect(main().querySelector('.dnt-add')).toBeNull()
    expect(onChange).not.toHaveBeenCalled()
    expect(onToggle).not.toHaveBeenCalled()
  })

  it('lets the user write the next draft while saving and ignores duplicate submits', async () => {
    const { onAdd } = await mountDesktop(root)
    let finish!: (saved: boolean) => void
    onAdd.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    const input = one<HTMLInputElement>('.dnt-add input')
    const submit = button('Add task', main())
    await type(input, '  First task  ')
    await click(submit)
    expect(document.activeElement).toBe(input)
    expect(input.disabled || input.readOnly).toBe(false)
    expect(submit.disabled).toBe(true)
    await type(input, 'Next task')
    await act(async () => { input.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) })
    expect(onAdd).toHaveBeenCalledExactlyOnceWith({ title: 'First task', day: today, listId: null })
    await act(async () => { finish(true) })
    expect(input.value).toBe('Next task')
    expect(submit.disabled).toBe(false)
    await click(submit)
    expect(onAdd).toHaveBeenLastCalledWith({ title: 'Next task', day: today, listId: null })
    expect(input.value).toBe('')
  })

  it('ignores IME confirmation and retains a draft after a rejected note write', async () => {
    const { onAdd } = await mountDesktop(root)
    onAdd.mockRejectedValueOnce(new Error('write failed'))
    const input = one<HTMLInputElement>('.dnt-add input')
    await type(input, '新待办')
    act(() => { input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })) })
    const confirm = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, isComposing: true })
    act(() => { input.dispatchEvent(confirm) })
    expect(confirm.defaultPrevented).toBe(true)
    expect(onAdd).not.toHaveBeenCalled()
    act(() => { input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })) })
    const legacyConfirm = new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, bubbles: true, cancelable: true })
    act(() => { input.dispatchEvent(legacyConfirm) })
    expect(legacyConfirm.defaultPrevented).toBe(true)
    expect(onAdd).not.toHaveBeenCalled()
    await click(button('Add task', main()))
    expect(onAdd).toHaveBeenCalledOnce()
    expect(input.value).toBe('新待办')
    expect(one('.dnt-error').textContent).toBe('Could not save the change. Try again.')
  })

  it('keeps a saved task in Inbox when filing fails and does not retain its submitted draft', async () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ width: 1180 } as DOMRect)
    const noteTask = { taskId: 'new-task', line: 0, parentLine: null, indent: 0, text: 'Saved task', done: false, quadrant: null }
    let markdown = ''
    const addTask = vi.fn<DesktopHostProps['operations']['addTask']>().mockResolvedValueOnce(null).mockImplementation(async () => {
      markdown = '- [ ] Saved task'
      return toBatchTask(today, noteTask)
    })
    const mutateOrganization = vi.fn().mockResolvedValue({ status: 'rejected', code: 'list-not-found' })
    const hostProps: DesktopHostProps = {
      locale: 'en-US', today, selected: '2026-11-29', surface: 'window', identity: 'test-scope',
      days: [], loading: false, viewMode: 'page', dateLabel: today, chrome: {},
      cloud: { status: null, capabilities: {} },
      organizationBridge: {
        readOrganization: async () => ({ ...organization, revision: 1 }), mutateOrganization
      },
      readNote: async day => ({ markdown: day === today ? markdown : '', revision: 'note-1' }),
      canWriteDay: () => true,
      parseTasks: value => value ? [noteTask] : [],
      slots: { ...slots, renderCompact: () => null },
      operations: { addTask, toggleTask: async () => true, changeQuadrant: async () => true,
        changeView: async () => true, beforeResize: async () => true, pinned: false, canPin: false, canDock: false }
    }
    await act(async () => { root.render(h(DesktopNoteSurface, hostProps)) })
    await click(button('Roadmap', sidebar()))
    const input = one<HTMLInputElement>('.dnt-add input')
    await type(input, 'Saved task')
    const submit = button('Add task', main())
    await click(submit)
    expect(input.value).toBe('Saved task')
    expect(one('.dnt-error').textContent).toBe('Could not save the change. Try again.')
    expect(mutateOrganization).not.toHaveBeenCalled()

    await click(submit)
    expect(addTask).toHaveBeenCalledTimes(2)
    expect(addTask).toHaveBeenLastCalledWith({ title: 'Saved task', day: today, listId: 'roadmap' })
    expect(mutateOrganization).toHaveBeenCalledWith(expect.objectContaining({
      mutation: { kind: 'set-task-organization', taskId: 'new-task', listId: 'roadmap' }
    }))
    expect(input.value).toBe('')
    expect(one('.dnt-error').textContent).toBe('Task saved to Inbox. It could not be added to the selected list.')
    await act(async () => { input.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) })
    expect(addTask).toHaveBeenCalledTimes(2)
    await click(button('Inbox', sidebar()))
    expect(rows()).toEqual(['Saved task'])
  })

  it('keeps host quick-add, check, quadrant and calendar slots connected', async () => {
    const { onAdd, onToggle, onQuadrant, onChange } = await mountDesktop(root)
    await type(one('.dnt-add input'), '  Follow up  ')
    await click(button('Add task', main()))
    expect(onAdd).toHaveBeenCalledWith({ title: 'Follow up', day: today, listId: null })
    await click(one('input[aria-label="Complete: Review mockup"]', main()))
    expect(onToggle).toHaveBeenCalledWith(expect.objectContaining({ id: 'review' }), true)
    await click(button('Quadrants'))
    expect(one('[data-quadrant="unassigned"]').textContent).toContain('Review mockup')
    expect(main().textContent).not.toContain('By date')
    const quadrant = one<HTMLSelectElement>('select[aria-label="Quadrant: Review mockup"]')
    await act(async () => { quadrant.value = '1'; quadrant.dispatchEvent(new Event('change', { bubbles: true })) })
    expect(onQuadrant).toHaveBeenCalledWith(expect.objectContaining({ id: 'review', day: today }), 1)
    expect(one('[data-quadrant="1"]').textContent).toContain('Review mockup')
    expect(onChange).not.toHaveBeenCalled()
    await click(button('Calendar'))
    await click(button('Open calendar task'))
    expect(one('[data-detail-id="compile"]').textContent).toBe('2026-12-06')
  })
})
