// @vitest-environment jsdom

import { act, createElement as el, useRef, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'
import { ConversationTurn } from '../components/chat/message-timeline-conversation-turn'
import { LearningObserverSettings } from './ObserverSettings'
import { AgentsSettingsSection, baseCtx, defaultModelProviderSettings } from '../components/settings-section-agents.test-support'
import { useSettingsArrivalFlash } from '../components/use-settings-arrival-flash'
import { useChatStore } from '../store/chat-store'
import { readComposerDraft, setComposerDraft } from '../store/composer-draft-store'
import { resetToasts, useToastStore } from '../toast/toast-store'
import { ComposerTermHint } from './ComposerTermHint'
import { TermBookPanel } from './TermBookPanel'
import { changeLearningSetting } from './learning-actions'
import { learningSession, persistLearningPreference } from './learning-preference'
import { recordComposerPredictionTurn } from '../store/composer-prediction-turns'
import { TurnTermNote } from './TurnTermNote'
import { readBook, updateTerm } from './term-book'
import { draftReference, withTermReference } from './term-reference'

const project = '/projects/ui'
const threadId = 'chat-1'
const text = '把取消按钮再圆一点。'
const answer = '已调整取消按钮的圆角半径为 12px。'
const term = { term: '圆角半径', aliases: ['再圆一点'], contexts: ['按钮'] }
const initial = useChatStore.getState()
let host: HTMLDivElement
let root: Root

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  await i18n.changeLanguage('zh')
  useChatStore.setState({
    activeThreadId: threadId, workspaceRoot: project, route: 'chat', busy: false, busyUnconfirmed: false,
    threads: [{ id: threadId, title: 'UI', updatedAt: '', model: 'test', mode: 'code', workspace: project }]
  })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  resetToasts()
  useChatStore.setState(initial)
  setComposerDraft('')
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
  await i18n.changeLanguage('en')
})

const render = async (node: ReactElement | null): Promise<void> => { await act(async () => root.render(node)) }
const click = async (button: HTMLButtonElement): Promise<void> => { await act(async () => button.click()) }
const button = (label: string): HTMLButtonElement => [...host.querySelectorAll('button')]
  .find(item => item.textContent?.trim() === label || item.getAttribute('aria-label') === label)!
const tick = async (ms = 250): Promise<void> => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }
const hint = (props = {}) => el(ComposerTermHint, { root: project, text, threadId, composing: false, ...props })
const reference = () => draftReference(project, threadId, text).termReference
const turn = (latest = true, processing = false, agentSurface?: 'code' | 'design') => el(ConversationTurn, {
  threadId, isLatestTurn: latest, isProcessing: processing, liveReasoning: '', live: '',
  turn: { turnId: 'turn-1', user: { kind: 'user', id: 'user-1', text, meta: { agentSurface } },
    blocks: [{ kind: 'assistant', id: 'answer-1', text: answer }] },
  filePreviewWorkspaceRoot: project, viewportRef: { current: null }
})

function AssistantPage(): ReactElement {
  const ref = useRef<HTMLDivElement | null>(null)
  useSettingsArrivalFlash(ref, 1, '#settings-term-learning')
  return el('div', { ref }, el(AgentsSettingsSection, { panel: 'assistant', ctx: baseCtx() }))
}

