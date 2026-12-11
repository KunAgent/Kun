import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DesignTaskProfile } from '../agent/design-task-profile'
import {
  emptyDesignThreadRegistry,
  isDesignThreadId,
  markDesignThread,
  readDesignThreadRegistry,
  saveDesignThreadRegistry
} from '../design/design-thread-registry'
import { clearDesignChatHistoryMutationsForTests } from '../design/design-chat-transcript'

const registryMock = vi.hoisted(() => ({
  getProvider: vi.fn()
}))

vi.mock('../agent/registry', () => ({
  getProvider: registryMock.getProvider
}))

import {
  createMaintenanceHarness,
  MaintenanceMemoryStorage as MemoryStorage,
  maintenanceTestThread as thread
} from './chat-store-maintenance-test-support'

const buildHarness = (options?: Parameters<typeof createMaintenanceHarness>[1]) =>
  createMaintenanceHarness(registryMock.getProvider, options)

afterEach(() => {
  clearDesignChatHistoryMutationsForTests()
  vi.unstubAllGlobals()
})
describe('chat-store-maintenance-actions fork actions', () => {
  beforeEach(() => {
    registryMock.getProvider.mockReset()
  })

  it('forks the active thread from a specific turn and selects the new thread', async () => {
    const { actions, provider, refreshThreads, selectThread, state } = buildHarness()
    state.blocks = [
      { kind: 'user', id: 'user_1', turnId: 'turn_1', text: 'question' },
      { kind: 'assistant', id: 'assistant_1', turnId: 'turn_1', text: 'answer' },
      { kind: 'user', id: 'user_2', turnId: 'turn_2', text: 'later question' }
    ]

    await actions.forkThreadFromTurn(' turn_1 ')

    expect(provider.forkThread).toHaveBeenCalledWith('thr_existing', { turnId: 'turn_1' })
    expect(refreshThreads).toHaveBeenCalledTimes(1)
    expect(selectThread).toHaveBeenCalledWith('thr_forked')
    expect(state.activeThreadId).toBe('thr_forked')
  })

  it('allows forking the active thread and a historical turn while the parent thread is busy', async () => {
    const activeFork = buildHarness()
    activeFork.state.busy = true
    activeFork.state.blocks = [
      { kind: 'user', id: 'user_1', turnId: 'turn_1', text: 'running question' }
    ]

    await activeFork.actions.forkActiveThread()

    expect(activeFork.provider.forkThread).toHaveBeenCalledWith('thr_existing', undefined)
    expect(activeFork.selectThread).toHaveBeenCalledWith('thr_forked')
    expect(activeFork.state.error).toBeNull()

    const turnFork = buildHarness()
    turnFork.state.busy = true
    turnFork.state.blocks = [
      { kind: 'user', id: 'user_1', turnId: 'turn_1', text: 'question' },
      { kind: 'assistant', id: 'assistant_1', turnId: 'turn_1', text: 'answer' },
      { kind: 'user', id: 'user_2', turnId: 'turn_2', text: 'still running' }
    ]

    await turnFork.actions.forkThreadFromTurn('turn_1')

    expect(turnFork.provider.forkThread).toHaveBeenCalledWith('thr_existing', { turnId: 'turn_1' })
    expect(turnFork.selectThread).toHaveBeenCalledWith('thr_forked')
    expect(turnFork.state.error).toBeNull()
  })

  it('clones a locked Design document and sends the independent target to the fork', async () => {
    const cleanup = vi.fn(async () => undefined)
    const cloneDesignDocumentForFork = vi.fn(async () => ({
      designDocumentTarget: { documentId: 'doc_fork', boardArtifactId: 'board_main' },
      operationId: 'design-clone-fork-test',
      cleanup
    }))
    const { actions, provider, refreshThreads, selectThread, state } = buildHarness({
      maintenanceDependencies: { cloneDesignDocumentForFork }
    })
    const designProfile: DesignTaskProfile = {
      version: 1,
      documentTarget: { documentId: 'doc_source', boardArtifactId: 'board_main' },
      outputMedium: 'html',
      target: 'web',
      preset: 'none',
      context: { tone: [] },
      lockedAtTurnId: 'turn_1'
    }
    state.threads = [{
      ...thread('thr_existing'),
      agentSurface: 'design',
      designProfile
    }]
    state.blocks = []

    await actions.forkActiveThread()

    expect(cloneDesignDocumentForFork).toHaveBeenCalledWith({
      workspaceRoot: '/workspace/deepseek-gui',
      sourceTarget: designProfile.documentTarget,
      operation: { kind: 'fork', sourceId: 'thr_existing', relation: 'fork' }
    })
    expect(provider.forkThread).toHaveBeenCalledWith('thr_existing', {
      designDocumentTarget: { documentId: 'doc_fork', boardArtifactId: 'board_main' },
      designCloneOperationId: 'design-clone-fork-test'
    })
    expect(cleanup).not.toHaveBeenCalled()
    expect(refreshThreads).toHaveBeenCalledTimes(1)
    expect(selectThread).toHaveBeenCalledWith('thr_forked')
  })

  it('rejects a historical Design fork before cloning the latest whiteboard', async () => {
    const cloneDesignDocumentForFork = vi.fn()
    const { actions, provider, state } = buildHarness({
      maintenanceDependencies: { cloneDesignDocumentForFork }
    })
    state.threads = [{
      ...thread('thr_existing'),
      agentSurface: 'design',
      designProfile: {
        version: 1,
        documentTarget: { documentId: 'doc_source', boardArtifactId: 'board_main' },
        outputMedium: 'html',
        target: 'web',
        preset: 'none',
        context: { tone: [] },
        lockedAtTurnId: 'turn_1'
      }
    }]

    await actions.forkThreadFromTurn('turn_1')

    expect(state.error).toContain('historical whiteboard snapshots are unavailable')
    expect(cloneDesignDocumentForFork).not.toHaveBeenCalled()
    expect(provider.forkThread).not.toHaveBeenCalled()
  })

  it('cleans the cloned Design document when the runtime rejects the fork', async () => {
    const cleanup = vi.fn(async () => undefined)
    const cloneDesignDocumentForFork = vi.fn(async () => ({
      designDocumentTarget: { documentId: 'doc_fork', boardArtifactId: 'board_main' },
      cleanup
    }))
    const { actions, provider, refreshThreads, selectThread, state } = buildHarness({
      maintenanceDependencies: { cloneDesignDocumentForFork }
    })
    state.threads = [{
      ...thread('thr_existing'),
      agentSurface: 'design',
      designProfile: {
        version: 1,
        documentTarget: { documentId: 'doc_source', boardArtifactId: 'board_main' },
        outputMedium: 'image',
        target: 'app',
        preset: 'ios',
        context: { tone: ['calm'] },
        lockedAtTurnId: 'turn_1'
      }
    }]
    provider.forkThread.mockRejectedValueOnce(new Error('HTTP 409 fork rejected'))

    await actions.forkActiveThread()

    expect(cleanup).toHaveBeenCalledTimes(1)
    expect(refreshThreads).not.toHaveBeenCalled()
    expect(selectThread).not.toHaveBeenCalled()
    expect(state.error).toContain('fork rejected')
  })

  it('retains and recovers a Design fork when the committed response is lost', async () => {
    const cleanup = vi.fn(async () => undefined)
    const commit = vi.fn(async () => undefined)
    const clonedTarget = { documentId: 'doc_fork_recovered', boardArtifactId: 'board_main' }
    const cloneDesignDocumentForFork = vi.fn(async () => ({
      designDocumentTarget: clonedTarget, cleanup, commit
    }))
    const { actions, provider, selectThread, state } = buildHarness({
      maintenanceDependencies: { cloneDesignDocumentForFork }
    })
    const designProfile: DesignTaskProfile = {
      version: 1,
      documentTarget: { documentId: 'doc_source', boardArtifactId: 'board_main' },
      outputMedium: 'html', target: 'web', preset: 'none', context: { tone: [] },
      lockedAtTurnId: 'turn_1'
    }
    state.threads = [{ ...thread('thr_existing'), agentSurface: 'code', designProfile }]
    state.blocks = []
    provider.forkThread.mockImplementationOnce(async () => {
      state.threads.push({
        ...thread('thr_fork_recovered'),
        forkedFromThreadId: 'thr_existing',
        designProfile: { ...designProfile, documentTarget: clonedTarget }
      })
      throw new Error('Failed to fetch after commit')
    })

    await actions.forkActiveThread()

    expect(provider.listThreads).toHaveBeenCalledWith({
      includeArchived: true, includeSide: true
    })
    expect(commit).toHaveBeenCalledOnce()
    expect(cleanup).not.toHaveBeenCalled()
    expect(selectThread).toHaveBeenCalledWith('thr_fork_recovered')
  })

  it('does not delete a Design clone when timeout lookup precedes a late commit', async () => {
    const cleanup = vi.fn(async () => undefined)
    const markRuntimeRequestStarted = vi.fn(async () => undefined)
    const clonedTarget = { documentId: 'doc_fork_late', boardArtifactId: 'board_main' }
    const cloneDesignDocumentForFork = vi.fn(async () => ({
      designDocumentTarget: clonedTarget, cleanup, markRuntimeRequestStarted
    }))
    const { actions, provider, state } = buildHarness({
      maintenanceDependencies: { cloneDesignDocumentForFork }
    })
    const designProfile: DesignTaskProfile = {
      version: 1,
      documentTarget: { documentId: 'doc_source', boardArtifactId: 'board_main' },
      outputMedium: 'html', target: 'web', preset: 'none', context: { tone: [] },
      lockedAtTurnId: 'turn_1'
    }
    state.threads = [{ ...thread('thr_existing'), agentSurface: 'code', designProfile }]
    state.blocks = []
    provider.forkThread.mockRejectedValueOnce(new Error('network timeout after request'))
    provider.listThreads.mockResolvedValueOnce([])

    await actions.forkActiveThread()
    state.threads.push({
      ...thread('thr_fork_late'),
      designProfile: { ...designProfile, documentTarget: clonedTarget }
    })

    expect(markRuntimeRequestStarted).toHaveBeenCalledOnce()
    expect(cleanup).not.toHaveBeenCalled()
    expect(state.threads.some((candidate) =>
      candidate.designProfile?.documentTarget.documentId === 'doc_fork_late'
    )).toBe(true)
  })
})

