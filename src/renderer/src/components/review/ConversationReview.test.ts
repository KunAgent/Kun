import { createElement, type ComponentProps } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatBlock } from '../../agent/types'
import type { ChatState } from '../../store/chat-store-types'
import { useChatStore } from '../../store/chat-store'
import { ChangeInspector } from '../ChangeInspector'
import { DiffView } from '../DiffView'
import type { ConversationDiffReview } from './ConversationReview'

vi.mock('../DiffView', () => ({ DiffView: () => null }))
vi.mock('../../store/chat-store', async () => {
  const { create } = await import('zustand')
  return { useChatStore: create<Partial<ChatState>>(set => ({
    selectInspectorItem: id => set({ inspectorSelectedId: id })
  })) }
})

const send = vi.fn<ChatState['sendMessage']>()
const old = { side: 'old' as const, line: 1, lines: ['before', 'removed'], hunk: 0 }
const second = { side: 'new' as const, line: 1, lines: ['later'], hunk: 1 }
function file(name: string, after = 'after', turnId = 'turn1'): ChatBlock {
  return {
    kind: 'tool', id: name, summary: name, status: 'success', toolKind: 'file_change', turnId,
    filePath: name, detail: `--- a/${name}\n+++ b/${name}\n@@ -1,2 +1 @@\n-before\n-removed\n+${after}\n@@ -1 +1 @@\n-again\n+later`
  }
}
const files = [file('a.ts'), file('b.ts')]
let tree: ReactTestRenderer
const storage = new Map<string, string>()
const props = { blocks: files, onCollapse: vi.fn(), reviewThreadId: 'one', workspaceRoot: '/ws' }
function update(changes: Partial<ComponentProps<typeof ChangeInspector>> = {}): void {
  act(() => tree.update(createElement(ChangeInspector, { ...props, ...changes })))
}
function diff(): ConversationDiffReview {
  return tree.root.findByType(DiffView).props.review
}
function button(label: string, index = 0) {
  const match = tree.root.findAllByType('button').filter(node => label === '解决'
    ? node.children.join('') === label : node.children.join('').includes(label))[index]
  if (!match) throw new Error(`Missing button: ${label}`)
  return match
}
function click(label: string, index = 0): void {
  act(() => { button(label, index).props.onClick() })
}
function text(value: string): void {
  act(() => tree.root.findByType('textarea').props.onChange({ target: { value } }))
}
function add(value: string, selection: ConversationDiffReview['markers'][number] = old): void {
  act(() => diff().onSelect(selection))
  text(value)
  click('保存批注')
}
function preview(): string {
  click('预览未解决批注')
  return tree.root.findByType('pre').children.join('')
}
const submit = async (): Promise<void> => {
  await act(async () => { await button('发送给原会话 Agent').props.onClick() })
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  storage.clear()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value)
  })
  send.mockReset().mockResolvedValue(true)
  useChatStore.setState({
    workspaceRoot: '/ws', activeThreadId: 'one', route: 'chat', threads: [], inspectorSelectedId: null,
    sendMessage: send, extensionComposerContexts: [], blocks: [], currentTurnUserId: null, busy: false
  })
  act(() => { tree = create(createElement(ChangeInspector, props)) })
})
afterEach(() => {
  act(() => tree.unmount())
  vi.unstubAllGlobals()
})

