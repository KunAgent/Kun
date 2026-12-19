// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createElement, type ComponentProps } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { NormalizedThread } from '../../agent/types'
import { ThreadRow } from './SidebarProjectRows'
import {
  prioritizeSidebarThreadActivity,
  sidebarThreadActivity
} from './sidebar-project-selectors'

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({ t: (key: string) => key })
}))

function thread(id: string): NormalizedThread {
  return {
    id, title: id, workspace: '/tmp/app', model: 'model', mode: 'agent',
    updatedAt: '2026-08-20T00:00:00.000Z'
  }
}

describe('sidebar thread activity indicators', () => {
  it('uses running, failed, completed, scheduled, then read activity priority', () => {
    const items = ['read', 'scheduled', 'completed', 'failed', 'running'].map(thread)
    const context = {
      activeThreadId: null,
      busy: false,
      watchTurnCompletion: { running: true },
      unreadThreadIds: { completed: 'completed' as const, failed: 'failed' as const },
      scheduledThreadActivities: {
        scheduled: { state: 'scheduled' as const, taskCount: 1, nextRunAt: '2099-01-01T00:00:00.000Z', queued: false }
      }
    }

    expect(prioritizeSidebarThreadActivity(items, context).map((item) => item.id)).toEqual([
      'read', 'scheduled', 'completed', 'failed', 'running'
    ])
    expect(sidebarThreadActivity(items[1]!, context)).toBe('scheduled')
  })

  function renderRow(overrides: Partial<ComponentProps<typeof ThreadRow>>) {
    const noOp = vi.fn()
    const root = document.createElement('div')
    root.innerHTML = renderToStaticMarkup(createElement(ThreadRow, {
      thread: thread('indicator'), active: false, deleting: false, locale: 'en-US',
      showRunning: false, showUnread: false, onSelect: noOp, onContextMenu: noOp,
      onPreviewOpen: noOp, onPreviewClose: noOp, onPin: noOp, onRename: noOp,
      onArchive: noOp, onDelete: noOp, onRestore: noOp, ...overrides
    }))
    return root
  }

  it.each(['project', 'folder'] as const)('keeps %s rows free of timestamps and reserves hover for pin and archive', (layout) => {
    const root = renderRow({ layout, showUnread: true })
    expect(root.querySelector('.tabular-nums')).toBeNull()
    expect(root.querySelector('[role="img"][aria-label="sidebarThreadUnread"]')).not.toBeNull()
    const actions = root.querySelectorAll('[class~="group-hover:flex"][class~="group-focus-within:flex"] button')
    expect(Array.from(actions, (button) => button.getAttribute('aria-label')))
      .toEqual(['sidebarThreadPin', 'sidebarThreadArchive'])
    const running = renderRow({ layout, showRunning: true })
    const leadingSelector = layout === 'project' ? '.sidebar-project-leading' : '.sidebar-project-leading-folder'
    const leading = running.querySelector(leadingSelector)
    const spinner = leading?.querySelector('[role="img"][aria-label="sidebarThreadRunning"]')
    expect(spinner).not.toBeNull()
    expect(running.querySelectorAll('[role="img"][aria-label="sidebarThreadRunning"]')).toHaveLength(1)
    expect(spinner?.closest('[class~="group-hover:hidden"]')).toBeNull()
    expect(spinner?.closest('[class~="group-focus-within:hidden"]')).toBeNull()
  })

  it('keeps archived project rows restorable and deletable, and avoids leading spinner conflicts', () => {
    const archived = renderRow({
      layout: 'project',
      thread: { ...thread('archived'), archived: true }
    })
    const actions = archived.querySelectorAll('[class~="group-hover:flex"][class~="group-focus-within:flex"] button')
    expect(Array.from(actions, (button) => button.getAttribute('aria-label')))
      .toEqual(['sidebarThreadRestore', 'sidebarThreadDelete'])

    const deleting = renderRow({ layout: 'project', showRunning: true, deleting: true })
    expect(deleting.querySelector('.sidebar-project-leading .animate-spin')).toBeNull()
    expect(deleting.querySelectorAll('.animate-spin')).toHaveLength(1)

    const waiting = renderRow({ layout: 'project', showRunning: true, showAwaitingInput: true })
    expect(waiting.querySelector('.sidebar-project-leading .animate-spin')).toBeNull()
    expect(waiting.querySelector('[role="img"][aria-label="sidebarThreadAwaitingInput"]')).not.toBeNull()
  })

  it.each(['hover', 'focus-within'])('keeps the running indicator visible when %s swaps the time for actions', (interaction) => {
    const root = renderRow({ showRunning: true })
    const hiddenMeta = `[class~="group-${interaction}:hidden"]`
    const images = root.querySelectorAll('[role="img"][aria-label="sidebarThreadRunning"]')
    expect(images).toHaveLength(1)
    expect(images[0]!.closest(hiddenMeta)).toBeNull()
    expect(root.querySelector('.tabular-nums')?.closest(hiddenMeta)).toBeTruthy()
    const pin = root.querySelector('button[aria-label="sidebarThreadPin"]')
    expect(pin?.closest(`[class~="group-${interaction}:flex"]`)).toBeTruthy()
  })

  it('does not show a second spinner while deleting or replace the waiting indicator', () => {
    const deleting = renderRow({ showRunning: true, deleting: true })
    expect(deleting.querySelectorAll('.animate-spin')).toHaveLength(1)
    expect(deleting.querySelector('button[aria-label="sidebarThreadArchive"] .animate-spin')).not.toBeNull()
    const waiting = renderRow({ showRunning: true, showAwaitingInput: true })
    expect(waiting.querySelector('[role="img"][aria-label="sidebarThreadAwaitingInput"]')).not.toBeNull()
    expect(waiting.querySelector('.animate-spin')).toBeNull()
  })

  it('renders distinct failed and scheduled indicators with accessible labels', () => {
    const failed = renderRow({ showFailed: true })
    const scheduled = renderRow({
      scheduledActivity: {
        state: 'scheduled', taskCount: 1, nextRunAt: '2099-01-01T00:00:00.000Z', queued: false
      }
    })

    expect(failed.querySelector('[aria-label="sidebarThreadFailed"]')).not.toBeNull()
    expect(scheduled.querySelector('[aria-label="sidebarThreadScheduled"]')).not.toBeNull()
  })

  it('guards the project active-row fill to the neutral host and reserves the scroll-rail gutter', () => {
    const css = readFileSync(
      resolve(__dirname, '../sidebar/sidebar-lean-rows.css'),
      'utf8'
    )
    expect(css).toContain('.sidebar-projects-list[data-scroll-rail]')
    expect(css).toContain('--project-rail-gutter: 16px;')
    expect(css).toContain('.sidebar-projects-list[data-scroll-rail] > .kun-scroll-anchor')
    expect(css).toMatch(
      /html:not\(\[data-ikun-mode='on'\]\):not\(\[data-color-palette='parchment'\]\):not\(\s*\[data-ui-plugin-presentation='on'\]\s*\):not\(\[data-ui-plugin-scene-chrome-sidebar\]\)\s*\.ds-sidebar-shell\s*\[data-sidebar-section='projects'\]\s*\.ds-sidebar-tree-row\[data-active='true'\]/s
    )
  })
})