describe('chat-store-maintenance-actions Design resume', () => {
  beforeEach(() => {
    registryMock.getProvider.mockReset()
  })

  it('clones a locked document and supplies the independent target to resume', async () => {
    const cleanup = vi.fn(async () => undefined)
    const cloneDesignDocumentForResume = vi.fn(async () => ({
      designDocumentTarget: { documentId: 'doc_resumed', boardArtifactId: 'board_main' },
      operationId: 'design-clone-resume-test',
      cleanup
    }))
    const { actions, provider, refreshThreads, selectThread, state } = buildHarness({
      maintenanceDependencies: { cloneDesignDocumentForResume }
    })
    const designProfile: DesignTaskProfile = {
      version: 1,
      documentTarget: { documentId: 'doc_source', boardArtifactId: 'board_main' },
      outputMedium: 'html',
      target: 'app',
      preset: 'ios',
      presetSource: 'explicit',
      context: { tone: ['precise'] },
      lockedAtTurnId: 'turn_lock'
    }
    state.threads = [{
      ...thread('thr_existing'),
      agentSurface: 'design',
      designProfile
    }]

    await expect(actions.resumeSessionIntoThread('thr_existing', {
      model: 'deepseek-chat'
    })).resolves.toBe('thr_resumed')

    expect(cloneDesignDocumentForResume).toHaveBeenCalledWith({
      workspaceRoot: '/workspace/deepseek-gui',
      sourceTarget: designProfile.documentTarget,
      operation: { kind: 'resume', sourceId: 'thr_existing', relation: 'resume' }
    })
    expect(provider.resumeSession).toHaveBeenCalledWith('thr_existing', {
      model: 'deepseek-chat',
      workspace: '/workspace/deepseek-gui',
      designDocumentTarget: { documentId: 'doc_resumed', boardArtifactId: 'board_main' },
      designCloneOperationId: 'design-clone-resume-test'
    })
    expect(cleanup).not.toHaveBeenCalled()
    expect(refreshThreads).toHaveBeenCalledOnce()
    expect(selectThread).toHaveBeenCalledWith('thr_resumed')
  })

  it('cleans the prepared resume clone when runtime admission fails', async () => {
    const cleanup = vi.fn(async () => undefined)
    const cloneDesignDocumentForResume = vi.fn(async () => ({
      designDocumentTarget: { documentId: 'doc_resumed', boardArtifactId: 'board_main' },
      cleanup
    }))
    const { actions, provider, state } = buildHarness({
      maintenanceDependencies: { cloneDesignDocumentForResume }
    })
    state.threads = [{
      ...thread('thr_existing'),
      agentSurface: 'design',
      designProfile: {
        version: 1,
        documentTarget: { documentId: 'doc_source', boardArtifactId: 'board_main' },
        outputMedium: 'image',
        target: 'web',
        preset: 'none',
        presetSource: 'none',
        context: { tone: [] },
        lockedAtTurnId: 'turn_lock'
      }
    }]
    provider.resumeSession.mockRejectedValueOnce(new Error('HTTP 409 resume rejected'))

    await expect(actions.resumeSessionIntoThread('thr_existing')).resolves.toBeNull()
    expect(cleanup).toHaveBeenCalledOnce()
    expect(state.error).toContain('resume rejected')
  })

  it('recovers a committed Design resume after its HTTP response is lost', async () => {
    const cleanup = vi.fn(async () => undefined)
    const commit = vi.fn(async () => undefined)
    const clonedTarget = { documentId: 'doc_resumed_recovered', boardArtifactId: 'board_main' }
    const cloneDesignDocumentForResume = vi.fn(async () => ({
      designDocumentTarget: clonedTarget, cleanup, commit
    }))
    const { actions, provider, selectThread, state } = buildHarness({
      maintenanceDependencies: { cloneDesignDocumentForResume }
    })
    const designProfile: DesignTaskProfile = {
      version: 1,
      documentTarget: { documentId: 'doc_source', boardArtifactId: 'board_main' },
      outputMedium: 'html', target: 'web', preset: 'none', context: { tone: [] },
      lockedAtTurnId: 'turn_source'
    }
    state.threads = [{ ...thread('thr_existing'), agentSurface: 'code', designProfile }]
    provider.resumeSession.mockImplementationOnce(async () => {
      state.threads.push({
        ...thread('thr_resume_recovered'),
        designProfile: { ...designProfile, documentTarget: clonedTarget }
      })
      throw new Error('network connection closed after commit')
    })

    await expect(actions.resumeSessionIntoThread('thr_existing'))
      .resolves.toBe('thr_resume_recovered')

    expect(commit).toHaveBeenCalledOnce()
    expect(cleanup).not.toHaveBeenCalled()
    expect(selectThread).toHaveBeenCalledWith('thr_resume_recovered')
  })

  it('uses session-only Design metadata to clone an independent resume target', async () => {
    const cleanup = vi.fn(async () => undefined)
    const cloneDesignDocumentForResume = vi.fn(async () => ({
      designDocumentTarget: { documentId: 'doc_session_clone', boardArtifactId: 'board_session' },
      operationId: 'design-clone-session-test',
      cleanup
    }))
    const { actions, provider, state } = buildHarness({
      activeThreadId: null,
      maintenanceDependencies: { cloneDesignDocumentForResume }
    })
    state.threads = []
    provider.getResumeSessionMetadata.mockResolvedValueOnce({
      sessionId: 'session-only-design',
      sourceAgentSurface: 'design',
      workspace: '/workspace/session-only',
      sourceDesignProfile: {
        version: 1,
        documentTarget: { documentId: 'doc_session', boardArtifactId: 'board_session' },
        outputMedium: 'html',
        target: 'web',
        preset: 'none',
        context: { tone: [] },
        lockedAtTurnId: 'turn_session'
      },
      sourceDesignDocumentTarget: {
        documentId: 'doc_session',
        boardArtifactId: 'board_session'
      },
      requiresIndependentDesignTarget: true
    })

    await expect(actions.resumeSessionIntoThread('session-only-design'))
      .resolves.toBe('thr_resumed')

    expect(provider.getResumeSessionMetadata).toHaveBeenCalledWith('session-only-design')
    expect(cloneDesignDocumentForResume).toHaveBeenCalledWith({
      workspaceRoot: '/workspace/session-only',
      sourceTarget: { documentId: 'doc_session', boardArtifactId: 'board_session' },
      operation: { kind: 'resume', sourceId: 'session-only-design', relation: 'resume' }
    })
    expect(provider.resumeSession).toHaveBeenCalledWith('session-only-design', {
      workspace: '/workspace/session-only',
      designDocumentTarget: {
        documentId: 'doc_session_clone',
        boardArtifactId: 'board_session'
      },
      designCloneOperationId: 'design-clone-session-test'
    })
    expect(cleanup).not.toHaveBeenCalled()
  })

  it('fails closed when session-only Design metadata has no source workspace', async () => {
    const cloneDesignDocumentForResume = vi.fn()
    const { actions, provider, state } = buildHarness({
      activeThreadId: null,
      maintenanceDependencies: { cloneDesignDocumentForResume }
    })
    state.workspaceRoot = '/workspace/current-project'
    state.threads = []
    provider.getResumeSessionMetadata.mockResolvedValueOnce({
      sessionId: 'session-design-missing-workspace',
      sourceAgentSurface: 'code',
      sourceDesignDocumentTarget: {
        documentId: 'doc_session',
        boardArtifactId: 'board_session'
      },
      requiresIndependentDesignTarget: true
    })

    await expect(actions.resumeSessionIntoThread('session-design-missing-workspace'))
      .resolves.toBeNull()

    expect(cloneDesignDocumentForResume).not.toHaveBeenCalled()
    expect(provider.resumeSession).not.toHaveBeenCalled()
    expect(state.error).toContain('source workspace is unavailable')
  })
})

