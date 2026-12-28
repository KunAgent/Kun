// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ChatBlock } from '../../agent/types'
import i18n from '../../i18n'
import { useChatStore } from '../../store/chat-store'
import { upsertUserBlock } from '../../store/chat-store-runtime-helpers'
import { MessageTimeline } from './MessageTimeline'
import { groupTurns, sameTurnContent } from './message-timeline-turns'

const text = '【小 Kun 自动跟进 · 验证】\n检查本轮结果，保留 <details> 原文。'
const event = { itemId: 'follow', turnId: 'turn', text }
const identity = '小 Kun · 自动跟进'
const previous = useChatStore.getState()
const language = i18n.language
let host: HTMLDivElement
let root: Root

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  await i18n.changeLanguage('zh')
  useChatStore.setState({ route: 'chat', busy: false, activeThreadId: 'thread' })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  useChatStore.setState(previous)
  await i18n.changeLanguage(language)
  vi.unstubAllGlobals()
})

async function render(blocks: ChatBlock[]) {
  await act(async () => root.render(createElement(MessageTimeline, {
    blocks, activeThreadId: 'thread', surface: 'desktop', live: '', liveReasoning: '',
    runtimeConnection: 'ready', onRetryConnection: () => undefined, onOpenSettings: () => undefined
  })))
}

it('changes identity on metadata-only updates and discloses the original text without edit or resend', async () => {
  const displayText = '核对本轮测试结果'
  const ordinary = upsertUserBlock([], { ...event, meta: { displayText } })
  await render(ordinary)
  expect(host.querySelector('[data-watch-action]')).toBeNull()
  expect(host.querySelector('[data-user-message-edit]')).not.toBeNull()

  const follow = upsertUserBlock(ordinary, { ...event, meta: { watchAction: 'verify' } })
  expect(sameTurnContent(groupTurns(ordinary)[0], groupTurns(follow)[0])).toBe(false)
  await render(follow)
  const card = host.querySelector<HTMLElement>('[data-watch-action="verify"]')!
  expect(card.dataset.timelineBlockId).toBe('follow')
  expect(card.textContent).toContain(identity)
  expect(card.textContent).toContain(displayText)
  expect(host.textContent).not.toContain(text)
  expect(host.querySelector('.timeline-jump-rail button')?.getAttribute('aria-label')).toContain(identity)
  const button = card.querySelector('button')!
  const body = document.getElementById(button.getAttribute('aria-controls')!)!
  expect(button.getAttribute('aria-expanded')).toBe('false')
  await act(async () => button.click())
  expect(button.getAttribute('aria-expanded')).toBe('true')
  expect(body.textContent).toBe(text)
  expect(host.querySelector('.ds-user-message, [data-user-message-actions], [data-user-message-edit], [data-rewind-resend]')).toBeNull()
  await act(async () => button.click())
  expect(body.hidden).toBe(true)
  expect(card.textContent).toContain(displayText)
})

it('keeps both opening and appended follow-ups visible even alongside conflicting notice hints', async () => {
  await render([
    { kind: 'user', id: 'open', turnId: 'turn', text: 'first', meta: { watchAction: 'continue', messageSource: 'graph_runtime' } },
    { kind: 'user', id: 'next', turnId: 'turn', text: 'second', meta: { watchAction: 'repair', messageSource: 'background_shell' } }
  ])
  const cards = host.querySelectorAll('[data-watch-action]')
  expect(cards).toHaveLength(2)
  expect(cards[0].textContent).toContain('继续推进任务')
  expect(cards[1].textContent).toContain('修复问题')
  expect(host.querySelector('.ds-user-message')).toBeNull()
})
