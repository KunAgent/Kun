import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { ExplorePeekBody } from './explore-peek-body'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

describe('preview rendering', () => {
  it('does not display legacy reasoning or invent timestamps for missing or invalid dates', () => {
    const html = renderToStaticMarkup(createElement(ExplorePeekBody, {
      loading: false, error: null, reasoningPreview: 'private preview',
      summary: '<think>private summary</think>Result',
      steps: [
        { kind: 'reasoning', id: 'r', label: 'private step' },
        { kind: 'tool', id: 't1', label: 'read', status: 'error' },
        { kind: 'tool', id: 't2', label: 'search', status: 'running', createdAt: 'invalid' },
        { kind: 'assistant', id: 'a', label: 'done', createdAt: '2026-01-01T00:00:00Z' }
      ]
    }))
    expect(html).not.toContain('private')
    expect(html).toContain('Result')
    expect(html).toContain('toolStateFailed')
    expect(html).toContain('toolStateRunning')
    expect(html.match(/<time /g)).toHaveLength(1)
    expect(html).toContain('2026-01-01T00:00:00Z')
  })

  it('shows a refresh failure without discarding the last known steps', () => {
    const html = renderToStaticMarkup(createElement(ExplorePeekBody, {
      loading: false, error: 'offline', steps: [{ kind: 'tool', id: 't', label: 'read file' }]
    }))
    expect(html).toContain('offline')
    expect(html).toContain('read file')
    expect(html).not.toContain('subagentProgressEmpty')
  })

  it.each([true, false])('distinguishes loading=%s from an empty snapshot', (loading) => {
    const html = renderToStaticMarkup(createElement(ExplorePeekBody, { loading, error: null, steps: [] }))
    expect(html).toContain(loading ? 'subagentProgressLoading' : 'subagentProgressEmpty')
  })
})
