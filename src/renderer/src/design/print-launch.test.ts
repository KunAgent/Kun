import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useChatStore } from '../store/chat-store'
import {
  markThreadWorkspacePreparing, markThreadWorkspacePrepFailed, receiveTaskWorkspaceThreadEvent,
  useTaskWorkspaceStore
} from '../store/task-workspace-store'
import { newPrintThread, printOwnerCurrent } from './print-launch'
import { threadDocumentId } from './thread-whiteboard'

const originalChat = useChatStore.getState()
const originalPrep = useTaskWorkspaceStore.getState()
const threadId = 'print-task'
const workspaceId = 'workspace-1'
const sourceRoot = '/repo'
const path = '/tasks/print'
const thread = { id: threadId, workspace: sourceRoot } as typeof originalChat.threads[number]
const bound = { ...thread, workspace: path, taskWorkspaceId: workspaceId }

beforeEach(() => {
  vi.useFakeTimers()
  useChatStore.setState({ activeThreadId: null, threads: [], composerProjectDefaults: null,
    createThread: async () => {
      useChatStore.setState({ activeThreadId: threadId, threads: [thread] })
      markThreadWorkspacePreparing(threadId, workspaceId, sourceRoot)
      return threadId
    } })
})

afterEach(() => {
  useChatStore.setState(originalChat)
  useTaskWorkspaceStore.setState(originalPrep)
  vi.useRealTimers()
})

describe('newPrintThread', () => {
  it('waits through ready and binding, then pins the acknowledged thread workspace', async () => {
    const settled = vi.fn()
    const pending = newPrintThread(sourceRoot, () => true)
    void pending.then(settled)
    await vi.advanceTimersByTimeAsync(0)
    receiveTaskWorkspaceThreadEvent({ threadId, workspaceId, state: 'ready', workspace: { sourceRoot, path } })
    await vi.advanceTimersByTimeAsync(0)
    expect(settled).not.toHaveBeenCalled()
    const prep = useTaskWorkspaceStore.getState().prepByThread[threadId]
    useTaskWorkspaceStore.setState({ prepByThread: { [threadId]: { ...prep, state: 'setting-up' } } })
    useChatStore.setState({ threads: [bound] })
    await vi.advanceTimersByTimeAsync(0)
    expect(settled).not.toHaveBeenCalled()
    useTaskWorkspaceStore.setState({ prepByThread: { [threadId]: { ...prep, bound: true } } })
    const owner = await pending
    expect(owner).toEqual({ threadId, workspaceRoot: path, taskWorkspaceId: workspaceId, documentId: threadDocumentId(threadId) })
    expect(vi.getTimerCount()).toBe(0)
    useChatStore.setState({ threads: [{ ...bound, taskWorkspaceId: 'replacement' }] })
    expect(printOwnerCurrent(owner!)).toBe(false)
  })

  it('exits immediately on binding failure and ignores late success', async () => {
    const current = vi.fn(() => true)
    const pending = newPrintThread(sourceRoot, current)
    await vi.advanceTimersByTimeAsync(0)
    markThreadWorkspacePrepFailed(threadId, 'binding rejected')
    await expect(pending).resolves.toBeNull()
    expect(vi.getTimerCount()).toBe(0)
    current.mockClear()
    receiveTaskWorkspaceThreadEvent({ threadId, workspaceId, state: 'ready', workspace: { sourceRoot, path } })
    useChatStore.setState({ threads: [bound] })
    expect(current).not.toHaveBeenCalled()
  })

  it('times out without accepting the source checkout when only the thread isolation intent is known', async () => {
    useChatStore.setState({ createThread: async () => {
      useChatStore.setState({ activeThreadId: threadId, threads: [
        { ...thread, executionConfig: { isolation: 'worktree' } } as typeof thread
      ] })
      return threadId
    } })
    const pending = newPrintThread(sourceRoot, () => true)
    const settled = vi.fn()
    void pending.then(settled)
    await vi.advanceTimersByTimeAsync(29_999)
    expect(settled).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await expect(pending).resolves.toBeNull()
  })
})
