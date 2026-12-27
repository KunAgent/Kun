// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ChatBlock } from '../../agent/types'
import i18n from '../../i18n'
import { prepareAssistantMarkdownRenderer } from '../../lib/assistant-markdown-loader'
import { useChatStore } from '../../store/chat-store'
import { readComposerDraft, setComposerDraft } from '../../store/composer-draft-store'
import { useMessageQuoteStore } from '../../store/message-quote-store'
import { persistLearningPreference } from '../../term-learning/learning-preference'
import { MessageTimeline } from './MessageTimeline'

vi.mock('../../app-surfaces/gen-ui/GenUiSurface', () => ({ GenUiSurface: () => null }))

const thread = 'learning-thread'
const previous = useChatStore.getState()
const previousQuotes = useMessageQuoteStore.getState()
const language = i18n.language
const answer = (text: string): ChatBlock => ({ kind: 'assistant', id: 'reply', turnId: 'turn', text })
let host: HTMLDivElement
let root: Root

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  await i18n.changeLanguage('zh')
  await prepareAssistantMarkdownRenderer()
  useChatStore.setState({ route: 'chat', activeThreadId: thread, busy: false, runtimeConnection: 'ready',
    workspaceRoot: '/repo', extensionComposerContexts: [], threadLoadingId: null })
  useMessageQuoteStore.setState({ sideDraftQuotes: {}, sideDraftRevealRequest: null })
  setComposerDraft('我的问题')
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  useChatStore.setState({ activeThreadId: thread })
  setComposerDraft('')
  useChatStore.setState(previous, true)
  useMessageQuoteStore.setState(previousQuotes, true)
  await i18n.changeLanguage(language)
  localStorage.clear()
  vi.unstubAllGlobals()
})

async function render(blocks: ChatBlock[]) {
  await act(async () => root.render(createElement(MessageTimeline, {
    blocks, activeThreadId: thread, live: '', liveReasoning: '', messageSelectionToolbar: true,
    runtimeConnection: 'ready', onRetryConnection: vi.fn(), onOpenSettings: vi.fn()
  })))
}

function expectUntouchedComposer() {
  expect(readComposerDraft()).toBe('我的问题')
  expect(useChatStore.getState().extensionComposerContexts).toHaveLength(0)
  expect(useMessageQuoteStore.getState().sideDraftRevealRequest).toBeNull()
}

const user = { kind: 'user', id: 'question', turnId: 'turn', text: '搜索结果为什么会跳回去？' } as const
const reason = '请求先发出，不代表会先返回；用 `requestId` 可以忽略过期结果。'
const reply = `两个请求返回的顺序可能相反。\n\n💡 ${reason}`

it('shows the agent’s takeaway once inside the settled Code answer, even without an edit or a click', async () => {
  const block = answer(reply)
  await render([user, block])
  const bubble = host.querySelector('[data-timeline-block-id="reply"]')!
  const note = bubble.querySelector('[data-code-learning-note]')
  expect(note?.getAttribute('role')).toBe('note')
  expect(note?.textContent).toContain('顺手学一句')
  expect(note?.querySelector('code')?.textContent).toBe('requestId')
  expect(note?.querySelector('button, [hidden], [role="button"]')).toBeNull()
  expect(bubble.textContent?.split('请求先发出')).toHaveLength(2)
  expect(bubble.textContent).not.toContain('💡')
  expect(bubble.querySelector('.ds-chat-answer')?.contains(note!)).toBe(true)
  expect(block).toMatchObject({ text: reply })
  expectUntouchedComposer()

  await act(async () => { persistLearningPreference(false) })
  expect(host.querySelector('[data-code-learning-note]')).toBeNull()
  expect(host.textContent).toContain('请求先发出')
  await act(async () => { persistLearningPreference(true) })
  expect(host.querySelectorAll('[data-code-learning-note]')).toHaveLength(1)
})

it('keeps the insight with its own reply across follow-ups, not in a separate latest-turn panel', async () => {
  await render([user, answer(reply),
    { ...user, id: 'followup', turnId: 'next', text: '谢谢' },
    { ...answer('不客气。'), id: 'next-reply', turnId: 'next' }])
  expect(host.querySelectorAll('[data-code-learning-note]')).toHaveLength(1)
  expect(host.querySelector('[data-timeline-block-id="reply"] [data-code-learning-note]')?.textContent).toContain('请求先发出')
  expect(host.querySelector('[data-timeline-block-id="next-reply"] [data-code-learning-note]')).toBeNull()
})

