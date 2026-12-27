import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { composerDraftFor, forgetThreadComposerDraft, threadHasComposerDraft } from '../store/composer-drafts'
import { AgentHistoryDialog } from './AgentHistoryDialog'
import { resumeCommand } from './resume-command'

const mock = vi.hoisted(() => ({
  request: vi.fn(), refresh: vi.fn(), createThread: vi.fn(), open: vi.fn(), copy: vi.fn(), close: vi.fn(), created: vi.fn(),
  t: (key: string) => key, active: 'old', root: '/work'
}))
vi.mock('react-dom', () => ({ createPortal: (children: unknown) => children }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: mock.t }) }))
vi.mock('./history-reference-api', () => ({ historyRequest: mock.request }))
vi.mock('../components/terminal/terminal-open', () => ({ openTerminal: mock.open }))
vi.mock('../store/chat-store', () => ({ useChatStore: { getState: () => ({
  threads: [], refreshThreads: mock.refresh, workspaceRoot: mock.root, activeThreadId: mock.active, createThread: mock.createThread,
  composerHarnessId: 'kun', composerAgentId: 'writer', composerCredentialMode: 'provider',
  composerModel: 'local', composerProviderId: 'my-provider'
}) } }))

const sessionId = '01234567-1234-4abc-9abc-123456789abc'
let renderer: ReactTestRenderer
const row = { harnessId: 'pi', title: 'Earlier work', sessionId: 'session-1', workspace: '/work' }
const button = (label: string) => renderer.root.findAllByType('button').find(node => node.children.includes(label))
async function pick(value: string) {
  await act(async () => { renderer.root.findByType('select').props.onChange({ target: { value } }) })
}
async function click(label: string) { await act(async () => { button(label)!.props.onClick() }) }

beforeEach(async () => {
  vi.resetAllMocks()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('document', { body: {} })
  vi.stubGlobal('navigator', { clipboard: { writeText: mock.copy.mockResolvedValue(undefined) } })
  mock.active = 'old'; mock.root = '/work'
  mock.createThread.mockImplementation(async options => {
    expect(options.activationGuard()).toBe(true)
    mock.active = 'new'
    return 'new'
  })
  await act(async () => {
    renderer = create(createElement(AgentHistoryDialog, { workspace: '/work', threadId: 'old', onClose: mock.close, onCreated: mock.created }), {
      createNodeMock: () => ({ open: false, showModal() { this.open = true }, close() { this.open = false } })
    })
  })
})
afterEach(async () => {
  await act(async () => { renderer.unmount() })
  forgetThreadComposerDraft('new')
  vi.unstubAllGlobals()
})

it('does not scan on open, ignores a late response and only prefills the completed native session', async () => {
  expect(mock.request).not.toHaveBeenCalled()
  let finish!: (result: unknown) => void
  mock.request.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  await pick('pi')
  expect(mock.request).toHaveBeenCalledWith('/v1/agent-history/discover', { source: 'pi', workspace: '/work' }, expect.anything())
  const signal = mock.request.mock.calls[0][2]
  mock.request.mockResolvedValueOnce({ ...row, sessionId: '/Users/Test/Pi sessions/one.jsonl' })
  await pick('current')
  expect(signal.aborted).toBe(true)
  await act(async () => finish({ sessions: [row] }))
  expect(mock.open).not.toHaveBeenCalled()
  await click('agentHistoryCopy')
  expect(mock.copy).toHaveBeenCalledWith('pi --session "/Users/Test/Pi sessions/one.jsonl"')
  await click('agentHistoryTerminal')
  expect(mock.open).toHaveBeenCalledWith({ prefill: 'pi --session "/Users/Test/Pi sessions/one.jsonl"', cwd: '/work', title: 'pi' })
  expect(mock.close).toHaveBeenCalledOnce()
  expect(mock.createThread).not.toHaveBeenCalled()
})

it.each(['agentHistoryDraft', 'agentHistoryHandoff'])('quotes portable text in a separate unsent draft (%s)', async action => {
  mock.request.mockResolvedValueOnce({ sessions: [{ ...row, excerpt: 'hello\r\nnext\u2028line', canResume: false }] })
  await pick('pi')
  expect(button('agentHistoryTerminal')).toBeUndefined()
  await click(action)
  const options = mock.createThread.mock.calls[0][0]
  expect(options).toMatchObject({ forceNew: true, workspaceRoot: '/work' })
  if (action === 'agentHistoryDraft') {
    expect(options).toMatchObject({ harnessId: 'pi', credentialMode: 'native-login' })
    expect(options).not.toHaveProperty('model')
    expect(options).not.toHaveProperty('agentId')
  } else {
    expect(options).toMatchObject({ harnessId: 'kun', model: 'local', providerId: 'my-provider', agentId: 'writer' })
  }
  expect(composerDraftFor('thread:new').getState().text).toBe('agentHistoryContext\n> hello\n> next\n> line\n\n')
  expect(mock.request).toHaveBeenCalledOnce()
  expect(mock.created).toHaveBeenCalledWith('new')
})

it('binds with the opaque list key, leaves the prompt blank and prevents New from recycling it', async () => {
  mock.request.mockResolvedValueOnce({ sessions: [{ ...row, harnessId: 'cursor-cli', key: 'selection' }] }).mockResolvedValueOnce({ ok: true })
  await pick('acp')
  await click('agentHistoryNative')
  expect(mock.request).toHaveBeenLastCalledWith('/v1/agent-history/continue', { threadId: 'new', key: 'selection' })
  expect(composerDraftFor('thread:new').getState().text).toBe('')
  expect(threadHasComposerDraft('new')).toBe(true)
  expect(mock.created).toHaveBeenCalledWith('new')
})

