// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PromptOptimizationResult } from '@shared/kun-gui-api'
import i18n from '../../i18n'
import { useChatStore } from '../../store/chat-store'
import { readComposerDraft, setComposerDraft } from '../../store/composer-draft-store'
import { ChatComposerSurface } from './workbench-chat-live-surface'
import { useWorkbenchComposerSubmitController } from './useWorkbenchComposerSubmitController'
import { controllerParams } from './useWorkbenchComposerSubmitController.test-helpers'

const original = '请检查优化提示词之后为什么不能发送。'
const rewritten = '问题描述\n优化提示词完成后，发送被阻塞。\n\n验收标准\n发送按钮和回车都能提交当前草稿。'
const optimizePrompt = vi.fn<() => Promise<PromptOptimizationResult>>()
const sendMessage = vi.fn(async () => true)
let container: HTMLDivElement
let root: Root

function CodeComposer() {
  const activeThreadId = useChatStore((state) => state.activeThreadId)
  const { handleSend } = useWorkbenchComposerSubmitController(controllerParams({
    route: 'chat', input: undefined, activeThreadId, workspaceRoot: '/repo', setInput: setComposerDraft, sendMessage
  }))
  return createElement(ChatComposerSurface, {
    emptyTaskLayout: true,
    composerProps: {
      mode: 'agent', setMode: vi.fn(), busy: false, runtimeReady: true, hasActiveThread: false,
      taskSurface: 'code', composerModel: 'deepseek-v4-flash', composerProviderId: 'deepseek',
      composerPickList: ['deepseek-v4-flash'], onComposerModelChange: vi.fn(),
      queuedMessages: [], onRemoveQueuedMessage: vi.fn(), onSend: handleSend, onInterrupt: vi.fn()
    }
  })
}

const textarea = () => container.querySelector<HTMLTextAreaElement>('textarea')!
const sendButton = () => container.querySelector<HTMLButtonElement>('[data-primary-action="submit"]')!
const enhanceButton = () => container.querySelector<HTMLButtonElement>('[data-prompt-enhance-state]')!
const enter = () => document.activeElement?.dispatchEvent(
  new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
)

beforeEach(async () => {
  vi.clearAllMocks()
  // Exercise the first interaction after React commits, without a later paint callback.
  vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(1)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('kunGui', {
    platform: 'darwin',
    getSettings: async () => ({
      composerSendKey: 'enter',
      agents: { kun: { promptOptimization: { enabled: true, providerId: 'deepseek', model: 'deepseek-v4-flash' } } }
    }),
    optimizePrompt,
    cancelPromptOptimization: vi.fn(async () => undefined)
  })
  await i18n.changeLanguage('en')
  useChatStore.setState({ route: 'chat', workspaceRoot: '/repo', activeThreadId: null, threadLoadingId: null, blocks: [] })
  setComposerDraft(original)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => root.render(createElement(CodeComposer)))
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  setComposerDraft('')
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('Code composer drafts', () => {
  it('returns a rejected send to its owner without changing another conversation', async () => {
    let finish!: (sent: boolean) => void
    sendMessage.mockImplementationOnce(() => new Promise<boolean>((resolve) => { finish = resolve }))
    await act(async () => {
      useChatStore.setState({ activeThreadId: 'pending-a' })
      setComposerDraft('  保留缩进\n第二行  ')
    })
    await act(async () => sendButton().click())
    expect(sendMessage).toHaveBeenCalledOnce()
    expect(textarea().value).toBe('')
    await act(async () => {
      useChatStore.setState({ activeThreadId: 'pending-b' })
      setComposerDraft('会话 B 的新内容')
      finish(false)
    })
    expect(textarea().value).toBe('会话 B 的新内容')
    await act(async () => useChatStore.setState({ activeThreadId: 'pending-a' }))
    expect(textarea().value).toBe('  保留缩进\n第二行  ')
  })

  it('switches the visible draft with the conversation and consumes only the sent one', async () => {
    const select = async (activeThreadId: string | null) => {
      await act(async () => useChatStore.setState({ activeThreadId }))
    }
    await select('draft-a')
    expect(textarea().value).toBe('')
    await act(async () => setComposerDraft('草稿 A\n第二行'))
    await select('draft-b')
    expect(textarea().value).toBe('')
    await act(async () => setComposerDraft((current) => `${current}草稿 B`))
    await select('draft-a')
    expect(textarea().value).toBe('草稿 A\n第二行')
    await act(async () => sendButton().click())
    expect(sendMessage).toHaveBeenCalledExactlyOnceWith('草稿 A\n第二行', 'agent', expect.anything())
    await select('draft-b')
    expect(textarea().value).toBe('草稿 B')
    await act(async () => setComposerDraft(''))
    await select('draft-a')
    expect(textarea().value).toBe('')
    await select(null)
    expect(textarea().value).toBe(original)
  })
})

describe('Code composer submit after prompt enhancement', () => {
  it.each(['button', 'Enter'] as const)('sends the rewritten draft via %s while Undo is visible', async (method) => {
    let finish!: (result: PromptOptimizationResult) => void
    optimizePrompt.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))

    await act(async () => {
      enhanceButton().focus()
      enhanceButton().click()
    })
    expect(sendButton().disabled).toBe(true)
    await act(async () => {
      sendButton().click()
      textarea().focus()
      enter()
      enhanceButton().focus()
    })
    expect(sendMessage).not.toHaveBeenCalled()

    await act(async () => finish({ ok: true, text: rewritten, model: 'deepseek-v4-flash', providerId: 'deepseek' }))
    expect(textarea().value).toBe(rewritten)
    expect(textarea().readOnly).toBe(false)
    expect(sendButton().disabled).toBe(false)
    expect(container.querySelector('[data-prompt-enhance-status="done"]')).not.toBeNull()
    await act(async () => {
      if (method === 'button') sendButton().click()
      else enter()
    })
    expect(sendMessage).toHaveBeenCalledExactlyOnceWith(rewritten, 'agent', expect.anything())
    expect(readComposerDraft()).toBe('')
  })

  it.each(['button', 'Enter'] as const)('sends without enhancing via %s', async (method) => {
    await act(async () => {
      if (method === 'button') sendButton().click()
      else { textarea().focus(); enter() }
    })
    expect(optimizePrompt).not.toHaveBeenCalled()
    expect(sendMessage).toHaveBeenCalledExactlyOnceWith(original, 'agent', expect.anything())
    expect(readComposerDraft()).toBe('')
  })
})