describe('learning in conversation', () => {
  it('leaves Code explanations to the agent, with no keyword card, draft change or observer call', async () => {
    const { observe } = observerFixture()
    setComposerDraft('我的原稿')
    await render(turn())
    expect(host.textContent).toContain(answer)
    expect(host.querySelector('[data-learning-tip], [data-term-note]')).toBeNull()
    expect(host.textContent).not.toMatch(/顺手学一句|放入草稿|存入术语本/)
    recordComposerPredictionTurn(threadId, 'plain-code')
    await render(observerTurn('plain-code'))
    await tick(500)
    expect(observe).not.toHaveBeenCalled()
    expect(readComposerDraft()).toBe('我的原稿')
    expect(readBook(project)).toEqual([])
  })

  it('shows an unobtrusive explanation only on the latest finished non-Code turn, including mixed chats', async () => {
    for (const props of [[false, false], [true, true]] as const) {
      await render(turn(props[0], props[1], 'design'))
      expect(host.querySelector('[data-term-note]')).toBeNull()
    }
    await render(turn(true, false, 'design'))
    const note = host.querySelector('[data-term-note]')
    expect(note?.textContent).toContain('圆角半径越大')
    expect(note?.querySelector('button, [hidden]')).toBeNull()
    await render(turn(true, false, 'code'))
    expect(host.querySelector('[data-term-note]')).toBeNull()
    await act(async () => { updateTerm(project, null, term) })
    await render(turn(true, false, 'design'))
    expect(host.querySelector('[data-term-note]')).toBeNull()
    await act(async () => changeLearningSetting(false))
    expect(readBook(project)).toHaveLength(1)
    expect(learningSession()).toBeNull()
  })

  it('respects previously dismissed notes without prompting again', async () => {
    localStorage.setItem('kun.termLearning.dismissed.v1', JSON.stringify([JSON.stringify([threadId, 'turn-1'])]))
    await render(turn(true, false, 'design'))
    expect(host.querySelector('[data-term-note]')).toBeNull()
    expect(learningSession()).toBeTruthy()
  })

  it('keeps the prior preference if the settings write fails', async () => {
    const save = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota') })
    try {
      changeLearningSetting(false)
      expect(learningSession()).toBe('initial')
      expect(useToastStore.getState().items.at(-1)?.tone).toBe('error')
    } finally { save.mockRestore() }
  })

  it('lands on the real switch; only an explicit settings click re-enables the feature', async () => {
    changeLearningSetting(false)
    await render(el(AssistantPage))
    const row = host.querySelector('#settings-term-learning')!
    await vi.waitFor(() => expect(row.getAttribute('data-settings-arrival')).toBe('true'))
    const toggle = row.querySelector<HTMLButtonElement>('[role=switch]')!
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    await click(toggle)
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    expect(localStorage.getItem('kun.termLearning.v1')).toMatch(/^on:/)
    expect(useToastStore.getState().items).toHaveLength(0)
    await click(toggle)
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    expect(useToastStore.getState().items.at(-1)?.description).toContain('只能在')
    await render(null)
    await render(el(AssistantPage))
    expect(host.querySelector('#settings-term-learning [role=switch]')?.getAttribute('aria-checked')).toBe('false')
  })

  it('does not prompt for a learning choice or silently attach manual glossary entries', async () => {
    vi.useFakeTimers()
    updateTerm(project, null, term)
    await render(hint())
    await tick()
    expect(host.textContent).toBe('')
    expect(host.querySelector('button')).toBeNull()
    expect(reference()).toBeUndefined()
  })

  it('keeps authorized references visible and removable after composition and the typing pause', async () => {
    vi.useFakeTimers()
    updateTerm(project, null, term, true)
    await render(hint({ composing: true }))
    await tick()
    expect(host.textContent).toBe('')
    await render(hint())
    await tick(249)
    expect(host.textContent).toBe('')
    await tick(1)
    expect(reference()?.automatic).toBe(true)
    expect(host.querySelectorAll('button')).toHaveLength(1)
    expect(host.textContent).toContain('已引用：圆角半径')
    await click(button('移除本次引用'))
    expect(reference()).toBeUndefined()
    await render(hint({ text: `${text} 谢谢` }))
    await tick()
    expect(host.textContent).toBe('')
    await render(hint({ root: '/another' }))
    await tick()
    expect(host.textContent).toBe('')
  })

  it('revokes a live automatic chip across windows and cancels delayed lookups when disabled', async () => {
    vi.useFakeTimers()
    updateTerm(project, null, term, true)
    await render(hint())
    await tick()
    const prior = reference()
    expect(prior?.automatic).toBe(true)
    await act(async () => {
      localStorage.setItem('kun.termLearning.v1', 'off')
      window.dispatchEvent(new StorageEvent('storage', { key: 'kun.termLearning.v1', newValue: 'off' }))
    })
    expect(host.textContent).toBe('')
    expect(reference()).toBeUndefined()
    expect(withTermReference(text, prior, project, text)).toBe(text)
    const read = vi.spyOn(Storage.prototype, 'getItem')
    await render(hint({ text: `${text} 谢谢` }))
    await tick(1000)
    expect(read).not.toHaveBeenCalledWith(`kun.termBook.v1:${project}`)
    expect(readBook(project)[0].automatic).toBe(true)
  })

  it('allows managing saved terms while off without an alternate enable control', async () => {
    updateTerm(project, null, term)
    changeLearningSetting(false)
    await render(el(TermBookPanel, { project, projects: [] }))
    expect(host.textContent).toContain('只能在「设置')
    expect(host.querySelector<HTMLInputElement>('input[type=checkbox]')?.disabled).toBe(true)
    await click(button('编辑'))
    const field = host.querySelector<HTMLInputElement>('form input')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, '按钮圆角')
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await click(button('保存'))
    expect(readBook(project)[0].term).toBe('按钮圆角')
    await click(button('删除'))
    expect(host.querySelector('[role=alert]')?.textContent).toContain('按钮圆角')
    await click(button('删除'))
    expect(readBook(project)).toEqual([])
    expect(learningSession()).toBeNull()
  })
})