it('does not bind or navigate when the user changed workspace during creation', async () => {
  mock.request.mockResolvedValueOnce({ sessions: [{ ...row, key: 'selection' }] })
  mock.createThread.mockImplementationOnce(async options => {
    mock.root = '/other'
    expect(options.activationGuard()).toBe(false)
    return 'new'
  })
  await pick('acp'); await click('agentHistoryNative')
  expect(mock.request).toHaveBeenCalledOnce()
  expect(mock.created).not.toHaveBeenCalled()
  expect(threadHasComposerDraft('new')).toBe(false)
})

const fork = { ...row, harnessId: 'codex', sessionId, forkOnly: true, revision: 'opaque' }

it.each(['codex', 'claude-code'])('rechecks %s before copying or prefilling a fork, never submits shell input', async harnessId => {
  mock.request.mockResolvedValue({ ...fork, harnessId })
  await pick('current')
  expect(button('agentHistoryTerminal')).toBeUndefined()
  const prefill = harnessId === 'codex' ? `codex fork ${sessionId}` : `claude --resume ${sessionId} --fork-session`
  await click('agentHistoryCopy')
  expect(mock.copy).toHaveBeenCalledWith(prefill)
  await click('agentHistoryFork')
  expect(mock.request).toHaveBeenCalledTimes(3)
  expect(mock.request).toHaveBeenLastCalledWith('/v1/agent-history/terminal', { threadId: 'old', workspace: '/work' }, expect.anything())
  expect(mock.open).toHaveBeenCalledWith({ prefill, cwd: '/work', title: harnessId })
  expect(mock.close).toHaveBeenCalledOnce()
})

it.each(['agentHistoryCopy', 'agentHistoryFork'])('revokes %s on a stale binding or profile', async action => {
  mock.request.mockResolvedValueOnce(fork).mockResolvedValueOnce({ ...fork, revision: 'changed' })
  await pick('current'); await click(action)
  expect(mock.open).not.toHaveBeenCalled()
  expect(mock.copy).not.toHaveBeenCalled()
  expect(button('agentHistoryCopy')).toBeUndefined()
  expect(JSON.stringify(renderer.toJSON())).toContain('agentHistoryChanged')
})

it.each(['codex', 'claude-code'])('opens only the isolated %s branch returned for the opaque selection', async harnessId => {
  mock.request.mockResolvedValueOnce({ sessions: [{ ...row, harnessId, sessionId, nativeKey: 'opaque', canResume: false }] })
    .mockResolvedValueOnce({ threadId: 'new' })
  await pick(harnessId)
  expect(mock.request).toHaveBeenCalledWith('/v1/agent-history/discover', { source: harnessId, workspace: '/work' }, expect.anything())
  expect(button('agentHistoryFork')).toBeUndefined()
  await click('agentHistoryBranch')
  expect(mock.request).toHaveBeenLastCalledWith('/v1/agent-history/continue', { nativeKey: 'opaque', workspace: '/work' })
  expect(mock.refresh).toHaveBeenCalledOnce()
  expect(mock.created).toHaveBeenCalledWith('new')
  expect(mock.createThread).not.toHaveBeenCalled()
  expect(threadHasComposerDraft('new')).toBe(false)
})

it('refuses unverified bindings and remote clients without falling back to an in-place command', async () => {
  mock.request.mockResolvedValueOnce({ ...fork, forkOnly: false })
  await pick('current')
  expect(button('agentHistoryCopy')).toBeUndefined()
  expect(button('agentHistoryTerminal')).toBeUndefined()
  vi.stubGlobal('window', { kunGui: { isRemoteWeb: true } })
  await pick('codex'); await pick('current')
  expect(mock.request).toHaveBeenCalledOnce()
  expect(button('agentHistoryFork')).toBeUndefined()
})

it('permits only expected CLI forms; never trust a path from a transcript or a command inside an ID', () => {
  for (const id of ['--flag', 'a;b', 'a\nrun', 'a\r', '`run`', ' a', '$(run)', 'a && b', 'a'.repeat(193)]) {
    expect(resumeCommand('codex', id)).toBeNull()
  }
  for (const id of ['/a/../b.jsonl', '/a/$(echo).jsonl', '/foo/".jsonl', '//host/dir/a.jsonl']) {
    expect(resumeCommand('pi', id, false, true)).toBeNull()
  }
  expect(resumeCommand('pi', '/a/b.jsonl')).toBeNull()
  expect(resumeCommand('pi', 'C:\\用户\\Pi Sessions\\abc.jsonl', false, true)).toBe('pi --session "C:\\用户\\Pi Sessions\\abc.jsonl"')
  expect(resumeCommand('missing', 'id')).toBeNull()
  expect(resumeCommand('copilot', 'id-1')).toBe('copilot --resume=id-1')
  for (const provider of ['codex', 'claude-code']) {
    expect(resumeCommand(provider, sessionId)).toBeNull()
    for (const id of ['id-1', '--last', `${sessionId}\n`, `${sessionId};command`]) expect(resumeCommand(provider, id, true)).toBeNull()
  }
  expect(resumeCommand('opencode', 'id-1', true)).toBe('opencode --session id-1 --fork')
  expect(resumeCommand('cursor-cli', 'id-1', true)).toBeNull()
})
