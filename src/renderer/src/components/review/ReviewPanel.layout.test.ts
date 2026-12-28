// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TaskWorkspaceRecord, TaskWorkspaceDiffFileResponse } from '@shared/task-workspace'
import type { ReviewRevision } from '@shared/review-revision'
import '../../i18n'
import { loadWorkspaceDiff, loadWorkspaceDiffFile, useReviewStore, type WorkspaceReview } from '../../store/review-store'
import { ReviewPanel } from './ReviewPanel'
import { reviewPatch } from './review-patch'

const provider = vi.hoisted(() => ({
  getTaskWorkspaceDiff: vi.fn(), getTaskWorkspaceDiffFile: vi.fn(),
  getTaskWorkspaceIntegratePreview: vi.fn(), integrateTaskWorkspace: vi.fn(),
  getChangeRequest: vi.fn(), createChangeRequest: vi.fn(), runTeamWorkerChecks: vi.fn(),
  createReviewComment: vi.fn(), updateReviewComment: vi.fn(), sendReview: vi.fn()
}))
vi.mock('../../agent/registry', () => ({ getProvider: () => provider }))

const binding: TaskWorkspaceRecord = {
  workspaceId: 'scope', ownerThreadId: 'parent', isolation: 'worktree', state: 'captured',
  path: '/repo/worker', sourceRoot: '/repo', label: 'Roles', targetBranch: 'develop',
  baseRevision: 'abcd012345', reclamation: { status: 'pending' }, changedFiles: [],
  createdAt: '2026-01-01', updatedAt: '2026-01-02'
}
const revision: ReviewRevision = {
  version: 1, target: { kind: 'task-workspace', workspaceId: 'scope' }, contentHash: '1234567890',
  completeness: 'complete', capturedAt: '2026-01-02', fileCount: 2
}
const detail: TaskWorkspaceDiffFileResponse = {
  path: 'src/first/item.txt', status: 'modified', insertions: 2, deletions: 1, binary: false, tooLarge: false,
  patch: '--- a/item.txt\n+++ b/item.txt\n@@ -2,1 +2,2 @@\n-old value\n+new value\n+other\n',
  oldText: 'top\nold value\nbottom\n', newText: 'top\nnew value\nother\nbottom\n'
}
const second = { ...detail, path: 'src/second/item.txt' }
const files = [detail, second]
const preview = { canMergeBranch: true, canApplyPatch: true, hasRemote: true, hasUncommitted: false, targetRevision: revision }
const current = (): WorkspaceReview => useReviewStore.getState().workspaces.scope
let host: HTMLDivElement
let root: Root
let resize: (width: number) => void
const find = (selector: string): HTMLButtonElement => host.querySelector<HTMLButtonElement>(selector)!
const click = async (selector: string): Promise<void> => { await act(async () => find(selector).click()) }
const mount = async (workspace = binding): Promise<void> => { await act(async () => root.render(createElement(ReviewPanel, { workspace }))) }
const key = async (selector: string, key: string): Promise<void> => {
  await act(async () => { find(selector).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })) })
}
const setReview = (patch: Partial<WorkspaceReview>): void => {
  useReviewStore.setState({ workspaces: { scope: { ...current(), ...patch } } })
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: (entries: { contentRect: { width: number } }[]) => void) {
      resize = (width) => callback([{ contentRect: { width } }])
    }
    observe(): void {}
    disconnect(): void {}
  })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  provider.getTaskWorkspaceDiff.mockResolvedValue({ files, revision })
  provider.getTaskWorkspaceDiffFile.mockImplementation(async (_id: string, path: string) => ({ ...detail, path }))
  provider.getTaskWorkspaceIntegratePreview.mockResolvedValue({ preview: { ...preview, previewToken: 'checked' } })
  provider.getChangeRequest.mockResolvedValue({ available: true })
  useReviewStore.setState({ lifecycleRecords: {}, bindings: {}, workspaces: { scope: {
    files, loading: false, loaded: true, expandedPaths: { [detail.path]: true, [second.path]: false },
    viewMode: 'unified', details: { [detail.path]: { loading: false, detail } }, comments: [],
    commentsLoaded: true, requests: [], dirtyComments: {}, sending: false,
    revision, integratePreview: preview, integratePreviewLoaded: true
  } } })
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('review workbench', () => {
  it('refreshes an unverified diff before offering integration, then switches to the newly created PR', async () => {
    await mount()
    expect(find('.rv-head .rv-title').textContent).toBe('Roles')
    expect(find('.rv-head .rv-target').textContent).toContain('develop')
    expect(find('.rv-more [data-primary]').disabled).toBe(true)
    expect(find('.rv-tools > .rv-primary').textContent).toMatch(/verify/i)
    await click('.rv-tools > .rv-primary')
    expect(provider.getTaskWorkspaceDiff).toHaveBeenCalledWith('scope')
    expect(provider.getTaskWorkspaceIntegratePreview).toHaveBeenCalledWith('scope')
    expect(find('.rv-combo button').disabled).toBe(false)
    expect(find('.rv-combo button').textContent).toMatch(/merge/i)
    provider.createChangeRequest.mockResolvedValue({ request: { number: 19, url: 'https://example.com/19', title: 'Roles', state: 'open', checks: [] } })
    await click('.rv-pr > button')
    expect(find('.rv-pr summary').textContent).toContain('#19')
    expect(find('.rv-tools > .rv-primary').textContent).toMatch(/view PR/i)
    expect(provider.integrateTaskWorkspace).not.toHaveBeenCalled()
  })

  it('keeps secondary actions in More at 412px and lets users cancel a patch without merging', async () => {
    const draft = { commentId: 'rvc_1', workspaceId: 'scope', path: detail.path, side: 'new' as const,
      line: 2, state: 'draft' as const, author: 'user' as const, outdated: false, body: 'One more question',
      anchor: { lineText: 'new value', before: [], after: [] }, createdAt: '', updatedAt: '' }
    setReview({ comments: [draft], integratePreview: { ...preview, previewToken: 'checked' } })
    await mount({ ...binding, unitId: 'worker' })
    await act(async () => resize(412))
    expect(find('.rv-tools > .rv-outline')).toBeNull()
    expect(find('.rv-combo .rv-mode')).toBeNull()
    expect(find('.rv-combo button').textContent).toMatch(/merge/i)
    await click('.rv-more summary')
    const options = Array.from(host.querySelectorAll<HTMLButtonElement>('.rv-more .rv-option'))
    expect(options.map(button => button.textContent)).toEqual(['Refresh', 'Run checks', 'Apply to current branch'])
    await act(async () => options[2].click())
    expect(find('.rv-more').hasAttribute('open')).toBe(false)
    expect(find('dialog .rv-route b').textContent).toBe('/repo')
    expect(find('dialog .rv-check-summary').textContent).toMatch(/not run/i)
    expect(find('dialog p.rv-warn').textContent).toContain('Unsent comments: 1')
    await act(async () => { find('dialog').dispatchEvent(new Event('cancel', { cancelable: true })) })
    expect(find('dialog')).toBeNull()
    expect(current().comments).toEqual([draft])
    expect(provider.integrateTaskWorkspace).not.toHaveBeenCalled()
    expect(provider.sendReview).not.toHaveBeenCalled()
    await act(async () => resize(676))
    expect(find('.rv-tools > .rv-outline').textContent).toBe('Run checks')
    expect(find('.rv-mode button').textContent).toBe('Apply to current branch')
    expect(find('.rv-more .rv-option')).toBeNull()
  })

  it('uses the pane width and opens the correct collapsed file among duplicate names', async () => {
    await mount()
    await act(async () => resize(432))
    expect(find('.rv-tree')).toBeNull()
    await click('.rv-count')
    const input = host.querySelector('.rv-floating input')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'SECOND/')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(host.querySelectorAll('.rv-entry')).toHaveLength(1)
    await click('.rv-entry')
    expect(current().expandedPaths[second.path]).toBe(true)
    expect(find('.rv-floating')).toBeNull()
    await act(async () => resize(1216))
    expect(find('.rv-tree .rv-entry[aria-current]').title).toContain(second.path)
    await click('.rv-bar > button:last-child')
    expect(Object.values(current().expandedPaths)).toEqual([false, false])
    await click('.rv-bar > button:last-child')
    expect(Object.values(current().expandedPaths)).toEqual([true, true])
  })

  it('aligns added lines, expands unchanged context and anchors a left-side comment to the old line', async () => {
    await mount()
    await click('.rv-views button:last-child')
    expect(find('.rv-split .rv-gap')).not.toBeNull()
    expect(find('.rv-del .rv-word')).not.toBeNull()
    await click('.rv-hunk button')
    expect(find('.rv-row .rv-line code').textContent).toBe('top')
    await click('.rv-line button')
    expect(current().comments[0]).toMatchObject({ path: detail.path, side: 'old', line: 1, anchor: { lineText: 'top' } })
    expect(host.querySelectorAll('.rv-row .rv-thread')).toHaveLength(1)
  })

  it('falls back to escaped raw text for a truncated patch and keeps the panel available', async () => {
    const patch = '@@ -1,2 +1,3 @@\n line\n+<b>new</b>\n'
    useReviewStore.setState({ workspaces: { scope: { ...current(), details: {
      [detail.path]: { loading: false, detail: { ...detail, patch } }
    } } } })
    await mount()
    expect(find('.rv-raw').textContent).toBe(patch)
    expect(find('.rv-raw b')).toBeNull()
    expect(find('.rv-count')).not.toBeNull()
  })

  it('pages long context and preserves the original zero-line hunk header', async () => {
    const top = 'same\n'.repeat(250)
    const long = { ...detail, oldText: top + 'old value\n', newText: top + 'new value\nother\n',
      patch: '@@ -251,1 +251,2 @@\n-old value\n+new value\n+other\n' }
    useReviewStore.setState({ workspaces: { scope: { ...current(), details: {
      [detail.path]: { loading: false, detail: long }
    } } } })
    await mount()
    expect(host.querySelectorAll('.rv-ctx')).toHaveLength(0)
    await click('.rv-hunk button')
    expect(host.querySelectorAll('.rv-ctx')).toHaveLength(100)
    await click('.rv-hunk button')
    expect(host.querySelectorAll('.rv-ctx')).toHaveLength(0)
    const created = reviewPatch({ ...detail, patch: '@@ -0,0 +1,1 @@\n+first\n' })
    expect(created[0].header).toBe('@@ -0,0 +1,1 @@')
  })

  it('never fills context from inconsistent snapshots', () => {
    const hunks = reviewPatch({ ...detail, newText: 'changed\nnew value\nother\nalso changed\n' })
    expect(hunks.flatMap((hunk) => hunk.context)).toEqual([])
    expect(hunks[0].pairs[1].right?.newNo).toBe(3)
    expect(hunks[0].pairs[1].left).toBeUndefined()
  })

  it('keeps the editor across file switches, previews without sending and jumps back to the draft', async () => {
    vi.useFakeTimers()
    await mount()
    await act(async () => resize(1120))
    await click('[data-row-key="new:2"] .rv-no:last-of-type')
    const box = host.querySelector('textarea')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, 'Check the default')
      box.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await key('textarea', 'j')
    expect(find('.rv-file').dataset.reviewPath).toBe(detail.path)
    await key('.rv-browser', 'j')
    expect(find('.rv-file').dataset.reviewPath).toBe(second.path)
    await key('.rv-browser', 'k')
    expect(host.querySelector('textarea')?.value).toBe('Check the default')
    await key('.rv-browser', 'j')
    await click('.rv-send-trigger')
    expect(find('.rv-preview-list').textContent).toContain('Check the default')
    await click('.rv-preview-list button')
    expect(find('.rv-file').dataset.reviewPath).toBe(detail.path)
    expect(document.activeElement).toBe(find('.rv-comment'))
    expect(provider.sendReview).not.toHaveBeenCalled()
    await click('.rv-comment-head button:last-child')
    expect(find('.rv-send-trigger')).toBeNull()
    await click('.rv-resolved button:last-child')
    expect(find('.rv-send-trigger')).not.toBeNull()
  })

  it('returns to a comment in collapsed context, then sends only the previewed draft on confirmation', async () => {
    const draft = { commentId: 'rvc_2', workspaceId: 'scope', path: detail.path, side: 'new' as const,
      line: 1, state: 'draft' as const, author: 'user' as const, outdated: false, body: 'Please check this line',
      anchor: { lineText: 'top', before: [], after: [] }, createdAt: '', updatedAt: '' }
    const sent = { ...draft, state: 'sent' as const, commentId: 'rvc_1', body: 'Already sent' }
    setReview({ comments: [draft, sent] })
    const target = { kind: 'worker', workerId: 'worker' }
    provider.sendReview.mockResolvedValue({ request: { requestId: 'rvq_2', round: 2, target,
      commentIds: [draft.commentId], sentAt: '2026-01-03' } })
    await mount({ ...binding, unitId: target.workerId })
    await act(async () => resize(1100))
    await key('.rv-browser', 'j')
    await click('.rv-send-trigger')
    expect(host.querySelectorAll('.rv-preview-list button')).toHaveLength(1)
    await click('.rv-preview-list button')
    expect(document.activeElement).toBe(find('[data-row-key="new:1"] + .rv-thread .rv-comment'))
    expect(find('.rv-detached')).toBeNull()
    await click('.rv-send-trigger')
    await act(async () => setReview({ comments: [{ ...draft, body: 'Revised proposal' }, sent] }))
    expect(find('[data-testid="review-confirm"]').disabled).toBe(true)
    await click('.rv-confirm-buttons .rv-outline')
    expect(provider.sendReview).not.toHaveBeenCalled()
    await click('.rv-send-trigger')
    expect(find('.rv-preview-list').textContent).toContain('Revised proposal')
    await click('[data-testid="review-confirm"]')
    expect(provider.sendReview).toHaveBeenCalledTimes(1)
    expect(provider.sendReview.mock.calls[0][1]).toMatchObject({ target, commentIds: [draft.commentId], expectedRevision: revision })
    expect(find('.rv-send-trigger')).toBeNull()
    expect(current().requests[0].round).toBe(2)
  })

  it('preserves only unchanged reviews and compares updated code against the last reviewed text', async () => {
    const before = { ...detail, patchDigest: 'first' }
    const stable = { ...second, patchDigest: 'second' }
    setReview({ files: [before, stable], details: {
      [detail.path]: { loading: false, detail: before }, [second.path]: { loading: false, detail: stable }
    } })
    await mount()
    await act(async () => resize(1120))
    await key('.rv-browser', 'v')
    await click('.rv-filters button:last-child')
    expect(host.querySelectorAll('.rv-entry')).toHaveLength(1)
    expect(find('.rv-file').dataset.reviewPath).toBe(second.path)
    await key('.rv-browser', 'v')
    expect(find('progress').getAttribute('value')).toBe('2')
    const updated = { ...before, patchDigest: 'changed', patch: detail.patch!.replace('new value', 'new label'),
      newText: detail.newText!.replace('new value', 'new label') }
    const next = { ...revision, contentHash: 'abcdef1234' }
    provider.getTaskWorkspaceDiff.mockResolvedValue({ files: [updated, stable], revision: next })
    provider.getTaskWorkspaceIntegratePreview.mockResolvedValue({ preview: { ...preview, targetRevision: next, previewToken: 'latest' } })
    provider.getTaskWorkspaceDiffFile.mockImplementation(async (_, path) => path === detail.path ? updated : stable)
    await act(async () => loadWorkspaceDiff('scope'))
    expect([...current().progress!.viewed]).toEqual([second.path])
    expect(find('.rv-combo button').disabled).toBe(true)
    await click('.rv-update button')
    expect(find('.rv-cell.rv-del code').textContent).toBe('new value')
    await click('.rv-file .rv-update button')
    expect(find('.rv-cell.rv-del code').textContent).toBe('old value')
    await click('.rv-viewed')
    expect(find('.rv-combo button').disabled).toBe(false)
    await click('.rv-combo button')
    expect(find('dialog .rv-route').textContent).toContain('develop')
    expect(find('dialog .rv-totals').textContent).toBe('+4−2')
    await act(async () => setReview({ revision }))
    expect(find('[data-testid="review-confirm"]').disabled).toBe(true)
    expect(provider.integrateTaskWorkspace).not.toHaveBeenCalled()
  })

  it('confirms a new line for a detached draft and only displays the saved anchor', async () => {
    const draft = { commentId: 'rvc_1', workspaceId: 'scope', path: detail.path, side: 'new' as const,
      line: 9, state: 'draft' as const, author: 'user' as const, outdated: true, body: 'Follow up',
      anchor: { lineText: 'gone', before: [], after: [] }, createdAt: '', updatedAt: '' }
    setReview({ comments: [draft] })
    provider.updateReviewComment.mockResolvedValue({ comment: { ...draft, outdated: false, line: 3,
      anchor: { ...draft.anchor, lineText: 'other' }, revision } })
    await mount()
    await click('.rv-detached .rv-comment-head button')
    await click('[data-row-key="new:3"] .rv-pick')
    expect(find('dialog .rv-del').textContent).toContain('gone')
    expect(find('dialog .rv-add').textContent).toContain('other')
    expect(provider.updateReviewComment).not.toHaveBeenCalled()
    await click('[data-testid="review-confirm"]')
    expect(provider.updateReviewComment).toHaveBeenCalledWith('scope', 'rvc_1', {
      move: { line: 3, lineText: 'other', expectedRevision: revision }
    })
    expect(find('[data-row-key="new:3"] + .rv-thread').textContent).toContain('Follow up')
    expect(find('.rv-detached')).toBeNull()
  })

  it('allows retry on timeout and ignores a late report and results for a previous revision', async () => {
    vi.useFakeTimers()
    let finish!: (value: unknown) => void
    provider.runTeamWorkerChecks.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
      .mockResolvedValueOnce({ ok: true, userReport: 'Retry', checks: [{ name: 'lint', status: 'passed', revision }] })
    await mount({ ...binding, unitId: 'worker' })
    await click('.rv-tools > .rv-outline')
    await act(async () => { vi.advanceTimersByTime(120_000) })
    expect(find('.rv-checks').textContent).toMatch(/timed out/i)
    await click('.rv-rerun')
    expect(find('.rv-check-summary .rv-add')).not.toBeNull()
    await act(async () => finish({ ok: false, userReport: 'Too late' }))
    expect(find('.rv-checks').textContent).not.toContain('Too late')
    await act(async () => setReview({ revision: { ...revision, contentHash: 'different' } }))
    expect(find('.rv-checks .rv-add')).toBeNull()
    expect(find('.rv-check-summary').textContent).toMatch(/out of date/i)
  })

  it('ignores the previous file request after a new diff was captured', async () => {
    let complete!: (result: TaskWorkspaceDiffFileResponse) => void
    provider.getTaskWorkspaceDiffFile.mockReturnValueOnce(new Promise((resolve) => { complete = resolve }))
    const stale = loadWorkspaceDiffFile('scope', second.path)
    await loadWorkspaceDiff('scope')
    await loadWorkspaceDiffFile('scope', second.path)
    complete({ ...second, patch: 'stale' })
    await stale
    expect(current().details[second.path].detail?.patch).toBe(detail.patch)
  })
})
