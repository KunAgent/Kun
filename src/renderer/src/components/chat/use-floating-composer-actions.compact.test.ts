/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { createElement } from 'react'
import { useChatStore } from '../../store/chat-store'
import { parseCompactCommand } from './floating-composer-commands'
import { useFloatingComposerActions } from './use-floating-composer-actions'
import type { FloatingComposerRenderContext } from './floating-composer-view-context'

let tree: ReactTestRenderer | undefined
const originalSendMessage = useChatStore.getState().sendMessage

afterEach(() => {
  if (tree) act(() => tree!.unmount())
  tree = undefined
  useChatStore.setState({ sendMessage: originalSendMessage })
})

function mountActions(overrides: Record<string, unknown> = {}) {
  const sendMessage = vi.fn(async () => true)
  useChatStore.setState({ sendMessage })
  const compactActiveThread = vi.fn(async () => undefined)
  const setInput = vi.fn()
  const push = vi.fn()
  const focusComposer = vi.fn()
  let actions!: FloatingComposerRenderContext
  const context = {
    route: 'chat',
    runtimeReady: true,
    busy: false,
    input: '/compact',
    queuedMessages: [],
    effectiveWorkspaceRoot: '/repo',
    dictationPrimaryActionRef: { current: null },
    primaryActionDisabled: false,
    draft: { textareaRef: { current: null }, focusComposer },
    composerRootRef: { current: null },
    inputHistory: { push },
    onSend: vi.fn(),
    setInput,
    setMode: vi.fn(),
    setGoalInputMode: vi.fn(),
    setGoalPanelOpen: vi.fn(),
    setActiveThreadGoal: vi.fn(),
    setActiveThreadGoalStatus: vi.fn(),
    clearActiveThreadGoal: vi.fn(),
    compactActiveThread,
    forkActiveThread: vi.fn(),
    archiveThread: vi.fn(),
    parseCompactCommand,
    parseNewCommand: () => false,
    parseGoalCommand: () => false,
    parseResearchCommand: () => false,
    parseReviewCommand: () => false,
    parseBtwCommand: () => false,
    parsedGoalCommand: false,
    slashCommands: [{ id: 'compact', disabled: false }],
    ...overrides
  } as unknown as FloatingComposerRenderContext
  function Harness() {
    actions = useFloatingComposerActions(context)
    return createElement('div')
  }
  act(() => { tree = create(createElement(Harness)) })
  return { actions, sendMessage, compactActiveThread, setInput, push, focusComposer }
}

describe('composer /swarm routing', () => {
  it('inserts the argument prefix without dispatching or switching modes', () => {
    const command = { id: 'swarm', disabled: false }
    const onSend = vi.fn(), setMode = vi.fn()
    const h = mountActions({ input: '/swarm', highlightedSlashCommand: command, slashCommands: [command], onSend, setMode })
    act(() => h.actions.handlePrimaryAction())
    expect(h.setInput).toHaveBeenCalledWith('/swarm ')
    expect(h.focusComposer).toHaveBeenCalledOnce()
    expect(setMode).not.toHaveBeenCalled()
    expect(onSend).not.toHaveBeenCalled()
    expect(h.sendMessage).not.toHaveBeenCalled()
  })

  it('leaves a complete objective to the normal attachment-aware submit controller', () => {
    const onSend = vi.fn()
    const h = mountActions({ input: '/swarm check both modules', onSend })
    act(() => h.actions.handlePrimaryAction())
    expect(onSend).toHaveBeenCalledOnce()
    expect(h.sendMessage).not.toHaveBeenCalled()
  })
})

describe('composer /compact routing for external agents', () => {
  it.each(['/compact', '/压缩', '/summarize'])('forwards %s verbatim when nativeCompactCommand is present', (input) => {
    const h = mountActions({
      input,
      nativeCompactCommand: { text: '/compact', acceptsArgs: false },
      slashCommands: [{ id: 'harness:compact', kind: 'harness', nativeText: '/compact', disabled: false }]
    })
    act(() => h.actions.handlePrimaryAction())
    expect(h.sendMessage).toHaveBeenCalledWith('/compact')
    expect(h.compactActiveThread).not.toHaveBeenCalled()
    expect(h.setInput).toHaveBeenCalledWith('')
    expect(h.push).toHaveBeenCalledWith('/compact')
  })

  it('includes reason arguments only when the native compact command declares acceptsArgs', () => {
    const bare = mountActions({
      input: '/compact focus on auth',
      nativeCompactCommand: { text: '/compact', acceptsArgs: false }
    })
    act(() => bare.actions.handlePrimaryAction())
    expect(bare.sendMessage).toHaveBeenCalledWith('/compact')

    act(() => tree!.unmount())
    tree = undefined
    const withArgs = mountActions({
      input: '/compact focus on auth',
      nativeCompactCommand: { text: '/compact', acceptsArgs: true }
    })
    act(() => withArgs.actions.handlePrimaryAction())
    expect(withArgs.sendMessage).toHaveBeenCalledWith('/compact focus on auth')
  })

  it('forwards applySlashCommand("compact") to sendMessage for a reopened Devin thread and keeps Kun compaction otherwise', () => {
    const devin = mountActions({
      nativeCompactCommand: { text: '/compact', acceptsArgs: false }
    })
    act(() => devin.actions.applySlashCommand('compact'))
    expect(devin.sendMessage).toHaveBeenCalledWith('/compact')
    expect(devin.compactActiveThread).not.toHaveBeenCalled()

    act(() => tree!.unmount())
    tree = undefined
    const kun = mountActions({ nativeCompactCommand: null })
    act(() => kun.actions.applySlashCommand('compact'))
    expect(kun.compactActiveThread).toHaveBeenCalledOnce()
    expect(kun.sendMessage).not.toHaveBeenCalled()
  })

  it('auto-detects harness:compact from slashCommands when nativeCompactCommand is omitted', () => {
    const h = mountActions({
      input: '/compact',
      slashCommands: [{ id: 'harness:compact', kind: 'harness', nativeText: '/compact', disabled: false }]
    })
    act(() => h.actions.handlePrimaryAction())
    expect(h.sendMessage).toHaveBeenCalledWith('/compact')
    expect(h.compactActiveThread).not.toHaveBeenCalled()
  })

  it('sends other advertised native slash commands verbatim instead of letting builtin parsers hijack them', () => {
    const onNewCommand = vi.fn()
    const h = mountActions({
      input: '/new',
      onNewCommand,
      parseNewCommand: (text: string) => text.trim() === '/new',
      slashCommands: [
        { id: 'new', disabled: false },
        { id: 'harness:new', kind: 'harness', nativeText: '/new', disabled: false }
      ]
    })
    act(() => h.actions.handlePrimaryAction())
    expect(h.sendMessage).toHaveBeenCalledWith('/new')
    expect(onNewCommand).not.toHaveBeenCalled()

    act(() => tree!.unmount())
    tree = undefined
    const disabled = mountActions({
      input: '/context',
      slashCommands: [{ id: 'harness:context', kind: 'harness', nativeText: '/context', disabled: true }]
    })
    act(() => disabled.actions.handlePrimaryAction())
    act(() => disabled.actions.applySlashCommand('harness:context'))
    expect(disabled.sendMessage).not.toHaveBeenCalled()
  })
})
