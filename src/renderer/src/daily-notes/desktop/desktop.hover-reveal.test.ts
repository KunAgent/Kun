/** @vitest-environment jsdom */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountDesktop } from './desktop-test-fixture'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe('DailyNotesDesktop hover-reveal row actions', () => {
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

  function one<T extends HTMLElement>(selector: string, container: ParentNode = host): T {
    const element = container.querySelector<T>(selector)
    if (!element) throw new Error(`Expected ${selector}`)
    return element
  }

  function button(name: string, container: ParentNode = host): HTMLButtonElement {
    const match = [...container.querySelectorAll<HTMLButtonElement>('button')].find(element =>
      (element.getAttribute('aria-label') ?? (element.querySelector('.dnt-ellipsis')?.textContent || element.textContent))?.trim() === name)
    if (!match) throw new Error(`Expected button: ${name}`)
    return match
  }

  async function click(element: HTMLElement): Promise<void> {
    await act(async () => { element.focus(); element.click() })
  }

  function press(element: HTMLElement, key: string): KeyboardEvent {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
    act(() => { element.dispatchEvent(event) })
    return event
  }

  const main = () => one('.dnt-main')
  const picker = () => one('.dnt-popover[role="dialog"]')
  const search = () => one<HTMLInputElement>('input[type="search"]', picker())

  it('moves a task directly from a row quick action without opening the medium drawer and supports undo', async () => {
    const { onChange } = await mountDesktop(root, { layout: 'medium', initialScope: { kind: 'list', id: 'roadmap' } })
    const row = one('.dnt-row', main())
    const moveTrigger = button('Move to list: Review mockup', row)

    expect(row.getAttribute('data-has-actions')).toBe('true')
    expect(row.getAttribute('data-has-meta')).toBe('false')
    expect(row.getAttribute('data-actions-open')).toBeNull()

    await click(moveTrigger)

    expect(host.querySelector('.dnt-inspector')).toBeNull()
    expect(row.getAttribute('data-actions-open')).toBe('true')
    expect(moveTrigger.getAttribute('aria-expanded')).toBe('true')
    expect(moveTrigger.getAttribute('aria-controls')).toBe(picker().id)
    expect(document.activeElement).toBe(search())

    await click(button('Reading', picker()))

    expect(onChange).toHaveBeenLastCalledWith({ type: 'move-task', taskId: 'review', listId: 'reading', expectedListId: 'roadmap' })
    expect(host.querySelector('.dnt-popover')).toBeNull()
    expect(main().querySelectorAll('.dnt-task-button')).toHaveLength(0)

    await click(button('Undo', main()))
    expect(onChange).toHaveBeenLastCalledWith({ type: 'move-task', taskId: 'review', listId: 'roadmap', expectedListId: 'reading' })
    expect(main().querySelectorAll('.dnt-task-button')).toHaveLength(1)
  })

  it('edits task tags directly from a row quick action and restores focus on Escape without marking inspector buttons open', async () => {
    const { onChange } = await mountDesktop(root, { layout: 'wide' })
    await click(one('.dnt-task-button', main()))

    const secondRow = main().querySelectorAll<HTMLElement>('.dnt-row')[1]!
    expect(secondRow.getAttribute('data-has-meta')).toBe('true')
    const tagsTrigger = button('Edit task tags: Legacy task', secondRow)
    const inspectorTags = button('Edit task tags', one('.dnt-inspector'))

    await click(tagsTrigger)

    expect(secondRow.getAttribute('data-actions-open')).toBe('true')
    expect(tagsTrigger.getAttribute('aria-expanded')).toBe('true')
    expect(inspectorTags.getAttribute('aria-expanded')).toBe('false')

    const urgentCheckbox = [...picker().querySelectorAll<HTMLInputElement>('input[type="checkbox"]')]
      .find(item => item.labels?.[0]?.textContent === 'Urgent')!
    await click(urgentCheckbox)

    expect(onChange).toHaveBeenLastCalledWith({ type: 'set-task-tags', taskId: 'legacy', tagIds: ['urgent'] })
    expect(secondRow.textContent).toContain('Urgent')

    press(search(), 'Escape')
    expect(host.querySelector('.dnt-popover')).toBeNull()
    expect(secondRow.getAttribute('data-actions-open')).toBeNull()
    expect(document.activeElement).toBe(tagsTrigger)
  })

  it('places quadrant switchers and management row controls inside hover-reveal action containers', async () => {
    const { onQuadrant } = await mountDesktop(root, { layout: 'wide' })
    await click(button('Quadrants'))

    const quadrantRow = one('.dnt-quadrant-row', main())
    const select = one<HTMLSelectElement>('.dnt-row-actions select[aria-label="Quadrant: Review mockup"]', quadrantRow)
    await act(async () => { select.value = '2'; select.dispatchEvent(new Event('change', { bubbles: true })) })
    expect(onQuadrant).toHaveBeenCalledWith(expect.objectContaining({ id: 'review' }), 2)

    await click(button('Manage tags', one('.dnt-side')))
    const manageModal = one<HTMLDialogElement>('dialog[open]')
    expect(manageModal.querySelectorAll('.dnt-manage-actions .dnt-manage-action').length).toBeGreaterThanOrEqual(6)
  })
})
