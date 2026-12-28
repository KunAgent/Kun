import { createElement } from 'react'
import { act, create as createRenderer, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { StorageCleanupApi, StorageCleanupPlan, StorageCleanupStatus } from '@shared/storage-cleanup'
import i18n from '../i18n'
import { StorageCleanupSettingsSection } from './settings-section-storage-cleanup'

const GB = 1024 ** 3

const plan: StorageCleanupPlan = {
  createdAt: '2026-10-29T00:00:00.000Z',
  olderThanDays: 30,
  idleBefore: '2026-09-29T00:00:00.000Z',
  items: [
    { id: 'threadSlim:a', kind: 'threadSlim', title: 'Fix endpoint 404', detail: '/repo', updatedAt: '2026-09-01T00:00:00.000Z', bytes: 2 * GB },
    { id: 'threadSlim:b', kind: 'threadSlim', title: 'Design canvas', updatedAt: '2026-08-01T00:00:00.000Z', bytes: GB }
  ],
  totalBytes: 3 * GB,
  skipped: { pinned: 2, active: 0, room: 1, goal: 0, recent: 9 },
  truncated: false
}

function status(state: StorageCleanupStatus['state']): StorageCleanupStatus {
  return {
    config: {
      enabled: state !== 'off', olderThanDays: 30, notifyBefore: true, trashDays: 7,
      ...(state === 'off' ? {} : { consent: { at: '2026-10-29T00:00:00.000Z', olderThanDays: 30, rulesVersion: 1 } })
    },
    state,
    trash: { runs: [], bytes: 0, entries: 0 }
  }
}

function install(): StorageCleanupApi {
  const api: StorageCleanupApi = {
    getStatus: vi.fn(async () => status('off')),
    scan: vi.fn(async () => ({
      scannedAt: '2026-10-29T00:00:00.000Z', totalBytes: 20 * GB, kunDataRoot: '/home/.kun', safeCleanBytes: 1.3 * GB,
      categories: [{ id: 'worktrees', bytes: 7.6 * GB }, { id: 'threads', bytes: 6.8 * GB, detailBytes: 3.9 * GB }],
      manual: [{ id: 'migrationBackups', bytes: 1024 * 1024, path: '/x', removable: true }]
    })),
    enable: vi.fn(async () => status('scheduled')),
    disable: vi.fn(async () => status('off')),
    updateConfig: vi.fn(async () => status('off')),
    preview: vi.fn(async () => plan),
    run: vi.fn(async () => ({
      runId: 'r', reason: 'manual', startedAt: '', finishedAt: '', freedBytes: GB, trashedBytes: 0,
      slimmedThreads: 1, movedToTrash: 0, failed: 0, lines: []
    })),
    clearCaches: vi.fn(),
    removeMigrationBackups: vi.fn(),
    skipPendingRun: vi.fn(),
    history: vi.fn(async () => []),
    restoreTrashRun: vi.fn(),
    emptyTrash: vi.fn(),
    reveal: vi.fn(async () => undefined),
    previewWorkspaces: vi.fn(),
    runWorkspaces: vi.fn(),
    saveWorkspaceCleanup: vi.fn(),
    onWorkspaceProbe: vi.fn(),
    onNoticeClicked: vi.fn(() => () => undefined)
  } as unknown as StorageCleanupApi
  vi.stubGlobal('window', { ...globalThis.window, kunGui: { storageCleanup: api }, addEventListener: vi.fn(), removeEventListener: vi.fn() })
  return api
}

function text(node: ReactTestInstance): string {
  return node.children.map((child) => (typeof child === 'string' ? child : text(child))).join('')
}

async function flush(): Promise<void> {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
}

afterEach(() => { vi.unstubAllGlobals() })

describe('StorageCleanupSettingsSection', () => {
  it('keeps logs and branch removal opt-in and refreshes the preview after a manual run', async () => {
    await i18n.changeLanguage('en')
    const api = install()
    vi.mocked(api.previewWorkspaces).mockResolvedValue({
      previewId: 'plan', skipped: 0, items: [], projects: [{ path: '/source', count: 1, bytes: GB }],
      details: [
        { workspaceId: 'a', title: 'Merged', path: '/task', bytes: GB, verdict: 'safe', reason: 'merged', branch: 'kun/task',
          pinned: false, mergedBranch: true, actionId: 'checkout' },
        { workspaceId: 'b', title: 'Log', path: '/old/build.log', bytes: 12, verdict: 'review', reason: 'buildLog', actionId: 'log' }
      ]
    })
    vi.mocked(api.runWorkspaces).mockResolvedValue({ workspaces: 1, estimatedBytes: GB, actualBytes: 123,
      quarantined: 0, trashBytes: 0, skipped: 0, status: 'completed' })
    let renderer!: ReactTestRenderer
    await act(async () => { renderer = createRenderer(createElement(StorageCleanupSettingsSection)) })
    await flush()
    await act(async () => { renderer.root.findByProps({ role: 'switch', 'aria-label': 'Task workspace cleanup' }).props.onClick() })
    const dialog = renderer.root.findByProps({ role: 'dialog' })
    const click = (name: string) => act(async () => { dialog.findAllByType('button').find(node => text(node) === name)!.props.onClick() })
    await click('Preview')
    expect(text(dialog)).toContain('/source')
    expect(text(dialog)).toContain('Always keep workspace')
    await click('Review selected')
    expect(text(dialog)).not.toContain('/old/build.log')
    const branch = () => dialog.findAllByType('label').find(node => text(node).includes('Also delete'))!.findByType('input')
    expect(branch().props.checked).toBe(false)
    await act(async () => { branch().props.onChange({ target: { checked: true } }) })
    await click('Cancel')
    await click('Review selected')
    expect(branch().props.checked).toBe(false)
    await click('Confirm one-time cleanup')
    await flush()
    expect(api.runWorkspaces).toHaveBeenCalledWith({ previewId: 'plan', actionIds: ['checkout'], confirmed: true })
    expect(api.previewWorkspaces).toHaveBeenCalledTimes(2)
    expect(text(dialog)).toContain('Measured free space increase')
    expect(api.saveWorkspaceCleanup).not.toHaveBeenCalled()
    await act(async () => renderer.unmount())
  })

  it('requires a matching workspace preview and fresh consent, then lets the user disable without a new preview', async () => {
    await i18n.changeLanguage('en')
    const api = install()
    vi.mocked(api.previewWorkspaces).mockResolvedValue({
      freeBytes: GB, skipped: 1,
      details: [{ workspaceId: 'tws_abcdefgh', title: 'Ready task', path: '/repo/worktree', bytes: GB, verdict: 'safe', reason: 'merged' },
        { workspaceId: 'tws_12345678', title: 'Pinned', path: '/repo/keep', bytes: GB, verdict: 'keep', reason: 'protected' }],
      items: [{ workspaceId: 'tws_abcdefgh', title: 'Ready task', path: '/repo/worktree', bytes: GB, matches: ['merged'] }]
    })
    vi.mocked(api.saveWorkspaceCleanup).mockImplementation(async ({ rules, confirmed }) => {
      const next = status('off')
      next.config.workspaceCleanup = { rules, ...(confirmed ? { consent: { rules, version: 1, at: plan.createdAt } } : {}) }
      return next
    })
    let renderer!: ReactTestRenderer
    await act(async () => { renderer = createRenderer(createElement(StorageCleanupSettingsSection)) })
    await flush()
    const toggle = () => renderer.root.findByProps({ role: 'switch', 'aria-label': 'Task workspace cleanup' })
    expect(toggle().props['aria-checked']).toBe(false)
    await act(async () => { toggle().props.onClick() })
    const dialog = renderer.root.findByProps({ role: 'dialog' })
    const button = (name: string) => dialog.findAllByType('button').find(node => text(node) === name)!
    const checkbox = (index: number) => index === 4 ? dialog.findAllByType('input').at(-1)! : dialog.findAllByType('input')[index]!
    expect(text(dialog)).toContain('48 hours')
    expect(checkbox(4).props.disabled).toBe(true)
    expect(button('Confirm and enable').props.disabled).toBe(true)
    await act(async () => { button('Preview').props.onClick() })
    expect(text(dialog)).toContain('/repo/worktree')
    expect(text(dialog)).toContain('Protected · 1')
    await act(async () => { checkbox(4).props.onChange({ target: { checked: true } }) })
    expect(button('Confirm and enable').props.disabled).toBe(false)
    await act(async () => { checkbox(3).props.onChange() })
    await act(async () => { dialog.findByProps({ 'aria-label': 'Clean content older than' }).props.onChange({ target: { value: '90' } }) })
    expect(text(dialog)).not.toContain('/repo/worktree')
    expect(checkbox(4).props.checked).toBe(false)
    expect(button('Confirm and enable').props.disabled).toBe(true)
    expect(api.saveWorkspaceCleanup).not.toHaveBeenCalled()
    await act(async () => { button('Preview').props.onClick() })
    const rules = { selected: ['merged', 'unchanged', 'inactive'], idleDays: 90 }
    expect(api.previewWorkspaces).toHaveBeenLastCalledWith(rules)
    await act(async () => { checkbox(4).props.onChange({ target: { checked: true } }) })
    await act(async () => { button('Confirm and enable').props.onClick() })
    expect(api.saveWorkspaceCleanup).toHaveBeenCalledWith({ rules, confirmed: true })
    expect(toggle().props['aria-checked']).toBe(true)
    expect(renderer.root.findAllByProps({ role: 'dialog' })).toHaveLength(0)
    await act(async () => { toggle().props.onClick() })
    expect(api.saveWorkspaceCleanup).toHaveBeenLastCalledWith({ rules, confirmed: false })
    expect(toggle().props['aria-checked']).toBe(false)
    expect(api.previewWorkspaces).toHaveBeenCalledTimes(2)
    expect(api.enable).not.toHaveBeenCalled()
    expect(api.run).not.toHaveBeenCalled()
    await act(async () => { renderer.unmount() })
  })

  it('scans on open and asks for consent before enabling automatic cleanup', async () => {
    await i18n.changeLanguage('en')
    const api = install()
    let renderer!: ReactTestRenderer
    await act(async () => { renderer = createRenderer(createElement(StorageCleanupSettingsSection)) })
    await flush()
    expect(text(renderer.root)).toContain('Kun uses 20 GB on this computer')
    expect(text(renderer.root)).toContain('Replay logs take 3.9 GB')

    const toggle = renderer.root.findByProps({ role: 'switch', 'aria-label': 'Clean up old content automatically' })
    await act(async () => { toggle.props.onClick() })
    await flush()
    expect(api.enable).not.toHaveBeenCalled()
    expect(api.preview).toHaveBeenCalledWith({ olderThanDays: 30 })
    const dialog = renderer.root.findByProps({ role: 'dialog' })
    expect(text(dialog)).toContain('With today\'s data that frees about 3.0 GB')

    const confirm = dialog.findAllByType('button').find((button) => text(button) === 'Turn on')!
    expect(confirm.props.disabled).toBe(true)
    await act(async () => { dialog.findByType('input').props.onChange({ target: { checked: true } }) })
    await act(async () => { renderer.root.findAllByType('button').find((button) => text(button) === 'Turn on')!.props.onClick() })
    expect(api.enable).toHaveBeenCalledWith({ olderThanDays: 30 })
    expect(renderer.root.findAllByProps({ role: 'dialog' })).toHaveLength(0)
  })

  it.each(['EEXIST', 'ENOSPC', 'EACCES'])('shows the concrete %s restore failure and keeps the remaining run visible', async (code) => {
    await i18n.changeLanguage('en')
    const api = install()
    const nextStatus = status('off')
    nextStatus.trash = {
      runs: [{ runId: 'trash-run', createdAt: plan.createdAt, expiresAt: '2026-11-05T00:00:00.000Z', entries: 1, bytes: 100 }],
      entries: 1, bytes: 100
    }
    vi.mocked(api.getStatus).mockResolvedValue(nextStatus)
    vi.mocked(api.restoreTrashRun).mockResolvedValue({
      restored: 0, kept: 1,
      failures: [{ path: '/other-drive/history.jsonl', code, message: 'Concrete filesystem failure' }],
      trash: nextStatus.trash
    })
    let renderer!: ReactTestRenderer
    await act(async () => { renderer = createRenderer(createElement(StorageCleanupSettingsSection)) })
    await flush()
    await act(async () => { renderer.root.findAllByType('button').find((button) => text(button) === 'Restore')!.props.onClick() })
    await flush()
    expect(api.restoreTrashRun).toHaveBeenCalledWith('trash-run')
    const alert = text(renderer.root.findByProps({ role: 'alert' }))
    expect(alert).toContain('/other-drive/history.jsonl')
    expect(alert).toContain(`[${code}]`)
    expect(alert).toContain('Concrete filesystem failure')
    expect(renderer.root.findAllByType('button').filter((button) => text(button) === 'Restore')).toHaveLength(1)
  })

  it('refreshes the trash after a successful restore without displaying an error', async () => {
    await i18n.changeLanguage('en')
    const api = install()
    const initial = status('off')
    initial.trash = {
      runs: [{ runId: 'trash-run', createdAt: plan.createdAt, expiresAt: '2026-11-05T00:00:00.000Z', entries: 1, bytes: 100 }],
      entries: 1, bytes: 100
    }
    vi.mocked(api.getStatus).mockResolvedValue(initial)
    vi.mocked(api.restoreTrashRun).mockImplementation(async () => {
      const empty = status('off')
      vi.mocked(api.getStatus).mockResolvedValue(empty)
      return { restored: 1, kept: 0, failures: [], trash: empty.trash }
    })
    let renderer!: ReactTestRenderer
    await act(async () => { renderer = createRenderer(createElement(StorageCleanupSettingsSection)) })
    await flush()
    await act(async () => { renderer.root.findAllByType('button').find((button) => text(button) === 'Restore')!.props.onClick() })
    await flush()
    expect(renderer.root.findAllByProps({ role: 'alert' })).toHaveLength(0)
    expect(renderer.root.findAllByType('button').filter((button) => text(button) === 'Restore')).toHaveLength(0)
  })

  it('runs only the items left checked in the preview', async () => {
    await i18n.changeLanguage('en')
    const api = install()
    let renderer!: ReactTestRenderer
    await act(async () => { renderer = createRenderer(createElement(StorageCleanupSettingsSection)) })
    await flush()
    await act(async () => { renderer.root.findAllByType('button').find((button) => text(button) === 'Preview')!.props.onClick() })
    await flush()
    const dialog = renderer.root.findByProps({ role: 'dialog' })
    expect(text(dialog)).toContain('2 pinned')
    const rowBoxes = dialog.findAllByType('input').filter((input) => input.props.type === 'checkbox')
    // [kind checkbox, row a, row b]
    await act(async () => { rowBoxes[2]!.props.onChange({ target: { checked: false } }) })
    const run = renderer.root.findAllByType('button').find((button) => text(button).startsWith('Clean '))!
    expect(text(run)).toBe('Clean 2.0 GB')
    await act(async () => { run.props.onClick() })
    await flush()
    expect(api.run).toHaveBeenCalledWith({ olderThanDays: 30, itemIds: ['threadSlim:a'] })
    expect(text(renderer.root)).toContain('Freed 1.0 GB')
  })
})
