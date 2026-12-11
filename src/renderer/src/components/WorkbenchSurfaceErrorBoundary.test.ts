// @vitest-environment jsdom

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WorkbenchSurfaceErrorBoundary } from './WorkbenchSurfaceErrorBoundary'

describe('WorkbenchSurfaceErrorBoundary', () => {
  let host: HTMLDivElement
  let root: Root
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    host.remove()
    consoleErrorSpy.mockRestore()
    vi.unstubAllGlobals()
  })

  it('adds no extra DOM wrapper around healthy children', async () => {
    await act(async () => {
      root.render(
        createElement(
          'section',
          { id: 'shell' },
          createElement(
            WorkbenchSurfaceErrorBoundary,
            { surface: 'workspace-file-preview', resetKey: 'a.md' },
            createElement('p', { 'data-child': 'ok' }, 'healthy')
          )
        )
      )
    })

    const shell = host.querySelector('#shell')
    expect(shell).not.toBeNull()
    expect(shell!.children).toHaveLength(1)
    expect(shell!.firstElementChild?.tagName).toBe('P')
    expect(shell!.firstElementChild?.textContent).toBe('healthy')
  })

  it('catches surface errors without breaking sibling UI, logs to kunGui, and recovers on retry', async () => {
    const logError = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('window', Object.assign(window, { kunGui: { logError } }))

    let shouldThrow = true
    function FlakyPreview({ label }: { label: string }) {
      if (shouldThrow) {
        throw new Error("Failed to execute 'removeChild' on 'Node': The node to be removed is not a child of this node.")
      }
      return createElement('div', { 'data-preview': 'ok' }, label)
    }

    await act(async () => {
      root.render(
        createElement(
          'div',
          { id: 'layout' },
          createElement('header', { 'data-sibling': 'chrome' }, 'tabs'),
          createElement(
            WorkbenchSurfaceErrorBoundary,
            { surface: 'workspace-file-preview', resetKey: 'bad.docx' },
            createElement(FlakyPreview, { label: 'recovered-doc' })
          )
        )
      )
    })

    expect(host.querySelector('[data-sibling="chrome"]')?.textContent).toBe('tabs')
    const alert = host.querySelector('[role="alert"][data-surface-error-boundary="workspace-file-preview"]')
    expect(alert).not.toBeNull()
    expect(alert!.textContent).toContain('removeChild')
    expect(logError).toHaveBeenCalledTimes(1)
    expect(logError).toHaveBeenCalledWith(
      'renderer',
      'Surface render error (workspace-file-preview)',
      expect.objectContaining({
        surface: 'workspace-file-preview',
        name: 'Error'
      })
    )

    shouldThrow = false
    const buttons = Array.from(alert!.querySelectorAll('button'))
    expect(buttons).toHaveLength(1)
    await act(async () => {
      buttons[0].click()
    })

    expect(host.querySelector('[data-surface-error-boundary]')).toBeNull()
    expect(host.querySelector('[data-preview="ok"]')?.textContent).toBe('recovered-doc')
  })

  it('resets automatically when resetKey changes and invokes onClose when close is clicked', async () => {
    const onClose = vi.fn()
    function Surface({ broken }: { broken: boolean }) {
      if (broken) throw new Error('broken preview')
      return createElement('div', { 'data-preview': 'clean' }, 'clean-content')
    }

    await act(async () => {
      root.render(
        createElement(
          WorkbenchSurfaceErrorBoundary,
          { surface: 'workbench-right-tab:file', resetKey: 'doc-1', onClose },
          createElement(Surface, { broken: true })
        )
      )
    })

    const alert = host.querySelector('[role="alert"][data-surface-error-boundary="workbench-right-tab:file"]')
    expect(alert).not.toBeNull()
    const buttons = Array.from(alert!.querySelectorAll('button'))
    expect(buttons).toHaveLength(2)

    await act(async () => {
      buttons[1].click()
    })
    expect(onClose).toHaveBeenCalledTimes(1)

    await act(async () => {
      root.render(
        createElement(
          WorkbenchSurfaceErrorBoundary,
          { surface: 'workbench-right-tab:file', resetKey: 'doc-2', onClose },
          createElement(Surface, { broken: false })
        )
      )
    })

    expect(host.querySelector('[role="alert"]')).toBeNull()
    expect(host.querySelector('[data-preview="clean"]')?.textContent).toBe('clean-content')
  })
})
