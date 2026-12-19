// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { TaskWorkspaceRecord } from '@shared/task-workspace'
import i18n from '../../i18n'
import { useReviewStore } from '../../store/review-store'
import { ParallelResults } from './ParallelResults'
import { MGR, teamOverview } from './worker-test-fixtures'

const provider = vi.hoisted(() => ({ listTaskWorkspaces: vi.fn(), getTaskWorkspaceDiff: vi.fn(),
  getTaskWorkspaceIntegratePreview: vi.fn(), integrateTaskWorkspace: vi.fn() }))
vi.mock('../../agent/registry', () => ({ getProvider: () => provider }))
vi.mock('../review/ReviewPanel', () => ({
  ReviewPanel: ({ workspace }: { workspace: TaskWorkspaceRecord }) => createElement('div', { 'data-review': workspace.workspaceId })
}))

let root: Root, host: HTMLDivElement
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  await i18n.changeLanguage('en')
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  vi.resetAllMocks()
  useReviewStore.setState({ lifecycleRecords: {}, workspaces: {} })
  const overview = teamOverview()
  overview.team.workers[0].taskWorkspaceId = 'chosen'
  overview.dispatches[0].state = 'completed'
  overview.dispatches[0].capture = undefined
  provider.listTaskWorkspaces.mockResolvedValue({ records: [{ ownerThreadId: MGR, workspaceId: 'chosen',
    unitId: 'wrk_1', isolation: 'worktree', state: 'captured', path: '/chosen' }] })
  provider.getTaskWorkspaceDiff.mockResolvedValue({ files: [] })
  await act(async () => root.render(createElement(ParallelResults, { overview, failed: false, reload: async () => {} })))
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals() })

async function click(selector: string): Promise<void> {
  await act(async () => { document.querySelector<HTMLButtonElement>(selector)!.click() })
}

it('loads on demand, keeps missing stats unknown and passes only the selected checkout to Review', async () => {
  expect(provider.listTaskWorkspaces).not.toHaveBeenCalled()
  await click('[data-parallel-results]')
  expect(provider.listTaskWorkspaces).toHaveBeenCalledWith({ ownerThreadId: MGR })
  expect(document.querySelector('article')?.textContent).toContain('Unknown files')
  expect(provider.getTaskWorkspaceDiff).not.toHaveBeenCalled()
  await click('[data-parallel-dispatch] button')
  expect(provider.getTaskWorkspaceDiff).toHaveBeenCalledWith('chosen')
  expect(document.querySelector('[data-review]')?.getAttribute('data-review')).toBe('chosen')
  expect(provider.integrateTaskWorkspace).not.toHaveBeenCalled()
})

it('refuses to open Review when the selected checkout disappears during validation', async () => {
  await click('[data-parallel-results]')
  provider.listTaskWorkspaces.mockResolvedValue({ records: [] })
  await click('[data-parallel-dispatch] button')
  expect(document.querySelector('[role="alert"]')).not.toBeNull()
  expect(document.querySelector('[data-review]')).toBeNull()
  expect(provider.integrateTaskWorkspace).not.toHaveBeenCalled()
})
