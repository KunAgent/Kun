import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { agentTextReceived, bindAgentSend } from '../../agent/agent-render-timing'
import { AgentDiagnosticsCard } from '../ade/AgentDiagnosticsCard'
import { TrajectoryView } from './TrajectoryView'
import type { TrajectoryData } from './useTrajectoryData'
import type { AgentPerformanceRun } from '../../agent/trajectory'

const request = vi.hoisted(() => vi.fn())
vi.mock('../../agent/runtime-client', () => ({ rendererRuntimeClient: { runtimeRequest: request } }))
vi.mock('../../store/chat-store', () => ({ useChatStore: { getState: () => ({
  activeThreadId: 'mixed', threads: [{ id: 'mixed', updatedAt: '2026' }, { id: 'old', harnessId: 'cursor', updatedAt: '2025' }]
}) } }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('../ade/AgentSetupHelpButton', () => ({ AgentSetupHelpButton: () => null }))
vi.mock('./TrajectoryInspector', () => ({ TrajectoryInspector: () => null }))
vi.mock('./TrajectoryTimeline', () => ({ TrajectoryTimeline: () => null }))

const run: AgentPerformanceRun = {
  turnId: 'a', harnessId: 'cursor', startedAt: null, status: 'failed', failureCode: 'startup_failed', startupMs: 0,
  firstTextMs: null, toolWaitMs: 330, totalMs: 510, session: null, recovery: 'recreationFailed', recoveryStage: 'session/new'
}
const response = { ok: true, body: JSON.stringify({ partial: false, runs: [run, { ...run, turnId: 'b', harnessId: 'other' }] }) }
let tree: ReactTestRenderer
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  request.mockReset().mockResolvedValue(response)
})
afterEach(async () => {
  await act(async () => tree?.unmount())
  vi.unstubAllGlobals()
})
async function open(scope: string) {
  const panel = tree.root.findByProps({ 'data-agent-performance': scope })
  await act(async () => { panel.props.onToggle({ currentTarget: { open: true } }) })
  return JSON.stringify(tree.toJSON())
}

it('loads only on opening the connection diagnostics, scopes by actual Agent and isolates unavailable threads', async () => {
  request.mockRejectedValueOnce(new Error('missing thread'))
  await act(async () => {
    tree = create(createElement(AgentDiagnosticsCard, {
      harnessId: 'cursor', error: '', errorDetail: '', checking: false, busy: false, onRecheck: vi.fn(),
      reportText: () => '', issue: vi.fn(), t: (key: string) => key
    }))
  })
  expect(request).not.toHaveBeenCalled()
  const html = await open('cursor')
  expect(request.mock.calls).toEqual(['mixed', 'old'].map(id => [`/v1/threads/${id}/trajectory?view=agent-performance&harnessId=cursor`, 'GET']))
  expect(html).toContain('agentCenter.performance.partial')
  expect(html).toContain('agentCenter.performance.unknown')
  expect(html).toContain('0 ms')
  expect(html).toContain('330 ms')
  expect(html).toContain('startup_failed')
  expect(html).toContain('agentCenter.performance.recreationFailed')
  expect(tree.root.findAllByProps({ 'data-performance-agent': 'other' })).toHaveLength(0)
})

it('joins local samples to matching turns and shows pool evidence and per-metric ranks', async () => {
  const now = vi.spyOn(performance, 'now').mockReturnValue(143)
  bindAgentSend('local', 'a', 20)
  agentTextReceived('local', 'a')
  now.mockRestore()
  request.mockResolvedValueOnce({ ok: true, body: JSON.stringify({ partial: false,
    runs: [{ ...run, poolState: 'reused', acquireMs: 4, prompt: 'SECRET' }, { ...run, turnId: 'later' }] }) })
  const data = { records: [], loading: false, error: null } as unknown as TrajectoryData
  await act(async () => { tree = create(createElement(TrajectoryView, { threadId: 'local', data })) })
  const html = await open('thread')
  expect(html).toContain('agentCenter.performance.reused')
  expect(html).toContain('123 ms')
  expect(html).not.toContain('SECRET')
  const received = tree.root.findByType('tbody').findAllByType('tr').find(row => row.findByType('th').children.join('').endsWith('.receive'))
  expect(received?.findAllByType('td').map(td => td.children.join(''))).toEqual(['1', '123', '123'])
})

it('exposes per-Agent diagnostics even when the trajectory has no request records', async () => {
  const data = { records: [], loading: false, error: null } as unknown as TrajectoryData
  await act(async () => { tree = create(createElement(TrajectoryView, { threadId: 'mixed', data })) })
  await open('thread')
  expect(request).toHaveBeenCalledWith('/v1/threads/mixed/trajectory?view=agent-performance', 'GET')
  for (const id of ['cursor', 'other']) expect(tree.root.findByProps({ 'data-performance-agent': id })).toBeDefined()
  await act(async () => { tree.update(createElement(TrajectoryView, { threadId: 'empty', data })) })
  expect(tree.root.findAllByProps({ 'data-performance-agent': 'cursor' })).toHaveLength(0)
  request.mockResolvedValueOnce({ ok: true, body: JSON.stringify({ partial: false, runs: [] }) })
  expect(await open('thread')).toContain('agentCenter.performance.empty')
  request.mockResolvedValueOnce({ ok: true, body: '{"schemaVersion":2}' })
  expect(await open('thread')).toContain('agentCenter.performance.unavailable')
})
