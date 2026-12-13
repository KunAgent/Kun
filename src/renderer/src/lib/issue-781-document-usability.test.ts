// @vitest-environment jsdom

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const FAKE_TIMERS = {
  toFake: [
    'setTimeout',
    'clearTimeout',
    'requestAnimationFrame',
    'cancelAnimationFrame',
    'performance',
    'Date'
  ] as const
}

const mockState = vi.hoisted(() => ({
  throwPassiveRender: false
}))

vi.mock('../components/chat/PassiveAssistantMarkdown', () => ({
  PassiveAssistantMarkdown: ({ text }: { text: string }) => {
    if (mockState.throwPassiveRender) {
      throw new Error("Failed to execute 'removeChild' on 'Node': The node to be removed is not a child of this node.")
    }
    return createElement('div', { 'data-testid': 'passive-markdown-ok' }, text)
  }
}))

import { AssistantMarkdown } from '../components/chat/AssistantMarkdown'
import { StreamdownAssistant } from '../components/chat/StreamdownAssistant'
import {
  markdownRehypePlugins,
  previewMarkdownUrlTransform
} from '../components/workspace-file-preview-support'
import {
  installIssue781DocumentUsability,
  uninstallIssue781DocumentUsability
} from './issue-781-document-usability'
import {
  WORKSPACE_FILE_PREVIEW_EVENT,
  type WorkspaceFilePreviewDetail
} from './workspace-file-preview'