describe('chat-store-maintenance-actions compaction', () => {
  beforeEach(() => {
    registryMock.getProvider.mockReset()
  })

  it('does not mutate cumulative usage to simulate a smaller context', async () => {
    const { actions, provider, state } = buildHarness()
    const usage = {
      threadId: 'thr_existing',
      snapshot: {
        inputTokens: 120_000,
        outputTokens: 5_000,
        reasoningTokens: 0,
        cachedTokens: 80_000,
        cacheMissTokens: 40_000,
        cacheHitRate: 2 / 3,
        totalTokens: 125_000,
        costUsd: 1,
        costCny: null,
        tokenEconomySavingsTokens: 0,
        turns: 4
      }
    }
    Object.assign(provider, {
      compactThread: vi.fn(async () => ({ replacedTokens: 50_000 }))
    })
    Object.assign(state, {
      busy: false,
      lastTurnUsage: usage,
      usageRefreshKey: 7
    })

    await actions.compactActiveThread()

    expect(state.lastTurnUsage).toBe(usage)
    expect(state.usageRefreshKey).toBe(7)
  })
})

describe('chat-store-maintenance-actions delete actions', () => {
  beforeEach(() => {
    registryMock.getProvider.mockReset()
  })

  it('removes deleted design threads from the design registry', async () => {
    const storage = new MemoryStorage()
    saveDesignThreadRegistry(
      markDesignThread(
        '/workspace/deepseek-gui',
        'login',
        'thr_design',
        emptyDesignThreadRegistry()
      ),
      storage
    )
    vi.stubGlobal('window', { localStorage: storage })
    const { actions, provider, refreshThreads, state } = buildHarness({ activeThreadId: 'thr_design' })
    state.threads = [thread('thr_design')]
    state.watchTurnCompletion = { thr_design: true }
    state.unreadThreadIds = { thr_design: true }

    await actions.deleteThread(' thr_design ')

    expect(provider.deleteThread).toHaveBeenCalledWith('thr_design')
    expect(isDesignThreadId('thr_design', readDesignThreadRegistry(storage))).toBe(false)
    expect(state.threads).toEqual([])
    expect(state.activeThreadId).toBeNull()
    expect(refreshThreads).toHaveBeenCalledTimes(1)
  })
})

