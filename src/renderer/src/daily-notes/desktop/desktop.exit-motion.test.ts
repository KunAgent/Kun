/** @vitest-environment jsdom */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  LIST_EXIT_CLEANUP_MS,
  TODO_COMPLETE_EXIT_DELAY_MS
} from '../../components/sidebar/use-list-exit-motion'
import { mountDesktop } from './desktop-test-fixture'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function mockReducedMotion(reduced: boolean): void {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn((query: string) => ({
      matches: query.includes('prefers-reduced-motion') ? reduced : false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(() => false)
    }))
  })
}

describe('DailyNotesDesktop exit motion', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.useFakeTimers()
    mockReducedMotion(false)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  const main = (): HTMLElement => {
    const el = host.querySelector<HTMLElement>('.dnt-main')
    if (!el) throw new Error('Expected .dnt-main')
    return el
  }

  const button = (name: string, container: ParentNode = host): HTMLButtonElement => {
    const match = [...container.querySelectorAll<HTMLButtonElement>('button')].find((el) =>
      (el.getAttribute('aria-label') ?? (el.querySelector('.dnt-ellipsis')?.textContent || el.textContent))?.trim() === name
    )
    if (!match) throw new Error(`Expected button: ${name}`)
    return match
  }

  const click = async (el: HTMLElement): Promise<void> => {
    await act(async () => {
      el.focus()
      el.click()
    })
  }

  it('shows brief checked feedback delay before sliding out a completed task, then unmounts cleanly', async () => {
    await mountDesktop(root)

    const firstRow = main().querySelector<HTMLElement>('.dnt-row')
    expect(firstRow?.textContent).toContain('Review mockup')

    const checkbox = firstRow!.querySelector<HTMLInputElement>('input[type="checkbox"]')!
    await click(checkbox)

    const exitingWrap = main().querySelector<HTMLElement>('[data-exiting="true"]')
    expect(exitingWrap).not.toBeNull()
    expect(exitingWrap!.style.getPropertyValue('--kun-exit-delay')).toBe(`${TODO_COMPLETE_EXIT_DELAY_MS}ms`)

    const exitingCheckbox = exitingWrap!.querySelector<HTMLInputElement>('input[type="checkbox"]')
    expect(exitingCheckbox?.checked).toBe(true)
    expect(exitingWrap!.querySelector('.dnt-row')?.classList.contains('is-done')).toBe(true)

    act(() => {
      vi.advanceTimersByTime(LIST_EXIT_CLEANUP_MS)
    })
    expect(main().querySelector('[data-exiting="true"]')).not.toBeNull()

    act(() => {
      vi.advanceTimersByTime(TODO_COMPLETE_EXIT_DELAY_MS + 10)
    })
    expect(main().querySelector('[data-exiting="true"]')).toBeNull()
    const [activeSection, completedSection] = [...main().querySelectorAll('.dnt-sections > section')]
    expect(activeSection?.textContent).not.toContain('Review mockup')
    expect(activeSection?.textContent).toContain('Legacy task')
    expect(completedSection?.textContent).toContain('Review mockup')
  })

  it('animates out a moved task and cancels exit cleanly when Undo is clicked', async () => {
    await mountDesktop(root, { initialScope: { kind: 'list', id: 'roadmap' } })

    const rowButton = main().querySelector<HTMLButtonElement>('.dnt-task-button')!
    await click(rowButton)
    await click(button('Move to list'))
    const picker = host.querySelector<HTMLElement>('.dnt-popover[role="dialog"]')!
    await click(button('Reading', picker))

    const exitingWrap = main().querySelector<HTMLElement>('[data-exiting="true"]')
    expect(exitingWrap).not.toBeNull()
    expect(exitingWrap!.textContent).toContain('Review mockup')

    await click(button('Undo', main()))

    expect(main().querySelector('[data-exiting="true"]')).toBeNull()
    expect(main().querySelectorAll('.dnt-task-button')).toHaveLength(1)
    expect(main().textContent).toContain('Review mockup')
  })

  it('removes a completed task immediately when prefers-reduced-motion is enabled', async () => {
    mockReducedMotion(true)
    await mountDesktop(root)

    const firstCheckbox = main().querySelector<HTMLInputElement>('.dnt-row input[type="checkbox"]')!
    await click(firstCheckbox)

    expect(main().querySelector('[data-exiting="true"]')).toBeNull()
    const [activeSection] = [...main().querySelectorAll('.dnt-sections > section')]
    expect(activeSection?.textContent).not.toContain('Review mockup')
  })
})
