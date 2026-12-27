// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { webcrypto } from 'node:crypto'
import i18n from '../../i18n'
import { createWriteTurnReferenceAttachments } from '../../write/write-turn-reference-context'
import { ConversationTurn } from '../chat/MessageTimeline'
import type { Turn } from '../chat/message-timeline-turns'
import { WorkAnswerScope } from './work-answer-scope'
import { workAnswerCitations, workAnswerSources } from './work-answer-sources'
import { WorkAnswerSource } from './WorkAnswerSource'
import { quoteRelativePath } from '../../write/work-quote-locator'

const answer = { id: 'a1', kind: 'assistant', turnId: 't1', text: 'A concise conclusion.' } as const
const writeText = vi.fn(async (_text: string) => {})
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('crypto', webcrypto)
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  vi.stubGlobal('navigator', { clipboard: { writeText }, userAgent: 'jsdom' })
  writeText.mockClear()
})
afterEach(() => { localStorage.clear(); vi.unstubAllGlobals() })

async function quotedTurn(): Promise<Turn> {
  const base = { text: 'Private passage', charCount: 15, createdAt: '2026-08-13T00:00:00.000Z' }
  const composerContexts = await createWriteTurnReferenceAttachments({
    workspaceRoot: '/private/team', query: 'Summarize', retrieval: null, officeDocument: null,
    selections: [
      { ...base, id: 'q1', sourceTitle: 'papers/report.pdf', sourceFilePath: '/private/team/papers/report.pdf', sourceKind: 'pdf', pageStart: 2, pageEnd: 2 },
      { ...base, id: 'q2', sourceTitle: 'notes/draft.md', sourceFilePath: '/private/team/notes/draft.md', sourceKind: 'text', lineStart: 4, lineEnd: 7 }
    ]
  })
  return { turnId: 't1', user: { kind: 'user', id: 'u1', turnId: 't1', text: 'Summarize', meta: { composerContexts } }, blocks: [answer] }
}

it('uses only the quoted PDF page and Markdown lines on the completed Work turn', async () => {
  const turn = await quotedTurn()
  expect(workAnswerSources(turn, answer)).toEqual(['report.pdf · p.2', 'draft.md · L4–7'])
  expect(workAnswerSources(turn, { ...answer, turnId: 't2' })).toEqual([])
  expect(workAnswerSources({ ...turn, user: { ...turn.user!, meta: {} } }, answer)).toEqual([])
  expect(workAnswerSources(turn, { ...answer, id: 'live-assistant' })).toEqual([])
})

it('keeps regular copy and adds a separate, path-free copy action only in Work', async () => {
  const turn = await quotedTurn()
  const host = document.createElement('div')
  const root = createRoot(host)
  const render = (work: boolean, isProcessing: boolean): void => {
    act(() => root.render(createElement(WorkAnswerScope.Provider, { value: work ? { root: '/private/team', open: async () => true, target: null } : null },
      createElement(ConversationTurn, { turn, isProcessing, live: '', liveReasoning: '',
        viewportRef: { current: null }, filePreviewWorkspaceRoot: '/private/team' }))))
  }
  const button = (key: string) => [...host.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === i18n.t(key))
  try {
    render(false, false)
    expect(button('workCopyAnswerWithSources')).toBeUndefined()
    render(true, true)
    expect(button('workCopyAnswerWithSources')).toBeUndefined()
    render(true, false)
    expect(button('copyMessage')).toBeDefined()
    await act(async () => button('workCopyAnswerWithSources')!.click())
    expect(writeText).toHaveBeenCalledWith(`A concise conclusion.\n\n${i18n.t('workQuotedSources')}: \`report.pdf · p.2\`, \`draft.md · L4–7\``)
    expect(writeText.mock.calls[0][0]).not.toMatch(/private|papers\/|notes\/|passage/i)
  } finally { act(() => root.unmount()) }
})

it('retains identical quotes on the same page of two different files without exposing directories', async () => {
  const workspaceRoot = '/private/team'
  const paths = ['alpha', 'beta'].map((dir) => `${workspaceRoot}/${dir}/report.pdf`)
  const composerContexts = await createWriteTurnReferenceAttachments({
    workspaceRoot, query: 'Compare', retrieval: null, officeDocument: null,
    selections: paths.map((path, index) => ({
      id: `q${index}`, sourceKind: 'pdf', sourceTitle: 'report.pdf', sourceFilePath: path,
      text: 'Same text', charCount: 9, createdAt: '2026-08-13T00:00:00.000Z', pageStart: 2, pageEnd: 2
    }))
  })
  const turn: Turn = { turnId: 't1', user: { kind: 'user', id: 'u1', turnId: 't1', text: 'Compare', meta: { composerContexts } }, blocks: [answer] }
  expect(JSON.stringify(composerContexts)).not.toMatch(/private|alpha|beta/)
  const sources = workAnswerCitations(turn, answer, workspaceRoot)
  expect(sources.map((entry) => entry.label)).toEqual(['report.pdf · p.2 [1]', 'report.pdf · p.2 [2]'])
  expect(sources.map((entry) => entry.path)).toEqual(paths)
  expect(workAnswerCitations(turn, answer, '/private/other').every((entry) => !entry.path)).toBe(true)
  expect(quoteRelativePath(workspaceRoot, '/private/team/../report.pdf')).toBeNull()
  expect(quoteRelativePath(workspaceRoot, '/private/team-b/report.pdf')).toBeNull()
  localStorage.clear()
  expect(workAnswerCitations(turn, answer, workspaceRoot).every((entry) => !entry.path)).toBe(true)
})

it('opens the exact source and requires fresh confirmation if the target changes', async () => {
  const turn = await quotedTurn()
  const host = document.createElement('div')
  const root = createRoot(host)
  const open = vi.fn(async () => true)
  const undo = vi.fn(() => true)
  const append = vi.fn(() => undo)
  const render = (relative?: string) => act(() => root.render(createElement(WorkAnswerScope.Provider,
    { value: { root: '/private/team', open, target: relative ? { relative, append } : null } },
    createElement(WorkAnswerSource, { turn, answer }))))
  const button = (key: string) => Array.from(host.querySelectorAll('button')).find((b) => b.textContent === i18n.t(key))
  try {
    render()
    expect(button('workAnswerInsert')).toBeUndefined()
    await act(async () => host.querySelector<HTMLButtonElement>('[title="notes/draft.md"]')!.click())
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ path: '/private/team/notes/draft.md',
      location: { kind: 'text', lineStart: 4, lineEnd: 7, excerpt: 'Private passage' } }))
    render('my/notes.md')
    act(() => button('workAnswerInsert')!.click())
    expect(host.textContent).toContain('my/notes.md')
    render('other/notes.md')
    expect(button('workAnswerConfirm')).toBeUndefined()
    expect(append).not.toHaveBeenCalled()
    act(() => button('workAnswerInsert')!.click())
    act(() => button('workAnswerConfirm')!.click())
    expect(append).toHaveBeenCalledWith(expect.stringContaining('`report.pdf · p.2`'))
    act(() => button('workAnswerUndo')!.click())
    expect(undo).toHaveBeenCalledTimes(1)
  } finally { act(() => root.unmount()) }
})
