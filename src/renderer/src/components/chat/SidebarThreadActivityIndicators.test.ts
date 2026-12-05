// @vitest-environment jsdom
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
})
