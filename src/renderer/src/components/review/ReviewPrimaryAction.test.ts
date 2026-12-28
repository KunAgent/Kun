import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '../../i18n'
import type {
  TaskWorkspaceIntegratePreview,
  TaskWorkspaceRecord
} from '@shared/task-workspace'

const provider = {
  getTaskWorkspaceIntegratePreview: vi.fn(),
  integrateTaskWorkspace: vi.fn(),
  previewTaskWorkspaceDiscard: vi.fn(),
  discardTaskWorkspace: vi.fn(),
  cleanupTaskWorkspace: vi.fn()
}

vi.mock('../../agent/registry', () => ({
  getProvider: () => provider
}))

vi.mock('react-dom', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-dom')>()),
  createPortal: (child: unknown) => child
}))

const mounted: ReactTestRenderer[] = []
afterEach(() => {
  act(() => { for (const renderer of mounted.splice(0)) renderer.unmount() })
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

import { reviewPrimaryMode, ReviewPrimaryAction } from './ReviewPrimaryAction'
import { publishTaskWorkspaceRecord, useReviewStore } from '../../store/review-store'
import { createKunTaskWorkspaceClient } from '../../agent/kun-task-workspace-client'
import { rendererRuntimeClient } from '../../agent/runtime-client'

function binding(state: TaskWorkspaceRecord['state'] = 'captured'): TaskWorkspaceRecord {
  return {
    workspaceId: 'tws_1',
    ownerThreadId: 'thr_mgr',
    unitId: 'wrk_1',
    isolation: 'worktree',
    sourceRoot: '/repo',
    repositoryRoot: '/repo',
    path: '/repo/.worktrees/fix',
    branch: 'kun/fix-tws_1',
    targetBranch: 'main',
    state,
    changedFiles: ['a.ts'],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z'
  }
}

function preview(overrides: Partial<TaskWorkspaceIntegratePreview> = {}): TaskWorkspaceIntegratePreview {
  return {
    canApplyPatch: true,
    canMergeBranch: true,
    hasUncommitted: false,
    hasRemote: true,
    ...overrides
  }
}

function seed(pv: TaskWorkspaceIntegratePreview): void {
  useReviewStore.setState({
    bindings: { thr_mgr: binding() },
    workspaces: {
      tws_1: {
        files: [],
        loading: false,
        expandedPaths: {},
        viewMode: 'unified',
        details: {},
        comments: [],
        requests: [],
        commentsLoaded: false,
        dirtyComments: {},
        sending: false,
        integratePreview: pv,
        integratePreviewLoaded: true
      }
    }
  })
}

async function renderAction(record: TaskWorkspaceRecord | TaskWorkspaceRecord['state'] = 'captured', discardOnly = false) {
  let renderer!: ReactTestRenderer
  await act(async () => {
    renderer = create(createElement('div', null, createElement(ReviewPrimaryAction, {
      binding: typeof record === 'string' ? binding(record) : record, discardOnly
    })))
  })
  mounted.push(renderer)
  return renderer
}

beforeEach(() => {
  vi.clearAllMocks()
  provider.getTaskWorkspaceIntegratePreview.mockResolvedValue({ preview: preview() })
  provider.integrateTaskWorkspace.mockResolvedValue({
    record: { ...binding(), state: 'integrated' },
    outcome: 'applied'
  })
  provider.discardTaskWorkspace.mockResolvedValue({
    record: { ...binding(), state: 'removed' }
  })
  provider.previewTaskWorkspaceDiscard.mockResolvedValue({
    version: 'v1',
    uncommittedFiles: 2,
    unpushedCommits: 1
  })
  useReviewStore.setState({ bindings: {}, workspaces: {}, lifecycleRecords: {} })
})

describe('reviewPrimaryMode', () => {
  it('picks merge-branch when both modes are available', () => {
    expect(reviewPrimaryMode(preview())).toBe('merge-branch')
  })
  it('falls back to apply-patch when merge is blocked', () => {
    expect(reviewPrimaryMode(preview({ canMergeBranch: false }))).toBe('apply-patch')
  })
  it('is null when neither mode is available', () => {
    expect(reviewPrimaryMode(preview({ canApplyPatch: false, canMergeBranch: false }))).toBeNull()
    expect(reviewPrimaryMode(undefined)).toBeNull()
  })
})

describe('ReviewPrimaryAction', () => {
  it('highlights exactly one primary action and keeps discard outlined', async () => {
    seed(preview())
    const renderer = await renderAction()
    const buttons = renderer.root.findAllByType('button' as never)
    const primary = buttons.filter((b) => b.props['data-primary'])
    expect(primary).toHaveLength(1)
    expect(primary[0]!.children.join('')).toContain('Merge branch')
    const discard = buttons.find((b) => b.children.join('').includes('Discard'))
    expect(discard).toBeTruthy()
    expect(discard!.props['data-primary']).toBeUndefined()
    expect(discard!.props.className).toContain('border')
  })

  it('disables a blocked mode and keeps the reason as the tooltip', async () => {
    seed(preview({
      canApplyPatch: false,
      applyBlockReason: 'repository HEAD changed since worktree allocation'
    }))
    const renderer = await renderAction()
    const apply = renderer.root.findAllByType('button' as never)
      .find((b) => b.children.join('').includes('Apply to current branch'))
    expect(apply!.props.disabled).toBe(true)
    expect(apply!.props.title).toMatch(/HEAD changed/)
    const merge = renderer.root.findAllByType('button' as never)
      .find((b) => b.children.join('').includes('Merge branch'))
    expect(merge!.props.disabled).toBe(false)
    expect(merge!.props['data-primary']).toBe(true)
  })

  it('hides the row for terminal workspace states', async () => {
    seed(preview())
    const renderer = await renderAction('integrated')
    expect(renderer.root.findAllByType('button' as never)).toHaveLength(0)
  })

  it.each(['reclaiming', 'reclaimed'] as const)('exposes no actions or previews while %s, even for captured records', async (status) => {
    for (const discardOnly of [false, true]) {
      const renderer = await renderAction({ ...binding(), reclamation: { status } }, discardOnly)
      expect(renderer.root.findAllByType('button')).toHaveLength(0)
      act(() => renderer.unmount())
    }
    expect(provider.getTaskWorkspaceIntegratePreview).not.toHaveBeenCalled()
    expect(provider.previewTaskWorkspaceDiscard).not.toHaveBeenCalled()
  })

  it.each([false, true])('rejects an old discard button after reclamation (discardOnly=%s)', async (discardOnly) => {
    const record = binding()
    seed(preview())
    const renderer = await renderAction(record, discardOnly)
    const oldClick = renderer.root.findByProps({ 'data-testid': 'review-discard-open' }).props.onClick
    await act(async () => {
      publishTaskWorkspaceRecord({ ...record, reclamation: { status: 'reclaimed' } })
      publishTaskWorkspaceRecord(record)
      oldClick()
    })
    await act(async () => { useReviewStore.setState({ workspaces: {} }) })
    expect(renderer.root.findAllByType('button')).toHaveLength(0)
    expect(provider.getTaskWorkspaceIntegratePreview).not.toHaveBeenCalled()
    expect(provider.previewTaskWorkspaceDiscard).not.toHaveBeenCalled()
    expect(provider.discardTaskWorkspace).not.toHaveBeenCalled()
    act(() => renderer.unmount())
  })

  it('ignores an integration preview that arrives after reclamation', async () => {
    let finish!: (response: { preview: TaskWorkspaceIntegratePreview }) => void
    provider.getTaskWorkspaceIntegratePreview.mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
    const record = binding()
    const renderer = await renderAction(record)
    expect(provider.getTaskWorkspaceIntegratePreview).toHaveBeenCalledTimes(1)
    await act(async () => {
      publishTaskWorkspaceRecord({ ...record, reclamation: { status: 'reclaimed' } })
      finish({ preview: preview() })
    })
    expect(renderer.root.findAllByType('button')).toHaveLength(0)
    expect(useReviewStore.getState().workspaces[record.workspaceId]?.integratePreview).toBeUndefined()
    expect(provider.getTaskWorkspaceIntegratePreview).toHaveBeenCalledTimes(1)
    act(() => renderer.unmount())
  })

  it('does not discard when a confirmation recheck arrives after reclamation', async () => {
    vi.stubGlobal('document', { body: {} })
    seed(preview())
    const record = binding()
    const renderer = await renderAction(record, true)
    expect(renderer.root.findAllByType('button')).toHaveLength(1)
    await act(async () => renderer.root.findByProps({ 'data-testid': 'review-discard-open' }).props.onClick())
    let finish!: (preview: { version: string; uncommittedFiles: number; unpushedCommits: number }) => void
    provider.previewTaskWorkspaceDiscard.mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
    await act(async () => renderer.root.findByProps({ 'data-testid': 'review-discard-confirm' }).props.onClick())
    await act(async () => {
      publishTaskWorkspaceRecord({ ...record, reclamation: { status: 'reclaimed' } })
      finish({ version: 'v1', uncommittedFiles: 2, unpushedCommits: 1 })
    })
    expect(renderer.root.findAllByType('button')).toHaveLength(0)
    expect(provider.discardTaskWorkspace).not.toHaveBeenCalled()
    act(() => renderer.unmount())
  })

  it('does not restore destructive actions for an integrated race contender', async () => {
    const renderer = await renderAction('integrated', true)
    expect(renderer.root.findAllByType('button')).toHaveLength(0)
    expect(provider.previewTaskWorkspaceDiscard).not.toHaveBeenCalled()
    act(() => renderer.unmount())
  })

  it('integrates through the provider and updates the bound record', async () => {
    seed(preview())
    const renderer = await renderAction()
    const merge = renderer.root.findAllByType('button' as never)
      .find((b) => b.props['data-primary'])
    await act(async () => merge!.props.onClick())
    expect(provider.integrateTaskWorkspace).not.toHaveBeenCalled()
    await act(async () => renderer.root.findByProps({ 'data-testid': 'review-confirm' }).props.onClick())
    expect(provider.integrateTaskWorkspace).toHaveBeenCalledWith('tws_1', 'merge-branch')
    expect(useReviewStore.getState().bindings['thr_mgr']?.state).toBe('integrated')
    // A fresh preview is fetched after the integrate.
    expect(provider.getTaskWorkspaceIntegratePreview).toHaveBeenCalledWith('tws_1')
  })

  it('submits the preview token that the user reviewed', async () => {
    seed(preview({ previewToken: 'reviewed-content-token' }))
    const renderer = await renderAction()
    const merge = renderer.root.findAllByType('button' as never).find((b) => b.props['data-primary'])
    await act(async () => merge!.props.onClick())
    expect(provider.integrateTaskWorkspace).not.toHaveBeenCalled()
    await act(async () => renderer.root.findByProps({ 'data-testid': 'review-confirm' }).props.onClick())
    expect(provider.integrateTaskWorkspace).toHaveBeenCalledWith('tws_1', 'merge-branch', 'reviewed-content-token')
  })

  it('disables integration when the visible diff no longer matches its preview', async () => {
    const revision = {
      version: 1 as const, target: { kind: 'task-workspace' as const, workspaceId: 'tws_1' },
      contentHash: 'before', completeness: 'complete' as const, fileCount: 1, capturedAt: '2026-09-30'
    }
    seed(preview({
      sourceRevision: { ...revision, target: { kind: 'source-checkout', workspaceId: 'tws_1' } },
      targetRevision: revision, previewToken: 'old-token'
    }))
    useReviewStore.setState((state) => ({ workspaces: {
      ...state.workspaces, tws_1: { ...state.workspaces.tws_1, revision: { ...revision, contentHash: 'after' } }
    } }))
    const renderer = await renderAction()
    expect(renderer.root.findAllByType('button' as never).find((b) => b.props['data-primary'])?.props.disabled).toBe(true)
  })

  it('does not downgrade a new runtime incomplete fingerprint to tokenless integration', async () => {
    seed(preview({ targetRevision: {
      version: 1, target: { kind: 'task-workspace', workspaceId: 'tws_1' },
      completeness: 'incomplete', reason: 'file_too_large', fileCount: 1, capturedAt: '2026-09-30'
    } }))
    const renderer = await renderAction()
    const merge = renderer.root.findAllByType('button' as never).find((b) => b.props['data-primary'])!
    expect(merge.props.disabled).toBe(true)
    expect(provider.integrateTaskWorkspace).not.toHaveBeenCalled()
  })

  it('does not enable discard confirmation when the preview fails', async () => {
    vi.stubGlobal('document', { body: {} })
    seed(preview())
    provider.previewTaskWorkspaceDiscard.mockRejectedValueOnce(new Error('git status failed'))
    const renderer = await renderAction()
    const discard = renderer.root.findByProps({ 'data-testid': 'review-discard-open' })
    await act(async () => discard.props.onClick())
    const dialog = renderer.root.findByProps({ role: 'dialog' })
    const confirm = dialog.findByProps({ 'data-testid': 'review-discard-confirm' })
    expect(confirm.props.disabled).toBe(true)
    expect(dialog.findByProps({ role: 'alert' })).toBeDefined()
    expect(provider.discardTaskWorkspace).not.toHaveBeenCalled()
    act(() => renderer.unmount())
  })

  it('requires new confirmation for a different version even when the counts are unchanged', async () => {
    vi.stubGlobal('document', { body: {} })
    seed(preview())
    const loss = { uncommittedFiles: 1, unpushedCommits: 0 }
    provider.previewTaskWorkspaceDiscard.mockResolvedValueOnce({ ...loss, version: 'v1' })
      .mockResolvedValue({ ...loss, version: 'v2' })
    const renderer = await renderAction()
    const click = (id: string) => act(async () => renderer.root.findByProps({ 'data-testid': id }).props.onClick())
    await click('review-discard-open')
    await click('review-discard-confirm')
    expect(provider.discardTaskWorkspace).not.toHaveBeenCalled()
    expect(renderer.root.findByProps({ role: 'dialog' }).findByProps({ role: 'status' })).toBeDefined()
    await click('review-discard-confirm')
    expect(provider.discardTaskWorkspace.mock.calls).toEqual([['tws_1', 'v2']])
    act(() => renderer.unmount())
  })

  it.each(['initial preview', 'confirmation recheck'])('never submits a discard without a version in the %s', async (stage) => {
    vi.stubGlobal('document', { body: {} })
    seed(preview())
    const loss = { uncommittedFiles: 1, unpushedCommits: 0 }
    if (stage === 'confirmation recheck') provider.previewTaskWorkspaceDiscard.mockResolvedValueOnce({ ...loss, version: 'v1' })
    provider.previewTaskWorkspaceDiscard.mockResolvedValue(loss)
    const renderer = await renderAction()
    const button = (id: string) => renderer.root.findByProps({ 'data-testid': id })
    await act(async () => button('review-discard-open').props.onClick())
    if (stage === 'confirmation recheck') await act(async () => button('review-discard-confirm').props.onClick())
    expect(button('review-discard-confirm').props.disabled).toBe(true)
    expect(provider.discardTaskWorkspace).not.toHaveBeenCalled()
    act(() => renderer.unmount())
  })

  it('requires another preview if runtime rejects the confirmed version', async () => {
    vi.stubGlobal('document', { body: {} })
    seed(preview())
    provider.discardTaskWorkspace.mockRejectedValueOnce(new Error('stale preview version'))
    const renderer = await renderAction()
    const button = (id: string) => renderer.root.findByProps({ 'data-testid': id })
    await act(async () => button('review-discard-open').props.onClick())
    await act(async () => button('review-discard-confirm').props.onClick())
    expect(provider.discardTaskWorkspace.mock.calls).toEqual([['tws_1', 'v1']])
    expect(button('review-discard-confirm').props.disabled).toBe(true)
    expect(renderer.root.findByProps({ role: 'dialog' }).findByProps({ role: 'alert' })).toBeDefined()
    act(() => renderer.unmount())
  })

  it('fetches the discard damage preview when the confirm opens', async () => {
    seed(preview())
    const renderer = await renderAction()
    const discard = renderer.root.findByProps({ 'data-testid': 'review-discard-open' })
    await act(async () => discard.props.onClick())
    expect(provider.previewTaskWorkspaceDiscard).toHaveBeenCalledWith('tws_1')
  })
})

describe('discard runtime request', () => {
  it('sends the exact reviewed version in the confirmation POST body', async () => {
    const request = vi.spyOn(rendererRuntimeClient, 'runtimeRequest').mockResolvedValue({
      ok: true, status: 200, body: JSON.stringify({ record: binding('removed') })
    })
    await createKunTaskWorkspaceClient().discardTaskWorkspace('tws_1', 'reviewed-version')
    expect(request.mock.calls).toEqual([[
      '/v1/task-workspaces/tws_1/discard', 'POST', JSON.stringify({ confirm: true, version: 'reviewed-version' })
    ]])
  })

  it('makes no runtime request when called without a version', async () => {
    const request = vi.spyOn(rendererRuntimeClient, 'runtimeRequest')
    await expect(createKunTaskWorkspaceClient().discardTaskWorkspace('tws_1')).rejects.toThrow('version is required')
    expect(request).not.toHaveBeenCalled()
  })
})
