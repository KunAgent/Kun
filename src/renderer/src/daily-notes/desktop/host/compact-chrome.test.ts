/** @vitest-environment jsdom */
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { compactToolbarCopy } from '../../compact-toolbar'
import { CompactNoteChrome, type CompactChromeModel } from './compact-chrome'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const copy = compactToolbarCopy('en')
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
})

function model(overrides: Partial<CompactChromeModel> = {}): CompactChromeModel {
  return {
    locale: 'en',
    surface: 'window',
    dateLabel: 'Dec 1',
    selectedDay: '2026-12-01',
    today: '2026-12-01',
    viewMode: 'page',
    busy: false,
    page: { status: 'saved' },
    cloud: null,
    capabilities: { configure: false, privacy: false, recovery: false, retry: false },
    pinned: false,
    canPin: false,
    canDock: false,
    operations: {},
    ...overrides
  }
}

async function mount(input: CompactChromeModel): Promise<void> {
  await act(async () => {
    root.render(h(CompactNoteChrome, input))
  })
}

function byLabel(label: string): HTMLButtonElement | undefined {
  return [...host.querySelectorAll<HTMLButtonElement>('button')]
    .find(button => button.getAttribute('aria-label') === label)
}

describe('compact note chrome', () => {
  it('shows no control the host cannot perform', async () => {
    await mount(model())
    expect(byLabel(copy.toolbar.dock)).toBeUndefined()
    expect(byLabel(copy.toolbar.openDesktop)).toBeUndefined()
    expect(byLabel(copy.toolbar.collapse)).toBeUndefined()
    expect(byLabel(copy.toolbar.pin)).toBeUndefined()
    expect(byLabel(copy.toolbar.more)).toBeUndefined()
    expect(byLabel(copy.toolbar.listLabel)).toBeDefined()
  })

  it('renders the real actions once the host can perform them', async () => {
    const dock = () => undefined
    const openDesktop = () => undefined
    const pin = () => undefined
    await mount(model({
      canPin: true,
      canDock: true,
      operations: { onDockToWorkbench: dock, onOpenDesktop: openDesktop, onTogglePin: pin }
    }))
    expect(byLabel(copy.toolbar.dock)).toBeUndefined()
    await act(async () => byLabel(copy.toolbar.more)?.click())
    expect(byLabel(copy.toolbar.dock)).toBeDefined()
    expect(byLabel(copy.toolbar.openDesktop)).toBeDefined()
    expect(byLabel(copy.toolbar.pin)).toBeDefined()
    // The standalone window never offers the docked-only collapse action.
    expect(byLabel(copy.toolbar.collapse)).toBeUndefined()
  })

  it('keeps the docked column single-chrome with its own actions', async () => {
    await mount(model({
      surface: 'docked',
      operations: { onCollapseQuickNote: () => undefined, onOpenDesktop: () => undefined }
    }))
    expect(byLabel(copy.toolbar.collapse)).toBeDefined()
    expect(byLabel(copy.toolbar.openDesktop)).toBeDefined()
    expect(byLabel(copy.toolbar.dock)).toBeUndefined()
  })

  it('reports the local save state without touching cloud state', async () => {
    await mount(model({ page: { status: 'conflict' } }))
    expect(host.querySelector('[data-local-save]')?.getAttribute('data-local-save')).toBe('conflict')

    await mount(model({ originalOpen: true, page: { status: 'saved' } }))
    expect(host.querySelector('[data-local-save]')?.getAttribute('data-local-save')).toBe('saved')
  })

  it('never prints a raw IPC rejection', async () => {
    await mount(model({
      cloud: {
        identity: 'account-1',
        signedIn: true,
        enabled: true,
        pending: 2,
        conflicts: [],
        recovery: 0,
        omitted: 0,
        pause: null,
        lastSync: null
      },
      cloudError: new Error("Error invoking remote method 'daily-notes:cloud-status': todo_sync_paused")
    }))
    expect(host.textContent ?? '').not.toContain('Error invoking remote method')
  })

  it('shows the view mode it is actually in', async () => {
    await mount(model({ viewMode: 'quadrants' }))
    expect(byLabel(copy.toolbar.viewQuadrants)?.getAttribute('aria-pressed')).toBe('true')
    expect(byLabel(copy.toolbar.listLabel)?.getAttribute('aria-pressed')).toBe('false')
  })

  it('keeps the date and local status in notes, without to-do views', async () => {
    await mount(model({ originalOpen: true, onPreviousDay: () => undefined }))
    expect(byLabel(copy.toolbar.notes)?.getAttribute('aria-pressed')).toBe('true')
    expect(byLabel(copy.toolbar.previousDay)).toBeDefined()
    expect(byLabel(copy.toolbar.listLabel)).toBeUndefined()
    expect(host.querySelector('[data-local-save="saved"]')).not.toBeNull()
  })

  it('keeps only the title bar when note task detail is open', async () => {
    await mount(model({ originalOpen: true, detailOpen: true, onPreviousDay: () => undefined }))
    expect(byLabel(copy.toolbar.notes)?.getAttribute('aria-pressed')).toBe('true')
    expect(byLabel(copy.toolbar.previousDay)).toBeUndefined()
    expect(byLabel(copy.toolbar.listLabel)).toBeUndefined()
    expect(host.querySelector('[data-local-save]')).toBeNull()
  })
})