describe('chat-store-maintenance-actions design history', () => {
  beforeEach(() => {
    registryMock.getProvider.mockReset()
  })

  function rememberDesignThreads(storage: MemoryStorage): void {
    saveDesignThreadRegistry(
      markDesignThread(
        '/workspace/deepseek-gui',
        'login',
        'thr_design_new',
        markDesignThread(
          '/workspace/deepseek-gui',
          'login',
          'thr_design_old',
          emptyDesignThreadRegistry()
        )
      ),
      storage
    )
  }

  it('refuses to delete a registered running thread missing from the renderer snapshot', async () => {
    const storage = new MemoryStorage()
    rememberDesignThreads(storage)
    vi.stubGlobal('window', { localStorage: storage })
    const harness = buildHarness({ activeThreadId: null })
    harness.state.threads = []
    harness.provider.getThreadDetail.mockResolvedValue({
      thread: thread('thr_design_new'),
      blocks: [],
      threadStatus: 'running'
    })

    const result = await harness.actions.clearDesignHistory(
      '/workspace/deepseek-gui',
      'login'
    )

    expect(result).toMatchObject({
      cleared: false,
      deletedThreadIds: [],
      retainedThreadIds: ['thr_design_new', 'thr_design_old']
    })
    expect(harness.provider.deleteThread).not.toHaveBeenCalled()
    expect(harness.createDesignThread).not.toHaveBeenCalled()
  })

  it('deletes every remembered thread and creates one empty replacement', async () => {
    const storage = new MemoryStorage()
    rememberDesignThreads(storage)
    vi.stubGlobal('window', { localStorage: storage })
    const deleteDesignChatDirForDoc = vi.fn(async () => true)
    const deleteDesignChatTranscriptForThread = vi.fn(async () => true)
    const persistDesignChatMetaForDoc = vi.fn(async () => true)
    const flushDesignPersistenceQueue = vi.fn(async () => undefined)
    const harness = buildHarness({
      activeThreadId: 'thr_design_new',
      maintenanceDependencies: {
        deleteDesignChatDirForDoc,
        deleteDesignChatTranscriptForThread,
        persistDesignChatMetaForDoc,
        flushDesignPersistenceQueue
      }
    })
    harness.state.threads = [thread('thr_design_new'), thread('thr_design_old')]

    const result = await harness.actions.clearDesignHistory(
      '/workspace/deepseek-gui',
      'login'
    )

    expect(harness.provider.deleteThread.mock.calls.map(([id]) => id).sort()).toEqual([
      'thr_design_new',
      'thr_design_old'
    ])
    expect(flushDesignPersistenceQueue).toHaveBeenCalledWith('/workspace/deepseek-gui')
    expect(deleteDesignChatDirForDoc).toHaveBeenCalledWith({
      workspaceRoot: '/workspace/deepseek-gui',
      docId: 'login'
    })
    expect(deleteDesignChatTranscriptForThread).not.toHaveBeenCalled()
    expect(persistDesignChatMetaForDoc).not.toHaveBeenCalled()
    expect(harness.createDesignThread).toHaveBeenCalledWith(
      '/workspace/deepseek-gui',
      'login',
      { activate: false, suppressSettingsRedirect: true }
    )
    expect(result).toEqual({
      cleared: true,
      deletedThreadIds: ['thr_design_new', 'thr_design_old'],
      retainedThreadIds: [],
      recreatedThreadId: 'thr_design_recreated'
    })
    expect(harness.state.activeThreadId).toBeNull()
    expect(
      readDesignThreadRegistry(storage).workspaces['/workspace/deepseek-gui\u0000login']
    ).toEqual({
      activeThreadId: 'thr_design_recreated',
      threadIds: ['thr_design_recreated']
    })
  })

  it('cleans an orphan local mirror while offline when no runtime thread is registered', async () => {
    const storage = new MemoryStorage()
    vi.stubGlobal('window', { localStorage: storage })
    const deleteDesignChatDirForDoc = vi.fn(async () => true)
    const harness = buildHarness({
      activeThreadId: null,
      maintenanceDependencies: {
        deleteDesignChatDirForDoc,
        deleteDesignChatTranscriptForThread: vi.fn(async () => true),
        persistDesignChatMetaForDoc: vi.fn(async () => true),
        flushDesignPersistenceQueue: vi.fn(async () => undefined)
      }
    })
    harness.state.runtimeConnection = 'offline'

    const result = await harness.actions.clearDesignHistory(
      '/workspace/deepseek-gui',
      'login',
      { recreate: false }
    )

    expect(result).toEqual({
      cleared: true,
      deletedThreadIds: [],
      retainedThreadIds: [],
      recreatedThreadId: null
    })
    expect(deleteDesignChatDirForDoc).toHaveBeenCalledWith({
      workspaceRoot: '/workspace/deepseek-gui',
      docId: 'login'
    })
    expect(harness.provider.deleteThread).not.toHaveBeenCalled()
  })

  it('deletes a provisional thread even when its registry write was lost', async () => {
    const storage = new MemoryStorage()
    vi.stubGlobal('window', { localStorage: storage })
    const deleteDesignChatDirForDoc = vi.fn(async () => true)
    const harness = buildHarness({
      activeThreadId: 'thr_provisional',
      maintenanceDependencies: {
        deleteDesignChatDirForDoc,
        deleteDesignChatTranscriptForThread: vi.fn(async () => true),
        persistDesignChatMetaForDoc: vi.fn(async () => true),
        flushDesignPersistenceQueue: vi.fn(async () => undefined)
      }
    })

    const result = await harness.actions.clearDesignHistory(
      '/workspace/deepseek-gui',
      'new-drawing',
      { recreate: false, includeThreadIds: ['thr_provisional'] }
    )

    expect(harness.provider.deleteThread).toHaveBeenCalledWith('thr_provisional')
    expect(deleteDesignChatDirForDoc).toHaveBeenCalledWith({
      workspaceRoot: '/workspace/deepseek-gui',
      docId: 'new-drawing'
    })
    expect(result).toMatchObject({
      cleared: true,
      deletedThreadIds: ['thr_provisional'],
      retainedThreadIds: []
    })
  })

  it('keeps failed runtime threads and their mirrors while removing successful history', async () => {
    const storage = new MemoryStorage()
    rememberDesignThreads(storage)
    vi.stubGlobal('window', { localStorage: storage })
    const deleteDesignChatTranscriptForThread = vi.fn(async () => true)
    const persistDesignChatMetaForDoc = vi.fn(async () => true)
    const harness = buildHarness({
      activeThreadId: 'thr_design_new',
      maintenanceDependencies: {
        deleteDesignChatDirForDoc: vi.fn(async () => true),
        deleteDesignChatTranscriptForThread,
        persistDesignChatMetaForDoc,
        flushDesignPersistenceQueue: vi.fn(async () => undefined)
      }
    })
    harness.state.threads = [thread('thr_design_new'), thread('thr_design_old')]
    harness.provider.deleteThread.mockImplementation(async (threadId: string) => {
      if (threadId === 'thr_design_old') {
        throw new Error(JSON.stringify({ code: 'internal_error', message: 'delete failed' }))
      }
    })

    const result = await harness.actions.clearDesignHistory(
      '/workspace/deepseek-gui',
      'login'
    )

    expect(deleteDesignChatTranscriptForThread).toHaveBeenCalledTimes(1)
    expect(deleteDesignChatTranscriptForThread).toHaveBeenCalledWith({
      workspaceRoot: '/workspace/deepseek-gui',
      docId: 'login',
      threadId: 'thr_design_new'
    })
    expect(persistDesignChatMetaForDoc).toHaveBeenCalledWith(expect.objectContaining({
      workspaceRoot: '/workspace/deepseek-gui',
      docId: 'login'
    }))
    expect(harness.createDesignThread).not.toHaveBeenCalled()
    expect(result).toMatchObject({
      cleared: false,
      deletedThreadIds: ['thr_design_new'],
      retainedThreadIds: ['thr_design_old'],
      recreatedThreadId: null
    })
    expect(
      readDesignThreadRegistry(storage).workspaces['/workspace/deepseek-gui\u0000login']
    ).toEqual({
      activeThreadId: 'thr_design_old',
      threadIds: ['thr_design_old']
    })
    expect(harness.state.error).toContain('partially cleared')
  })

  it('restores the old registry as a retry journal when local directory deletion fails', async () => {
    const storage = new MemoryStorage()
    rememberDesignThreads(storage)
    vi.stubGlobal('window', { localStorage: storage })
    const harness = buildHarness({
      activeThreadId: 'thr_design_new',
      maintenanceDependencies: {
        deleteDesignChatDirForDoc: vi.fn(async () => false),
        deleteDesignChatTranscriptForThread: vi.fn(async () => true),
        persistDesignChatMetaForDoc: vi.fn(async () => true),
        flushDesignPersistenceQueue: vi.fn(async () => undefined)
      }
    })
    harness.state.threads = [thread('thr_design_new'), thread('thr_design_old')]

    const result = await harness.actions.clearDesignHistory(
      '/workspace/deepseek-gui',
      'login'
    )

    expect(result.cleared).toBe(false)
    expect(result.deletedThreadIds).toEqual(['thr_design_new', 'thr_design_old'])
    expect(result.retainedThreadIds).toEqual(['thr_design_new', 'thr_design_old'])
    expect(harness.createDesignThread).not.toHaveBeenCalled()
    expect(
      readDesignThreadRegistry(storage).workspaces['/workspace/deepseek-gui\u0000login']
    ).toEqual({
      activeThreadId: 'thr_design_new',
      threadIds: ['thr_design_new', 'thr_design_old']
    })
  })

  it('can delete drawing history without recreating a conversation', async () => {
    const storage = new MemoryStorage()
    rememberDesignThreads(storage)
    vi.stubGlobal('window', { localStorage: storage })
    const harness = buildHarness({
      activeThreadId: 'thr_design_new',
      maintenanceDependencies: {
        deleteDesignChatDirForDoc: vi.fn(async () => true),
        deleteDesignChatTranscriptForThread: vi.fn(async () => true),
        persistDesignChatMetaForDoc: vi.fn(async () => true),
        flushDesignPersistenceQueue: vi.fn(async () => undefined)
      }
    })
    harness.state.threads = [thread('thr_design_new'), thread('thr_design_old')]

    const result = await harness.actions.clearDesignHistory(
      '/workspace/deepseek-gui',
      'login',
      { recreate: false }
    )

    expect(result).toMatchObject({ cleared: true, recreatedThreadId: null })
    expect(harness.createDesignThread).not.toHaveBeenCalled()
    expect(
      readDesignThreadRegistry(storage).workspaces['/workspace/deepseek-gui\u0000login']
    ).toBeUndefined()
  })

  it('keeps the drawing usable when replacement-thread creation fails', async () => {
    const storage = new MemoryStorage()
    rememberDesignThreads(storage)
    vi.stubGlobal('window', { localStorage: storage })
    const harness = buildHarness({
      activeThreadId: 'thr_design_new',
      createDesignThreadSucceeds: false,
      maintenanceDependencies: {
        deleteDesignChatDirForDoc: vi.fn(async () => true),
        deleteDesignChatTranscriptForThread: vi.fn(async () => true),
        persistDesignChatMetaForDoc: vi.fn(async () => true),
        flushDesignPersistenceQueue: vi.fn(async () => undefined)
      }
    })
    harness.state.threads = [thread('thr_design_new'), thread('thr_design_old')]

    const result = await harness.actions.clearDesignHistory(
      '/workspace/deepseek-gui',
      'login'
    )

    expect(result).toMatchObject({
      cleared: true,
      retainedThreadIds: [],
      recreatedThreadId: null
    })
    expect(
      readDesignThreadRegistry(storage).workspaces['/workspace/deepseek-gui\u0000login']
    ).toBeUndefined()
    expect(harness.state.error).toContain('new conversation could not be created')
  })
})

