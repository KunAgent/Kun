import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NormalizedThread } from '../agent/types'
import type { ChatState, ChatStoreGet, ChatStoreSet } from './chat-store-types'
import type { BrowserStorageLike } from '../lib/browser-storage'
import {
  emptyThreadWorktreeRegistry,
  markThreadWorktree,
  saveThreadWorktreeRegistry
} from '../lib/thread-worktree-registry'

const registryMock = vi.hoisted(() => ({
  getProvider: vi.fn()
}))

vi.mock('../agent/registry', () => ({
  getProvider: registryMock.getProvider
}))

import { createMaintenanceActions } from './chat-store-maintenance-actions'
import { composerDraftFor, forgetThreadComposerDraft, threadHasComposerDraft } from './composer-drafts'

class MemoryStorage implements BrowserStorageLike {
  private readonly values = new Map<string, string>()

  getItem(key: string): string | null {
    return this.values.get(key) ?? null
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value)
  }
}

function thread(id: string): NormalizedThread {
  return {
    id,
    title: id,
    updatedAt: '2026-06-04T00:00:00.000Z',
    model: 'deepseek-v4-pro',
    mode: 'agent',
    workspace: '/workspace/deepseek-gui',
    status: 'idle',
    goal: null
  }
}

describe('chat-store deleteThread responsiveness', () => {
  beforeEach(() => {
    registryMock.getProvider.mockReset()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('resolves immediately after runtime delete without waiting for slow refreshThreads or releaseWorktree', async () => {
    const storage = new MemoryStorage()
    saveThreadWorktreeRegistry(
      markThreadWorktree(
        'thr_heavy',
        {
          projectPath: '/workspace/deepseek-gui',
          worktreePath: '/tmp/wt-0',
          branch: 'kun/wt-0',
          poolIndex: 0
        },
        emptyThreadWorktreeRegistry()
      ),
      storage
    )

    let releaseWorktreeDone!: () => void
    const releaseWorktree = vi.fn(() => new Promise<void>((resolve) => {
      releaseWorktreeDone = resolve
    }))
    let refreshDone!: () => void
    const refreshThreads = vi.fn(() => new Promise<void>((resolve) => {
      refreshDone = resolve
    }))

    vi.stubGlobal('window', {
      localStorage: storage,
      kunGui: { releaseWorktree }
    })

    const provider = {
      deleteThread: vi.fn(async (_threadId: string) => undefined)
    }
    registryMock.getProvider.mockReturnValue(provider)

    const state = {
      runtimeConnection: 'ready',
      route: 'chat',
      activeThreadId: 'thr_heavy',
      threads: [thread('thr_heavy'), thread('thr_other')],
      adeThreads: [],
      lastAdeThreadId: null,
      watchTurnCompletion: { thr_heavy: true },
      unreadThreadIds: { thr_heavy: true },
      error: null,
      refreshThreads
    } as unknown as ChatState

    const set: ChatStoreSet = (partial) => {
      const next = typeof partial === 'function' ? partial(state) : partial
      Object.assign(state, next)
    }
    const get: ChatStoreGet = () => state
    const actions = createMaintenanceActions({
      set,
      get,
      sseAbortRef: { current: null }
    })

    await actions.deleteThread('thr_heavy')

    expect(provider.deleteThread).toHaveBeenCalledWith('thr_heavy')
    expect(state.threads.map((item) => item.id)).toEqual(['thr_other'])
    expect(state.activeThreadId).toBeNull()
    expect(refreshThreads).toHaveBeenCalledTimes(1)
    expect(releaseWorktree).toHaveBeenCalledWith({
      projectPath: '/workspace/deepseek-gui',
      poolIndex: 0
    })

    releaseWorktreeDone()
    refreshDone()
  })

  it('does not abort or clear the newly selected thread if activeThreadId changed during deleteThread (H46b)', async () => {
    let resolveDelete!: () => void
    const provider = {
      deleteThread: vi.fn(() => new Promise<void>((resolve) => { resolveDelete = resolve }))
    }
    registryMock.getProvider.mockReturnValue(provider)
    vi.stubGlobal('window', { localStorage: new MemoryStorage(), kunGui: {} })

    const threadBStream = new AbortController()
    const sseAbortRef = { current: new AbortController() as AbortController | null }
    const state = {
      runtimeConnection: 'ready',
      route: 'chat',
      activeThreadId: 'thr_a',
      threads: [thread('thr_a'), thread('thr_b')],
      adeThreads: [],
      lastAdeThreadId: null,
      watchTurnCompletion: { thr_a: true, thr_b: true },
      unreadThreadIds: { thr_a: true },
      error: null,
      refreshThreads: vi.fn(async () => undefined)
    } as unknown as ChatState
    const set: ChatStoreSet = (partial) => {
      Object.assign(state, typeof partial === 'function' ? partial(state) : partial)
    }
    const actions = createMaintenanceActions({ set, get: () => state, sseAbortRef })

    const draftA = composerDraftFor('thread:thr_a')
    draftA.setState({ text: 'delete only this draft' })
    const deleting = actions.deleteThread('thr_a')
    expect(threadHasComposerDraft('thr_a')).toBe(true)
    // User switches to thread B while deleteThread('thr_a') is in flight.
    state.activeThreadId = 'thr_b'
    composerDraftFor('thread:thr_b').setState({ text: 'keep this draft' })
    sseAbortRef.current = threadBStream
    resolveDelete()
    await deleting

    draftA.setState({ text: 'late callback' })
    expect(threadHasComposerDraft('thr_a')).toBe(false)
    expect(composerDraftFor('thread:thr_b').getState().text).toBe('keep this draft')
    forgetThreadComposerDraft('thr_b')
    expect(state.activeThreadId).toBe('thr_b')
    expect(threadBStream.signal.aborted).toBe(false)
    expect(sseAbortRef.current).toBe(threadBStream)
    expect(state.threads.map((item) => item.id)).toEqual(['thr_b'])
  })

  it('clears selection if the user switched into the deleted thread while deleteThread was in flight (H46b)', async () => {
    let resolveDelete!: () => void
    const provider = {
      deleteThread: vi.fn(() => new Promise<void>((resolve) => { resolveDelete = resolve }))
    }
    registryMock.getProvider.mockReturnValue(provider)
    vi.stubGlobal('window', { localStorage: new MemoryStorage(), kunGui: {} })

    const targetStream = new AbortController()
    const sseAbortRef = { current: null as AbortController | null }
    const state = {
      runtimeConnection: 'ready',
      route: 'chat',
      activeThreadId: 'thr_a',
      threads: [thread('thr_a'), thread('thr_b')],
      adeThreads: [],
      lastAdeThreadId: null,
      watchTurnCompletion: {},
      unreadThreadIds: {},
      error: null,
      refreshThreads: vi.fn(async () => undefined)
    } as unknown as ChatState
    const set: ChatStoreSet = (partial) => {
      Object.assign(state, typeof partial === 'function' ? partial(state) : partial)
    }
    const actions = createMaintenanceActions({ set, get: () => state, sseAbortRef })

    const deleting = actions.deleteThread('thr_b')
    state.activeThreadId = 'thr_b'
    sseAbortRef.current = targetStream
    resolveDelete()
    await deleting

    expect(state.activeThreadId).toBeNull()
    expect(targetStream.signal.aborted).toBe(true)
    expect(sseAbortRef.current).toBeNull()
  })
})
