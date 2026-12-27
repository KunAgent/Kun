import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { CoreMemoryRecordJson } from '../../agent/kun-contract'
import type { HistoryPreview, HistorySession } from '../../history-reference/history-reference-api'
import { useCodexReferenceState } from '../../history-reference/codex-reference-state'
import { MemoryHubPanel } from './MemoryHubPanel'
import { previewHits, searchHubSources, snapshotHits } from './hub-sources'
import { scopeId } from './hub-model'
import en from '../../locales/en/settings/memory-hub.json'
import zh from '../../locales/zh/settings/memory-hub.json'

const mocks = vi.hoisted(() => ({ listMemories: vi.fn(), searchThreadContent: vi.fn(), historyRequest: vi.fn() }))
vi.mock('../../agent/registry', () => ({ getProvider: () => mocks }))
vi.mock('../../history-reference/history-reference-api', () => ({ historyRequest: mocks.historyRequest }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
const stamp = '2026-12-01T01:00:00.000Z'
const record: CoreMemoryRecordJson = { id: 'id', scope: 'user', revision: 3, content: 'local note', createdAt: stamp, updatedAt: stamp }
const project: CoreMemoryRecordJson = { ...record, content: 'work note', id: 'work', scope: 'workspace', workspace: '/A' }
const session: HistorySession = { sessionId: 's', workspace: '/A', archived: false, title: 'Sample', updatedAt: stamp, path: '/private/sample' }
const preview = { session, cutoffs: [{ turnId: 'a', workspace: '/A' }, { turnId: 'b', workspace: '/B' }], page: {
  status: 'available', turns: ['a', 'b'].map(id => ({ id, createdAt: stamp, status: 'completed', items: [
    { kind: 'user_message', role: 'user', text: 'sample ' + id, id: 'user' },
    { kind: 'tool_result', role: 'tool', text: 'sample tool', id: 'tool' },
    { kind: 'assistant_reasoning', role: 'assistant', text: 'sample thought', id: 'other' }
  ] })) } } as unknown as HistoryPreview
const update = vi.fn(), save = vi.fn(), openThread = vi.fn()
let panel: ReactTestRenderer | undefined
const button = (key: string) => panel!.root.findAllByType('button').find(b => b.children.includes(key))!
async function render() {
  await act(async () => {
    panel = create(createElement(MemoryHubPanel, { t: key => key, enabled: true, workspace: '/A', records: [record, project],
      viewRecord: vi.fn(), refresh: vi.fn(), openImport: vi.fn(), confirm: vi.fn(), create: vi.fn(), update, openThread }))
  })
}
beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('window', { kunGui: { exportMemoryMarkdown: save }, addEventListener: vi.fn(), removeEventListener: vi.fn() })
  useCodexReferenceState.setState({ enabled: true, revision: 1 })
})
afterEach(() => {
  act(() => panel?.unmount()); panel = undefined
  useCodexReferenceState.setState({ enabled: null, revision: 0 })
  vi.unstubAllGlobals()
})

it('does not read on mount; scope switches reset selection, follow-up opens only the exact original conversation', async () => {
  await render()
  expect(Object.keys(en).sort()).toEqual(Object.keys(zh).sort())
  expect(panel!.root.findAllByProps({ 'aria-pressed': false })).toHaveLength(6)
  expect(JSON.stringify(panel!.toJSON())).not.toContain('work note')
  update.mockResolvedValue(true)
  await act(async () => button('hubMark').props.onClick())
  expect(update).toHaveBeenCalledWith('id', { tags: ['follow-up'], expectedRevision: 3 })
  act(() => panel!.root.findByType('select').props.onChange({ target: { value: scopeId({ scope: 'workspace', path: '/A' }) } }))
  act(() => button('hub_followUp').props.onClick())
  expect(mocks.searchThreadContent).not.toHaveBeenCalled()
  mocks.searchThreadContent.mockResolvedValue(['/A', '/a'].map(workspace => ({ kind: 'goal', workspace, title: 'Work', threadId: workspace, snippet: 'ship', updatedAt: stamp })))
  await act(async () => button('hubReadTasks').props.onClick())
  expect(mocks.searchThreadContent).toHaveBeenCalledWith('', expect.objectContaining({ workspace: '/A', followUp: true }))
  expect(panel!.root.findAllByType('article')).toHaveLength(1)
  openThread.mockResolvedValue(undefined)
  await act(async () => button('hubOpenThread').props.onClick())
  expect(openThread).toHaveBeenCalledExactlyOnceWith('/A')
  expect(mocks.historyRequest).not.toHaveBeenCalled()
})

it('rechecks current revisions before invoking the file picker; a stale selection cannot export', async () => {
  await render()
  act(() => button('hub_vault').props.onClick())
  act(() => panel!.root.findByProps({ type: 'checkbox' }).props.onChange({ target: { checked: true } }))
  mocks.listMemories.mockResolvedValueOnce([{ ...record, revision: 4 }]).mockResolvedValueOnce([project, record])
  await act(async () => button('hubSaveVault').props.onClick())
  expect(save).not.toHaveBeenCalled()
  save.mockResolvedValue({ ok: true })
  await act(async () => button('hubSaveVault').props.onClick())
  expect(save).toHaveBeenCalledOnce()
  expect(save.mock.calls[0][0].markdown).not.toContain('work note')
})

it('limits provider hits to completed user and answer items bound to the matching preview, workspace and session', () => {
  const hits = previewHits('codex', session, preview, '/A', 'sample')
  expect(hits).toMatchObject([{ text: 'sample a', locator: 's / a / user' }])
  expect(JSON.stringify(hits)).not.toContain(session.path)
  expect(previewHits('codex', { ...session, sessionId: 'other' }, preview, '/A', 'sample')).toEqual([])
  expect(previewHits('codex', session, preview, '/a', 'sample')).toEqual([])
})

it('discards in-flight results on permission changes and never starts a disabled provider', async () => {
  mocks.historyRequest.mockResolvedValueOnce({ sessions: [session] }).mockImplementationOnce(async () => {
    useCodexReferenceState.setState({ enabled: false, revision: 2 })
    return preview
  })
  const run = () => searchHubSources(['codex'], '/A', 'sample', new AbortController().signal)
  await expect(run()).resolves.toEqual({ items: [], incomplete: ['codex'] })
  await expect(run()).resolves.toEqual({ items: [], incomplete: ['codex'] })
  expect(mocks.historyRequest).toHaveBeenCalledTimes(2)
})

it('allows bounded local message exports, not role-tagged system or tool logs', () => {
  const raw = [{ sender: 'Lin', source: 'Gmail', text: 'first' }, { sender: 'Lin', role: 'tool', text: 'other' },
    { role: 'system', text: 'Lin' }, { kind: 'tool_call', text: 'Lin' }].map(v => JSON.stringify(v)).join('\n')
  expect(snapshotHits(raw, 'inbox.jsonl', 'lin')).toMatchObject([{ title: 'Lin', source: 'Gmail', text: 'first' }])
  expect(() => snapshotHits('x'.repeat(2_000_001), 'a.md', 'x')).toThrow()
  expect(() => snapshotHits('x', 'a.exe', 'x')).toThrow()
})
