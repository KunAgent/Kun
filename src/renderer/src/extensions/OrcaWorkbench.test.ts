// @vitest-environment jsdom
import { act, createElement, Fragment } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { parseOrcaTheme } from '@shared/orca-theme'
import type { OrcaUpdate } from '@shared/orca'
import { FileTypeIcon, FolderTypeIcon } from '../components/FileTypeIcon'
import { applyTheme } from '../lib/apply-theme'
import { getOrcaTheme } from '../lib/orca-theme'
import { OrcaWorkbench } from './OrcaWorkbench'

afterEach(() => {
  document.documentElement.removeAttribute('data-theme')
  localStorage.removeItem('kun.theme.cache')
  vi.unstubAllGlobals()
})

it('applies safe theme and icon data, dispatches registered actions and restores the latest Kun preference', async () => {
  const theme = parseOrcaTheme({ themes: [{ path: 'app' }], iconThemes: [{ path: 'icons' }] }, (path) => {
    if (path === 'app')
      return JSON.stringify({ base: 'dark', tokens: { '--background': '#123456', '--accent': 'url(bad)' } })
    if (path === 'icons') return JSON.stringify({ icons: { folder: 'folder.svg' }, fileExtensions: { ts: 'file.svg' } })
    return '<svg><script>bad()</script><path d="M1 1L4 4" stroke="#abcdef" onclick="bad()"/></svg>'
  })
  const props = { root: '/app', agent: 'current', running: true, left: vi.fn(), right: vi.fn(), board: vi.fn() }
  const update: OrcaUpdate = { theme, status: [{ id: 'demo.tools', text: 'Board', command: 'show' }] }
  const orcaPlugins = vi
    .fn()
    .mockResolvedValueOnce({ installed: [], update })
    .mockResolvedValueOnce({ action: 'workspace.openBoard' })
  let publish!: (data: OrcaUpdate) => void
  const unsubscribe = vi.fn()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('kunGui', {
    orcaPlugins,
    onOrcaUpdate: (listener: typeof publish) => {
      publish = listener
      return unsubscribe
    }
  })
  const host = document.createElement('div')
  const root = createRoot(host)
  applyTheme('dark')
  try {
    await act(async () =>
      root.render(
        createElement(
          Fragment,
          null,
          createElement(OrcaWorkbench, props),
          createElement(FileTypeIcon, { path: 'index.TS' }),
          createElement(FolderTypeIcon, { open: true })
        )
      )
    )
    expect(orcaPlugins).toHaveBeenCalledWith({
      op: 'context',
      context: { root: '/app', agent: 'current', running: true }
    })
    expect(document.head.textContent).toContain('--bg-app:#123456')
    expect(document.head.textContent).not.toContain('url(bad)')
    expect(host.querySelectorAll('path[stroke="#abcdef"]')).toHaveLength(2)
    expect(host.querySelector('script, [onclick]')).toBeNull()
    await act(async () => host.querySelector('button')!.click())
    expect(orcaPlugins).toHaveBeenLastCalledWith({ op: 'command', id: 'demo.tools', action: 'show' })
    expect(props.board).toHaveBeenCalledOnce()
    applyTheme('light')
    expect(document.documentElement.dataset.theme).toBe('dark')
    await act(async () => publish({ theme: {}, status: [] }))
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(document.head.textContent).not.toContain('--bg-app:#123456')
    expect(host.querySelectorAll('[data-file-icon]')).toHaveLength(2)
    expect(host.querySelector('button')).toBeNull()
  } finally {
    await act(async () => root.unmount())
  }
  expect(unsubscribe).toHaveBeenCalledOnce()
  expect(getOrcaTheme()).toEqual({})
})