it('waits for the final answer in a turn with an appended instruction and skips interrupted turns', async () => {
  const blocks: ChatBlock[] = [user, { ...answer(reply), id: 'interim' },
    { ...user, id: 'guide', text: '也看一下请求顺序。' }, answer(reply)]
  useChatStore.setState({ busy: true })
  await render(blocks)
  expect(host.querySelector('[data-code-learning-note]')).toBeNull()
  await act(async () => { useChatStore.setState({ busy: false }) })
  expect(host.querySelectorAll('[data-code-learning-note]')).toHaveLength(1)
  expect(host.querySelector('[data-timeline-block-id="reply"] [data-code-learning-note]')).not.toBeNull()
  await render([...blocks, { kind: 'system', id: 'error', turnId: 'turn', runtimeError: true, text: '中断' }])
  expect(host.querySelector('[data-code-learning-note]')).toBeNull()
  expectUntouchedComposer()
})

it('handles an agent placing the insight on a new line without an empty Markdown line', async () => {
  await render([user, answer(`结果已按请求顺序处理。\r\n💡 ${reason}\r\n`)])
  expect(host.querySelector('[data-code-learning-note]')?.textContent).toContain('请求先发出')
})

it('does not promote a code example, ordinary prose, process text or a quoted user message', async () => {
  for (const text of [`示例：\n\n\`\`\`md\n${reply}\n\`\`\``, `示例：\n\n\`\`\`md\n${reply}`, `原理：${reason}`,
    `💡 ${reason}\n\n继续检查。`, '已处理。\n\n💡']) {
    await render([{ ...user, text: reply }, answer(text)])
    expect(host.querySelector('[data-code-learning-note]')).toBeNull()
  }
  await render([user, { ...answer(reply), id: 'progress' },
    { kind: 'tool', id: 'read', turnId: 'turn', summary: 'read', status: 'success' }, answer('确认了。')])
  expect(host.querySelector('[data-code-learning-note]')).toBeNull()
})

it('retains the literal answer for Plan, non-Code and imported read-only history', async () => {
  for (const meta of [{ mode: 'plan' }, { agentSurface: 'write' }, { agentSurface: 'design' }, { guiDesignCanvas: true }] as const) {
    await render([{ ...user, meta }, answer(reply)])
    expect(host.querySelector('[data-code-learning-note]')).toBeNull()
    expect(host.textContent).toContain('请求先发出')
  }
  await render([user, { ...answer(reply), renderMode: 'plain-text' }])
  expect(host.querySelector('[data-code-learning-note]')).toBeNull()
  expect(host.textContent).toContain(reply)
})

it('does not inject study controls or infer an experiment from answer text and code', async () => {
  await render([answer('交互实验：二分查找的中点怎么变？\n\n```js\nconst mid = (lo + hi) >> 1\n```')])
  expect(host.querySelector('[data-assistant-action-buttons]')).not.toBeNull()
  expect(host.querySelectorAll('.ds-code-block-actions button')).toHaveLength(2)
  expect(host.querySelector('[data-learn-source], [data-learning-panel], [data-gen-ui-widget]')).toBeNull()
  expectUntouchedComposer()
})

it('displays the agent’s inline experiment immediately without a study menu or draft', async () => {
  const widgetId = `gw_${'a'.repeat(64)}`
  const genUi = { widgetId, sha256: 'a'.repeat(64), bytes: 10, title: '二分查找', mode: 'inline' }
  await render([{ kind: 'tool', id: 'tool', turnId: 'turn', summary: 'render_widget', status: 'success', meta: { genUi } }, answer('观察中点')])
  const card = host.querySelector(`[data-gen-ui-widget="${widgetId}"]`)
  expect(card?.textContent).toContain('二分查找')
  expect(host.querySelector('[data-capture-widget], [data-widget-learning], [data-learn-mode]')).toBeNull()
  expectUntouchedComposer()
})