describe('issue-781 document usability DOM isolation', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    mockState.throwPassiveRender = false
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    uninstallIssue781DocumentUsability()
    await act(async () => root.unmount())
    host.remove()
    vi.useRealTimers()
    vi.restoreAllMocks()
    Reflect.deleteProperty(window, 'kunGui')
  })

  it('never detaches React-managed text nodes inside .ds-markdown during streaming transitions', async () => {
    vi.useFakeTimers({ toFake: [...FAKE_TIMERS.toFake] })
    const uninstall = installIssue781DocumentUsability()

    const step1 = 'Inspecting '
    const step2 =
      'Inspecting src/nonexistent.ts and `node scripts/build.mjs` with **bold** notes\n\nSecond paragraph.'
    const step3 = `${step2} Checking src/another/missing.tsx:12 now.`

    await act(async () => {
      root.render(
        createElement(StreamdownAssistant, {
          text: step1,
          streaming: true,
          className: 'ds-markdown'
        })
      )
    })
    await act(async () => {
      vi.advanceTimersByTime(150)
    })

    await act(async () => {
      root.render(
        createElement(StreamdownAssistant, {
          text: step2,
          streaming: true,
          className: 'ds-markdown'
        })
      )
    })
    await act(async () => {
      vi.advanceTimersByTime(180)
    })

    await act(async () => {
      root.render(
        createElement(StreamdownAssistant, {
          text: step3,
          streaming: true,
          className: 'ds-markdown'
        })
      )
    })
    await act(async () => {
      vi.advanceTimersByTime(300)
    })

    expect(host.querySelector('[data-kun-issue781-linkified]')).toBeNull()

    await act(async () => {
      root.render(
        createElement(StreamdownAssistant, {
          text: step3,
          streaming: false,
          className: 'ds-markdown'
        })
      )
    })
    await act(async () => {
      vi.advanceTimersByTime(150)
    })

    expect(host.querySelector('[data-kun-issue781-linkified]')).toBeNull()
    expect(host.textContent).toContain('src/nonexistent.ts')
    expect(host.textContent).toContain('src/another/missing.tsx:12')
    uninstall()
  })

  it('linkifies dangerouslySetInnerHTML code blocks and file previews without breaking updates', async () => {
    vi.useFakeTimers({ toFake: [...FAKE_TIMERS.toFake] })
    const uninstall = installIssue781DocumentUsability()
    const received: WorkspaceFilePreviewDetail[] = []
    const onPreview = (event: Event): void => {
      received.push((event as CustomEvent<WorkspaceFilePreviewDetail>).detail)
    }
    window.addEventListener(WORKSPACE_FILE_PREVIEW_EVENT, onPreview)

    try {
      await act(async () => {
        root.render(
          createElement(
            'div',
            null,
            createElement('div', {
              className: 'ds-code-block-html',
              dangerouslySetInnerHTML: { __html: '<pre><code>See src/app.ts:42:3</code></pre>' }
            }),
            createElement('div', {
              className: 'ds-file-preview-code-html',
              dangerouslySetInnerHTML: { __html: '<pre><code>Open lib/helper.ts:9</code></pre>' }
            })
          )
        )
      })
      await act(async () => {
        vi.advanceTimersByTime(150)
      })

      const buttons = Array.from(host.querySelectorAll<HTMLButtonElement>('[data-kun-issue781-linkified="1"]'))
      expect(buttons).toHaveLength(2)
      expect(buttons[0].textContent).toBe('src/app.ts:42:3')
      expect(buttons[1].textContent).toBe('lib/helper.ts:9')

      buttons[0].click()
      expect(received).toEqual([{ path: 'src/app.ts', line: 42, column: 3 }])

      await act(async () => {
        root.render(
          createElement(
            'div',
            null,
            createElement('div', {
              className: 'ds-code-block-html',
              dangerouslySetInnerHTML: { __html: '<pre><code>Updated plain text</code></pre>' }
            })
          )
        )
      })
      await act(async () => {
        vi.advanceTimersByTime(150)
      })
      expect(host.textContent).toContain('Updated plain text')
    } finally {
      window.removeEventListener(WORKSPACE_FILE_PREVIEW_EVENT, onPreview)
      uninstall()
    }
  })

  it('skips React-managed children inside .ds-code-block-html without dangerouslySetInnerHTML', async () => {
    vi.useFakeTimers({ toFake: [...FAKE_TIMERS.toFake] })
    const uninstall = installIssue781DocumentUsability()

    await act(async () => {
      root.render(
        createElement(
          'div',
          { className: 'ds-code-block-html' },
          createElement('span', { key: 'first' }, 'src/app.ts:10'),
          createElement('span', { key: 'second' }, 'tail')
        )
      )
    })
    await act(async () => {
      vi.advanceTimersByTime(150)
    })

    expect(host.querySelector('[data-kun-issue781-linkified]')).toBeNull()

    await act(async () => {
      root.render(
        createElement(
          'div',
          { className: 'ds-code-block-html' },
          createElement('span', { key: 'second' }, 'tail')
        )
      )
    })

    expect(host.textContent).toBe('tail')
    uninstall()
  })

  it('isolates render errors in AssistantMarkdown, logs them, and recovers on new text', async () => {
    const logError = vi.fn(async () => undefined)
    Object.defineProperty(window, 'kunGui', {
      configurable: true,
      value: { logError }
    })
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    mockState.throwPassiveRender = true

    await act(async () => {
      root.render(
        createElement(AssistantMarkdown, {
          text: 'Fallback readable markdown text',
          streaming: false,
          safeMarkdown: true,
          className: 'ds-markdown'
        })
      )
    })

    expect(host.textContent).toBe('Fallback readable markdown text')
    expect(host.querySelector('[data-testid="passive-markdown-ok"]')).toBeNull()
    expect(consoleError).toHaveBeenCalled()
    expect(logError).toHaveBeenCalledWith(
      'renderer',
      'AssistantMarkdown render error',
      expect.objectContaining({
        name: 'Error',
        message: expect.stringContaining('removeChild')
      })
    )

    mockState.throwPassiveRender = false
    await act(async () => {
      root.render(
        createElement(AssistantMarkdown, {
          text: 'Recovered markdown text',
          streaming: false,
          safeMarkdown: true,
          className: 'ds-markdown'
        })
      )
    })

    const recovered = host.querySelector('[data-testid="passive-markdown-ok"]')
    expect(recovered?.textContent).toBe('Recovered markdown text')
  })

  it('linkifies preview Markdown file references via React rehype plugins without DOM replacement', async () => {
    vi.useFakeTimers({ toFake: [...FAKE_TIMERS.toFake] })
    const uninstall = installIssue781DocumentUsability()

    await act(async () => {
      root.render(
        createElement(
          'div',
          { className: 'ds-markdown' },
          createElement(
            ReactMarkdown,
            {
              remarkPlugins: [remarkGfm],
              rehypePlugins: markdownRehypePlugins,
              urlTransform: previewMarkdownUrlTransform
            },
            'Inspect src/app.ts:12 and https://example.com'
          )
        )
      )
    })
    await act(async () => {
      vi.advanceTimersByTime(150)
    })

    const fileLink = host.querySelector<HTMLAnchorElement>('a[href^="deepseek-file://"]')
    expect(fileLink).not.toBeNull()
    expect(fileLink?.textContent).toBe('src/app.ts:12')
    expect(host.querySelector<HTMLAnchorElement>('a[href="https://example.com/"]')).not.toBeNull()
    expect(host.querySelector('[data-kun-issue781-linkified]')).toBeNull()

    await act(async () => {
      root.render(
        createElement(
          'div',
          { className: 'ds-markdown' },
          createElement(
            ReactMarkdown,
            {
              remarkPlugins: [remarkGfm],
              rehypePlugins: markdownRehypePlugins
            },
            'Updated without path'
          )
        )
      )
    })
    expect(host.textContent).toBe('Updated without path')
    uninstall()
  })
})
