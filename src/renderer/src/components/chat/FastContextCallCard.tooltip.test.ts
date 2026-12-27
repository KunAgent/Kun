// @vitest-environment jsdom

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TFunction } from 'i18next'
import { FastContextCallCard } from './FastContextCallCard'

vi.mock('../../agent/registry', () => ({
  getProvider: () => ({ getThreadDetail: async () => ({ fastContextSteps: [] }) })
}))

const t = ((key: string, opts?: string | { defaultValue?: string; count?: number; seconds?: string }) => {
  const base = (typeof opts === 'string' ? opts : opts?.defaultValue) ?? key
  return base
    .replace('{{count}}', String(typeof opts === 'object' ? opts.count : ''))
    .replace('{{seconds}}', String(typeof opts === 'object' ? opts.seconds : ''))
}) as unknown as TFunction<'common'>

describe('FastContextCallCard query tooltip and copy feedback', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('reveals the full query in a portal tooltip on hover, suppresses native title while open, and closes on Escape', async () => {
    vi.useFakeTimers()
    const fullQuery = 'Find where MCP client initialization, server config validation, and remote tool registration live.'
    const detail = JSON.stringify({
      status: 'completed',
      evidencePack: {
        version: 1,
        tasks: [{
          index: 0,
          title: 'MCP client & config',
          query: fullQuery,
          evidence: [{ path: 'kun/src/adapters/tool/mcp-transport.ts', ranges: [[72, 108]] }],
          conclusion: 'Initialized in createSdkMcpClient.',
          uncertainties: []
        }],
        uncertainties: []
      }
    })

    await act(async () => {
      root.render(createElement(FastContextCallCard, {
        childId: 'child_tip',
        status: 'done',
        onOpenChild: () => undefined,
        inGroup: false,
        title: 'MCP client & config',
        query: fullQuery,
        rawDetail: detail,
        elapsed: '0:05',
        durationMs: 5000,
        t
      }))
    })

    const queryEl = host.querySelector('[data-subagent-name]') as HTMLSpanElement
    const triggerEl = host.querySelector('[data-testid="fast-context-card-toggle"]') as HTMLButtonElement
    expect(queryEl.getAttribute('title')).toBe(fullQuery)
    expect(document.querySelector('[role="tooltip"]')).toBeNull()

    await act(async () => {
      queryEl.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }))
      await vi.advanceTimersByTimeAsync(160)
    })

    const tip = document.querySelector('[data-testid="fast-context-query-tooltip"]')
    expect(tip?.getAttribute('role')).toBe('tooltip')
    expect(tip?.textContent).toBe(fullQuery)
    expect(queryEl.getAttribute('title')).toBeNull()
    expect(triggerEl.getAttribute('aria-describedby')).toBe(tip?.id)

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(document.querySelector('[data-testid="fast-context-query-tooltip"]')).toBeNull()
    expect(queryEl.getAttribute('title')).toBe(fullQuery)
    expect(triggerEl.getAttribute('aria-describedby')).toBeNull()
  })

  it('copies the conclusion from expanded details and updates button feedback', async () => {
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText }
    })

    const detail = JSON.stringify({
      status: 'completed',
      evidencePack: {
        version: 1,
        tasks: [{
          index: 0,
          title: 'MCP client',
          query: 'Trace MCP client',
          evidence: [{ path: 'kun/src/adapters/tool/mcp-transport.ts', ranges: [[72, 108]] }],
          conclusion: 'createSdkMcpClient initializes the SDK client.',
          uncertainties: []
        }],
        uncertainties: []
      }
    })

    await act(async () => {
      root.render(createElement(FastContextCallCard, {
        childId: 'child_copy',
        status: 'done',
        onOpenChild: () => undefined,
        inGroup: false,
        title: 'MCP client',
        rawDetail: detail,
        elapsed: '0:05',
        t
      }))
    })

    await act(async () => { (host.querySelector('[data-testid="fast-context-card-toggle"]') as HTMLButtonElement).click() })
    const detailsToggle = host.querySelector('[data-testid="fast-context-footer-toggle"]') as HTMLButtonElement
    await act(async () => { detailsToggle.click() })
    const copyBtn = host.querySelector('[data-testid="fast-context-copy-conclusion"]') as HTMLButtonElement
    expect(copyBtn.getAttribute('aria-label')).toBe('Copy conclusion')

    await act(async () => {
      copyBtn.click()
      await Promise.resolve()
    })
    expect(writeText).toHaveBeenCalledWith('createSdkMcpClient initializes the SDK client.')
    expect(copyBtn.getAttribute('aria-label')).toBe('Copied')
  })
})