const observed = { phrase: '滚到底再加载', term: '无限滚动', subject: '列表', explanation: '接近末尾时加载下一页。', example: '列表使用无限滚动。' }
function observerFixture() {
  vi.useFakeTimers()
  persistLearningPreference(true)
  const learningObserver = { session: learningSession(), providerId: 'local', model: 'small' }
  const observe = vi.fn(async (_input: unknown) => observed)
  const cancel = vi.fn(async () => undefined)
  vi.stubGlobal('kunGui', { learningObserver: { observe, cancel }, getSettings: async () => ({ agents: { kun: { learningObserver } } }) })
  return { observe, cancel, learningObserver }
}
const observerTurn = (turnId: string, request = '让列表滚到底再加载') => el(TurnTermNote, {
  root: project, threadId, delivered: true, answer: '<think>private</think>已完成。',
  changes: [{ kind: 'tool', id: 'change', summary: 'private', status: 'success', filePath: '/private/index.ts',
    detail: '- padding: 11px;\n+ const observer = new IntersectionObserver(privateCallback)' }],
  turn: { turnId, user: { kind: 'user', id: 'user', text: 'hidden context', meta: { displayText: request } }, blocks: [] }
})

it('teaches once on a fresh ADE completion with a terse reply; never sends patches or writes the glossary', async () => {
  const { observe } = observerFixture()
  useChatStore.setState({ route: 'ade' })
  await render(observerTurn('external-1'))
  await tick(500)
  expect(observe).not.toHaveBeenCalled()
  await act(async () => recordComposerPredictionTurn(threadId, 'external-1'))
  await tick(400)
  expect(observe).toHaveBeenCalledWith({ requestId: expect.any(String), expected: expect.any(Object),
    request: '让列表滚到底再加载', answer: '已完成。', signals: ['IntersectionObserver'] })
  expect(host.textContent).toContain('无限滚动')
  expect(readBook(project)).toEqual([])
  await render(null)
  await render(observerTurn('external-1'))
  await tick(500)
  expect(observe).toHaveBeenCalledTimes(1)
  expect(host.textContent).toContain(observed.explanation)
  expect(host.querySelector('button')).toBeNull()
  expect(readBook(project)).toEqual([])
})

it('cancels the observer on disable and rejects the previous consent after re-enabling', async () => {
  const { observe, cancel } = observerFixture()
  useChatStore.setState({ route: 'ade' })
  let finish!: (result: typeof observed) => void
  observe.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  recordComposerPredictionTurn(threadId, 'external-2')
  await render(observerTurn('external-2'))
  await tick(400)
  await act(async () => changeLearningSetting(false))
  expect(cancel).toHaveBeenCalledOnce()
  await act(async () => { finish(observed); persistLearningPreference(true) })
  await act(async () => recordComposerPredictionTurn(threadId, 'external-3'))
  await render(observerTurn('external-3'))
  await tick(400)
  expect(host.textContent).toBe('')
  expect(observe).toHaveBeenCalledOnce()
})

it('keeps local rules, sensitive requests, and known terms off the observer route', async () => {
  const { observe } = observerFixture()
  useChatStore.setState({ route: 'ade' })
  recordComposerPredictionTurn(threadId, 'turn-1')
  await render(turn())
  await tick(400)
  expect(host.textContent).toContain('圆角半径')
  recordComposerPredictionTurn(threadId, 'sensitive')
  await render(observerTurn('sensitive', '让列表滚到底再加载 token=example'))
  await tick(400)
  updateTerm(project, null, { term: observed.term, aliases: [observed.phrase], contexts: [observed.subject] })
  await act(async () => recordComposerPredictionTurn(threadId, 'known'))
  await render(observerTurn('known'))
  await tick(400)
  expect(observe).not.toHaveBeenCalled()
})

it('selecting a model alone never grants permission; the explicit switch binds to this installation', async () => {
  const providers = [{ ...defaultModelProviderSettings().providers[0], id: 'local', models: ['small'] }]
  const onChange = vi.fn()
  const value = { providerId: 'local', model: 'small', session: '' }
  await render(el(LearningObserverSettings, { session: 'initial', providers, value, selectClass: '', onChange }))
  const toggle = button('允许所选模型分析后续会话')
  expect(toggle.getAttribute('aria-checked')).toBe('false')
  expect(onChange).not.toHaveBeenCalled()
  await click(toggle)
  expect(learningSession()).toMatch(/^on:/)
  expect(onChange).toHaveBeenCalledWith({ ...value, session: learningSession() })
})
