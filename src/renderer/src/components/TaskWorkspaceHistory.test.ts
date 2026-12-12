import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TaskWorkspaceRecord, TaskWorkspaceReclaimPreview } from '@shared/task-workspace'
import { TaskWorkspaceHistory } from './TaskWorkspaceHistory'
import { TaskWorkspaceRetention } from './TaskWorkspaceRetention'
import { useReviewStore } from '../store/review-store'
import '../i18n'

const provider = vi.hoisted(() => ({
  listTaskWorkspaces: vi.fn(), previewTaskWorkspaceReclaim: vi.fn(), reclaimTaskWorkspace: vi.fn(), keepTaskWorkspace: vi.fn()
}))
vi.mock('../agent/registry', () => ({ getProvider: () => provider }))

const record = (workspaceId: string, sourceRoot = '/repo'): TaskWorkspaceRecord => ({
  workspaceId, ownerThreadId: 'owner', isolation: 'worktree', sourceRoot, path: `/tasks/${workspaceId}`,
  state: 'captured', changedFiles: [], createdAt: '2026-01-01', updatedAt: '2026-01-01'
})
const preview = (workspaceId: string, classification: TaskWorkspaceReclaimPreview['classification'], version = 'v1') => ({
  preview: { workspaceId, classification, version, reason: 'runtime verdict' }
})
let renderer: ReactTestRenderer

afterEach(() => {
  act(() => renderer?.unmount())
  vi.resetAllMocks()
  useReviewStore.setState({ lifecycleRecords: {} })
})

describe('project task worktree history', () => {
  it('selects only safe project worktrees and skips a stale selection without skipping later items', async () => {
    provider.listTaskWorkspaces.mockResolvedValue({ records: [record('changed'), record('safe'), record('busy'), record('other', '/other')] })
    provider.previewTaskWorkspaceReclaim.mockResolvedValueOnce(preview('changed', 'safe'))
      .mockResolvedValueOnce(preview('safe', 'safe'))
      .mockResolvedValueOnce(preview('busy', 'in-use'))
      .mockResolvedValueOnce(preview('changed', 'safe', 'v2'))
      .mockResolvedValueOnce(preview('safe', 'safe'))
    provider.reclaimTaskWorkspace.mockResolvedValue({ record: { ...record('safe'), state: 'removed' } })
    const onReclaimed = vi.fn()
    await act(async () => { renderer = create(createElement(TaskWorkspaceHistory, { projectPath: '/repo', onReclaimed })) })
    const inputs = renderer.root.findAllByType('input')
    expect(inputs.map((input) => input.props.disabled)).toEqual([false, false, true])
    act(() => {
      inputs[0].props.onChange({ target: { checked: true } })
      inputs[1].props.onChange({ target: { checked: true } })
    })
    const button = renderer.root.findAllByType('button').find((node) => node.children.join('').includes('Reclaim selected'))!
    await act(async () => button.props.onClick())
    expect(provider.reclaimTaskWorkspace.mock.calls).toEqual([['safe', 'v1']])
    expect(onReclaimed).toHaveBeenCalledTimes(1)
    expect(renderer.root.findAllByType('input').every((input) => input.props.disabled)).toBe(true)
  })

  it('lists historical records without requesting previews or exposing mutations in read-only mode', async () => {
    provider.listTaskWorkspaces.mockResolvedValue({ records: [record('live'), { ...record('archived'), state: 'removed' }] })
    await act(async () => { renderer = create(createElement(TaskWorkspaceHistory, { projectPath: '/repo', readOnly: true })) })
    expect(renderer.root.findAllByType('input')).toHaveLength(0)
    expect(renderer.root.findAllByType('button').map((button) => button.children.join(''))).toEqual(['Check again'])
    expect(renderer.root.findByProps({ 'data-task-worktree-reclamation': 'reclaimed' })).toBeDefined()
    expect(provider.previewTaskWorkspaceReclaim).not.toHaveBeenCalled()
    expect(provider.reclaimTaskWorkspace).not.toHaveBeenCalled()
    expect(provider.keepTaskWorkspace).not.toHaveBeenCalled()
  })

  it('unpins by workspace ID and does not offer retention actions for removed directories', async () => {
    const pinned = { ...record('kept'), reclamation: { status: 'kept', pinned: true } as const }
    const removed = { ...pinned, state: 'removed' } as const
    provider.keepTaskWorkspace.mockResolvedValue({ record: removed })
    await act(async () => { renderer = create(createElement(TaskWorkspaceRetention, { record: pinned, onViewHistory: vi.fn() })) })
    const cancel = renderer.root.findAllByType('button').find((node) => node.children.join('').includes('Cancel retention'))!
    await act(async () => cancel.props.onClick())
    expect(provider.keepTaskWorkspace).toHaveBeenCalledWith('kept', false)
    expect(renderer.root.findAllByType('button').map((node) => node.children.join(''))).toEqual(['View worktree history'])
  })
})