describe('conversation change review', () => {
  it('keeps multiple ranges, including repeated line numbers, and refocuses on every jump across files', () => {
    add('old range')
    add('same line in later hunk', second)
    expect(diff().markers).toEqual([old, second])
    act(() => useChatStore.getState().selectInspectorItem('a.ts'))
    expect(diff().markers).toEqual([])
    add('other file')
    click('片段 2')
    expect(tree.root.findByType(DiffView).props.patch).toContain('b.ts')
    const focus = diff().focus
    expect(focus).toEqual(second)
    click('片段 2')
    expect(diff().focus).not.toBe(focus)
    click('旧行 1–2')
    expect(diff().focus).toEqual(old)
    click('编辑')
    text('edited')
    click('保存批注')
    click('解决')
    expect(diff().markers).toEqual([second])
    act(() => tree.unmount())
    act(() => { tree = create(createElement(ChangeInspector, props)) })
    expect(diff().markers).toEqual([second])
    click('恢复')
    expect(diff().markers).toEqual([old, second])
    expect(preview()).toContain('edited')
  })

  it('scopes local records by project, thread and view; a new turn invalidates identical diffs', () => {
    add('session')
    update({ workspaceRoot: '/WS' })
    expect(diff().markers).toEqual([])
    update({ reviewThreadId: 'two' })
    expect(diff().markers).toEqual([])
    update({ isolated: true })
    expect(diff().markers).toEqual([])
    add('turn only', second)
    update({ isolated: true, blocks: [file('b.ts', 'after', 'turn2')] })
    expect(diff().markers).toEqual([])
    expect(button('片段 2').props.disabled).toBe(true)
    update()
    expect(diff().markers).toEqual([old])
    update({ reviewThreadId: undefined })
    expect(diff()).toBeUndefined()
    expect(storage.size).toBe(2)
  })

  it('rejects stale jumps, markers and preview even if only a different line changed; allows explicit re-anchoring', () => {
    add('check')
    click('旧行')
    preview()
    update({ blocks: [file('b.ts', 'other')] })
    expect(button('发送给原会话 Agent').props.disabled).toBe(true)
    click('返回批注')
    expect(diff().focus).toBeUndefined()
    expect(diff().markers).toEqual([])
    expect(button('旧行').props.disabled).toBe(true)
    expect(JSON.stringify(tree.toJSON())).toContain('原定位已失效')
    click('复审并重新定位')
    expect(button('保存批注').props.disabled).toBe(true)
    expect(tree.root.findByType('textarea').props.value).toBe('check')
    act(() => diff().onSelect(second))
    click('保存批注')
    expect(diff().markers).toEqual([second])
    update({ blocks: [] })
    expect(button('片段 2').props.disabled).toBe(true)
    expect(send).not.toHaveBeenCalled()
  })

  it('keeps the draft on a storage conflict and does not overwrite unreadable records', () => {
    add('original')
    const [key] = storage.keys()
    storage.set(key, '{broken')
    click('编辑')
    text('not saved yet')
    click('保存批注')
    expect(tree.root.findByType('textarea').props.value).toBe('not saved yet')
    expect(tree.root.findByProps({ role: 'status' }).children.join('')).toContain('保存失败')
    update({ reviewThreadId: 'two' })
    update()
    expect(diff()).toBeUndefined()
    expect(tree.root.findByProps({ role: 'alert' }).children.join('')).toContain('无法读取')
    expect(storage.get(key)).toBe('{broken')
  })

  it('sends only the exact preview once, without writing or merging the composer draft', async () => {
    add('check this')
    add('already fixed', second)
    click('解决', 1)
    const message = preview()
    for (const part of ['b.ts', '旧行 1–2', 'before', 'removed', 'check this', '补丁版本']) expect(message).toContain(part)
    expect(message).not.toContain('already fixed')
    expect(send).not.toHaveBeenCalled()
    const confirm = button('发送给原会话 Agent').props.onClick
    await act(async () => { await Promise.all([confirm(), confirm()]) })
    expect(send).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledWith(message, 'agent', expect.objectContaining({
      expectedThreadId: 'one', submissionGuard: expect.any(Function), attachmentIds: [],
      attachments: [], fileReferences: [], composerContexts: []
    }))
    expect(diff().markers).toEqual([old])
  })

  it('allows only its own optimistic message to displace the last turn before admission', async () => {
    update({ isolated: true })
    add('turn comment')
    const message = preview()
    let finish!: (accepted: boolean) => void
    send.mockImplementation(() => new Promise<boolean>(resolve => { finish = resolve }))
    let response!: Promise<void>
    act(() => { response = button('发送给原会话 Agent').props.onClick() })
    const guard = send.mock.calls[0][2]!.submissionGuard!
    update({ isolated: true, blocks: [] })
    expect(guard()).toBe(false)
    useChatStore.setState({ currentTurnUserId: 'user', blocks: [{ kind: 'user', id: 'user', text: message }] })
    expect(guard()).toBe(true)
    update({ reviewThreadId: 'two' })
    expect(guard()).toBe(false)
    await act(async () => { finish(false); await response })
  })

  it('guards the original project, thread and pending context both before send and at admission', async () => {
    add('isolated')
    preview()
    useChatStore.setState({ activeThreadId: 'two' })
    await submit()
    act(() => useChatStore.setState({ activeThreadId: 'one', workspaceRoot: '/other' }))
    await submit()
    const draft = [{ workspaceRoot: '/ws', threadId: 'one', attachment: { attachmentId: 'draft' } }] as ChatState['extensionComposerContexts']
    act(() => useChatStore.setState({ workspaceRoot: '/ws', extensionComposerContexts: draft }))
    await submit()
    expect(send).not.toHaveBeenCalled()
    expect(useChatStore.getState().extensionComposerContexts).toBe(draft)
    useChatStore.setState({ extensionComposerContexts: [] })
    const checks: boolean[] = []
    send.mockImplementation(async (_text, _mode, opts) => {
      const guard = opts!.submissionGuard!
      checks.push(guard())
      useChatStore.setState({ extensionComposerContexts: draft })
      checks.push(guard())
      useChatStore.setState({ extensionComposerContexts: [], activeThreadId: 'two' })
      checks.push(guard())
      return guard()
    })
    await submit()
    expect(checks).toEqual([true, false, false])
    expect(send).toHaveBeenCalledTimes(1)
    expect(tree.root.findByProps({ role: 'alert' }).children.join('')).toContain('批注已保留')
  })
})
