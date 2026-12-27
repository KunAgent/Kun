/** @vitest-environment jsdom */
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import type { PaperLibraryEntry } from '@shared/paper/paper-library-types'
import { normalizeAppSettings, type AppSettingsV1 } from '@shared/app-settings'
import { useWriteWorkspaceStore } from '../write/write-workspace-store'
import { findPaperSpaceItem, usePaperSpaceStore, paperSpaceItemKey, paperSpaceItems, patchPaperSpaceItem } from './paper-space-store'
import { ensurePaperSpace, openPaperSpace, openPaperSpaceItem, paperSpaceReadingSettings, refreshPaperSpace } from './paper-space'
import { rememberPaperSpace } from './paper-mode-actions'

const chat = vi.hoisted(() => ({ setState: vi.fn() }))
const readSettings = vi.hoisted(() => vi.fn())
const writeSettings = vi.hoisted(() => vi.fn(async () => ({})))
vi.mock('../agent/runtime-client', () => ({ rendererRuntimeClient: { getSettings: readSettings, setSettings: writeSettings } }))
vi.mock('../store/chat-store', () => ({ useChatStore: chat }))
vi.mock('./paper-notes-draft', () => ({ preparePaperNotesForNavigation: vi.fn(async () => true) }))

function entry(title: string): PaperLibraryEntry {
  return { unitDir: 'papers/same', meta: { version: 2, slug: 'same', title, authors: [], importedAt: '2026-01-01T00:00:00Z' },
    group: '', hasPdf: false, hasNotes: true, interpretationCount: 0 }
}
const listing = (entries: PaperLibraryEntry[]) => ({ ok: true as const, entries, counts: { total: entries.length, unread: entries.length, reading: 0, read: 0, missingPdf: entries.length }, tags: [], groups: [] })
const ensure = vi.fn(async () => ({ ok: true, workspaceRoot: '/fixed', libraries: ['/fixed', '/legacy'], defaultWorkspaceRoot: '/fixed' }))
const list = vi.fn()

function registration({ libraries = ['/fixed', '/legacy'], workspaces = ['/work'], papersDir = 'papers', autoMarkReading = false } = {}) {
  return normalizeAppSettings({ write: { workspaces, defaultWorkspaceRoot: workspaces[0] ?? '/fixed', activeWorkspaceRoot: workspaces[0] ?? '/fixed', paperMode: { libraries, activeLibrary: '/fixed', autoMarkReading }, paperReading: { papersDir } } } as AppSettingsV1)
}

beforeEach(() => {
  vi.clearAllMocks()
  readSettings.mockReset().mockResolvedValue(registration())
  usePaperSpaceStore.setState(usePaperSpaceStore.getInitialState(), true)
  useWriteWorkspaceStore.setState({ workspaceRoot: '/work', workspaceRoots: ['/work'],
    paperMode: { ...useWriteWorkspaceStore.getState().paperMode, libraries: ['/fixed', '/legacy'], autoMarkReading: false } })
  Object.assign(window, { kunGui: { paperWorkspaceEnsure: ensure, paperLibraryList: list, paperLocalStateWrite: vi.fn(async () => ({ ok: true })) } })
  list.mockImplementation(async ({ workspaceRoot }: { workspaceRoot: string }) => listing(workspaceRoot === '/work' ? [] : [entry(workspaceRoot)]))
})
afterEach(() => { delete (window as unknown as { kunGui?: unknown }).kunGui })

describe('the global paper space', () => {
  it('bootstraps once without passing Work as a root and stays fixed across Work switches', async () => {
    expect(await ensurePaperSpace()).toBe('/fixed')
    useWriteWorkspaceStore.setState({ workspaceRoot: '/unrelated', workspaceRoots: ['/unrelated'] })
    expect(await ensurePaperSpace()).toBe('/fixed')
    expect(ensure).toHaveBeenCalledTimes(1)
    expect(ensure).toHaveBeenCalledWith()
    expect(useWriteWorkspaceStore.getState().workspaceRoot).toBe('/unrelated')
  })

  it('flattens legacy units without conflating the same unitDir across roots', async () => {
    await refreshPaperSpace()
    const state = usePaperSpaceStore.getState()
    expect(state.items).toHaveLength(2)
    expect(new Set(state.items.map((item) => item.key)).size).toBe(2)
    patchPaperSpaceItem('/legacy', 'papers/same', { hasNotes: false })
    expect(usePaperSpaceStore.getState().entriesByRoot['/fixed'][0].hasNotes).toBe(true)
    expect(usePaperSpaceStore.getState().entriesByRoot['/legacy'][0].hasNotes).toBe(false)
    usePaperSpaceStore.setState({ autoMarkReading: true })
    Object.assign(window.kunGui, { paperUpdateMeta: vi.fn() })
    await openPaperSpaceItem(state.items.find((item) => item.libraryRoot === '/legacy')!)
    expect(usePaperSpaceStore.getState().readerKey).toBe(paperSpaceItemKey('/legacy', 'papers/same'))
    expect(useWriteWorkspaceStore.getState().workspaceRoot).toBe('/work')
    expect(window.kunGui.paperLocalStateWrite).not.toHaveBeenCalled()
    expect(window.kunGui.paperUpdateMeta).not.toHaveBeenCalled()
  })

  it('preserves an existing source index on a per-root read failure', async () => {
    await refreshPaperSpace()
    list.mockImplementation(async ({ workspaceRoot }: { workspaceRoot: string }) => workspaceRoot === '/legacy'
      ? { ok: false, code: 'io', message: 'permission denied' } : listing([]))
    await refreshPaperSpace()
    expect(usePaperSpaceStore.getState().items.map((item) => item.entry.meta.title)).toEqual(['/legacy'])
    expect(usePaperSpaceStore.getState().errorsByRoot).toEqual({ '/legacy': 'permission denied' })
  })

  it('loads registered legacy sources and paper settings without ever mounting Work on a cold start', async () => {
    const initialize = vi.fn()
    const load = vi.fn()
    useWriteWorkspaceStore.setState({ workspaceRoot: '', workspaceRoots: [], initializeWorkspace: initialize, loadWriteSettings: load,
      paperMode: { ...useWriteWorkspaceStore.getState().paperMode, autoMarkReading: true } })
    readSettings.mockResolvedValue(registration({ libraries: ['/fixed'], workspaces: ['/registered-old'], papersDir: 'archived-papers', autoMarkReading: false }))
    const update = vi.fn()
    Object.assign(window.kunGui, { paperUpdateMeta: update })
    await openPaperSpace()
    await refreshPaperSpace()
    expect(usePaperSpaceStore.getState().sourceRoots).toEqual(['/fixed', '/registered-old'])
    expect(list).toHaveBeenCalledWith({ workspaceRoot: '/registered-old', papersDir: 'archived-papers' })
    expect(paperSpaceReadingSettings().papersDir).toBe('archived-papers')
    await openPaperSpaceItem(usePaperSpaceStore.getState().items[0])
    expect(update).not.toHaveBeenCalled()
    expect(initialize).not.toHaveBeenCalled()
    expect(load).not.toHaveBeenCalled()
    expect(useWriteWorkspaceStore.getState()).toMatchObject({ workspaceRoot: '', workspaceRoots: [] })
  })

  it('removes unregistered sources from the displayed index without touching their files', async () => {
    await refreshPaperSpace()
    readSettings.mockResolvedValue(registration({ libraries: ['/fixed'], workspaces: [] }))
    await refreshPaperSpace()
    expect(usePaperSpaceStore.getState().sourceRoots).toEqual(['/fixed'])
    expect(usePaperSpaceStore.getState().entriesByRoot['/legacy']).toBeUndefined()
    expect(window.kunGui.paperLocalStateWrite).not.toHaveBeenCalled()
  })

  it('keeps the previous index and exposes a retryable error when source registration cannot be read', async () => {
    await refreshPaperSpace()
    const entries = usePaperSpaceStore.getState().entriesByRoot
    readSettings.mockRejectedValueOnce(new Error('settings offline'))
    await refreshPaperSpace()
    expect(usePaperSpaceStore.getState()).toMatchObject({ workspaceRoot: '/fixed', status: 'error', error: 'settings offline', entriesByRoot: entries })
    await refreshPaperSpace()
    expect(usePaperSpaceStore.getState()).toMatchObject({ status: 'ready', error: null })
  })

  it('can retry after the bridge was synchronously unavailable', async () => {
    const gui = window.kunGui
    Object.assign(window, { kunGui: {} })
    await expect(ensurePaperSpace()).rejects.toThrow('unavailable')
    Object.assign(window, { kunGui: gui })
    await expect(ensurePaperSpace()).resolves.toBe('/fixed')
  })

  it('does not let an obsolete refresh replace the newer index', async () => {
    readSettings.mockResolvedValue(registration({ libraries: ['/fixed'], workspaces: [] }))
    useWriteWorkspaceStore.setState({ workspaceRoots: [], paperMode: { ...useWriteWorkspaceStore.getState().paperMode, libraries: ['/fixed'] } })
    ensure.mockResolvedValueOnce({ ok: true, workspaceRoot: '/fixed', libraries: ['/fixed'], defaultWorkspaceRoot: '/fixed' })
    let settle!: (result: ReturnType<typeof listing>) => void
    list.mockImplementationOnce(() => new Promise((resolve) => { settle = resolve }))
    const first = refreshPaperSpace()
    await vi.waitFor(() => expect(settle).toBeTypeOf('function'))
    list.mockResolvedValue(listing([entry('newer')]))
    await refreshPaperSpace()
    settle(listing([entry('obsolete')]))
    await first
    expect(usePaperSpaceStore.getState().items[0].entry.meta.title).toBe('newer')
  })

  it('leaves cache and root unchanged after a bootstrap error, with no replacement space', async () => {
    usePaperSpaceStore.setState({ workspaceRoot: '/missing', entriesByRoot: { '/missing': [entry('cached')] } })
    ensure.mockResolvedValueOnce({ ok: false, message: 'missing root' } as never)
    await expect(ensurePaperSpace()).rejects.toThrow('missing root')
    expect(usePaperSpaceStore.getState()).toMatchObject({ workspaceRoot: '/missing', status: 'error', entriesByRoot: { '/missing': [entry('cached')] } })
  })

  it('opens the global route without selecting or initializing Work', async () => {
    const select = vi.fn()
    useWriteWorkspaceStore.setState({ selectWriteWorkspace: select })
    await openPaperSpace('discover:search')
    expect(chat.setState).toHaveBeenCalledWith({ route: 'papers' })
    expect(select).not.toHaveBeenCalled()
    expect(usePaperSpaceStore.getState().view).toBe('discover:search')
  })

  it('deduplicates Windows separator, trailing-slash, case, and home aliases during refresh and actions', async () => {
    const winRoot = 'C:\\Users\\alice\\AppData\\Roaming\\Kun\\paper-workspaces\\default'
    const slashAlias = 'C:/Users/alice/AppData/Roaming/Kun/paper-workspaces/default'
    const lowerAlias = 'c:\\users\\alice\\appdata\\roaming\\kun\\paper-workspaces\\default\\'
    const tildeAlias = '~/.kun/write_workspace'
    const expandedHome = 'C:\\Users\\alice\\.kun\\write_workspace'
    ensure.mockResolvedValueOnce({ ok: true, workspaceRoot: winRoot, libraries: [winRoot, slashAlias], defaultWorkspaceRoot: winRoot })
    readSettings.mockResolvedValue(registration({
      libraries: [winRoot, lowerAlias],
      workspaces: [slashAlias, tildeAlias, expandedHome]
    }))
    Object.assign(window.kunGui, { platform: 'win32', homeDir: 'C:\\Users\\alice' })
    list.mockImplementation(async ({ workspaceRoot }: { workspaceRoot: string }) => listing(
      workspaceRoot === winRoot ? [entry('Single Paper')] : []
    ))

    await refreshPaperSpace()
    const state = usePaperSpaceStore.getState()
    expect(state.sourceRoots).toEqual([winRoot, tildeAlias])
    expect(list).toHaveBeenCalledTimes(2)
    expect(state.items).toHaveLength(1)
    expect(state.items[0].libraryRoot).toBe(winRoot)

    patchPaperSpaceItem(slashAlias, 'papers/same', { hasNotes: false })
    expect(usePaperSpaceStore.getState().entriesByRoot[winRoot][0].hasNotes).toBe(false)

    await openPaperSpaceItem({ key: paperSpaceItemKey(slashAlias, 'papers/same'), libraryRoot: slashAlias, entry: entry('Single Paper') })
    expect(usePaperSpaceStore.getState().items).toHaveLength(1)
    expect(Object.keys(usePaperSpaceStore.getState().entriesByRoot)).toEqual([winRoot, tildeAlias])
    expect(paperSpaceItems({ [winRoot]: [entry('A')], [slashAlias]: [entry('A')] })).toHaveLength(1)
  })

  it('collapses symlink/canonical aliases reported by paperLibraryList while keeping distinct POSIX roots', async () => {
    readSettings.mockResolvedValue(registration({ libraries: ['/fixed', '/alias', '/Fixed'], workspaces: [] }))
    list.mockImplementation(async ({ workspaceRoot }: { workspaceRoot: string }) => ({
      ...listing([entry(workspaceRoot)]),
      workspaceRoot: workspaceRoot === '/alias' ? '/fixed' : workspaceRoot
    }))

    await refreshPaperSpace()
    const state = usePaperSpaceStore.getState()
    expect(state.items.map((item) => item.libraryRoot)).toEqual(['/fixed', '/Fixed'])
  })

  it('resolves canonical roots to configured symlink buckets and drops stale alias caches on partial failure', async () => {
    readSettings.mockResolvedValue(registration({ libraries: ['/alias'], workspaces: [] }))
    ensure.mockResolvedValueOnce({ ok: true, workspaceRoot: '/alias', libraries: ['/alias'], defaultWorkspaceRoot: '/alias' })
    list.mockResolvedValue({ ...listing([entry('Symlink Paper')]), workspaceRoot: '/actual' })

    await refreshPaperSpace()
    const found = findPaperSpaceItem(usePaperSpaceStore.getState(), '/actual', 'papers/same')
    expect(found?.libraryRoot).toBe('/alias')

    patchPaperSpaceItem('/actual', 'papers/same', { hasNotes: false })
    expect(usePaperSpaceStore.getState().entriesByRoot['/alias'][0].hasNotes).toBe(false)

    await openPaperSpaceItem({ key: paperSpaceItemKey('/actual', 'papers/same'), libraryRoot: '/actual', entry: entry('Symlink Paper') })
    expect(usePaperSpaceStore.getState().items).toHaveLength(1)
    expect(Object.keys(usePaperSpaceStore.getState().entriesByRoot)).toEqual(['/alias'])

    readSettings.mockResolvedValue(registration({ libraries: ['/alias', '/actual'], workspaces: [] }))
    list.mockImplementation(async ({ workspaceRoot }: { workspaceRoot: string }) =>
      workspaceRoot === '/alias'
        ? { ok: false, code: 'io', message: 'broken symlink' }
        : { ...listing([entry('Fresh Actual')]), workspaceRoot: '/actual' })

    await refreshPaperSpace()
    const after = usePaperSpaceStore.getState()
    expect(after.items).toHaveLength(1)
    expect(after.items[0]).toMatchObject({ libraryRoot: '/actual', entry: { meta: { title: 'Fresh Actual' } } })
  })

  it('does not overwrite persisted libraries or add slash aliases in rememberPaperSpace', async () => {
    const winRoot = 'C:\\Users\\alice\\AppData\\Roaming\\Kun\\paper-workspaces\\default'
    useWriteWorkspaceStore.setState({ paperMode: { ...useWriteWorkspaceStore.getState().paperMode, libraries: [] } })
    readSettings.mockResolvedValueOnce(registration({ libraries: [winRoot, '/legacy'], workspaces: [] }))

    await rememberPaperSpace('C:/Users/alice/AppData/Roaming/Kun/paper-workspaces/default')
    expect(writeSettings).not.toHaveBeenCalled()

    readSettings.mockResolvedValueOnce(registration({ libraries: ['/legacy'], workspaces: [] }))
    await rememberPaperSpace(winRoot)
    expect(writeSettings).toHaveBeenCalledWith({ write: { paperMode: { libraries: ['/legacy', winRoot] } } })
  })
})


describe('paper reader tab identity', () => {
it('deduplicates repeat opens and keeps source roots distinct when returning to the library', async () => {
await refreshPaperSpace()
const items = usePaperSpaceStore.getState().items
await openPaperSpaceItem(items[0])
await openPaperSpaceItem(items[0])
await openPaperSpaceItem(items[1])
expect(usePaperSpaceStore.getState().openReaderKeys).toEqual(items.map((item) => item.key))
await openPaperSpace('library')
expect(usePaperSpaceStore.getState().readerKey).toBeNull()
expect(usePaperSpaceStore.getState().openReaderKeys).toEqual(items.map((item) => item.key))
})

it('prunes deleted papers on refresh but preserves a reader whose source temporarily fails', async () => {
await refreshPaperSpace()
const items = usePaperSpaceStore.getState().items
await openPaperSpaceItem(items[0])
await openPaperSpaceItem(items[1])
list.mockImplementation(async ({ workspaceRoot }: { workspaceRoot: string }) => workspaceRoot === '/legacy'
? { ok: false, code: 'io', message: 'permission denied' } : listing([]))
await refreshPaperSpace()
const key = paperSpaceItemKey('/legacy', 'papers/same')
expect(usePaperSpaceStore.getState().openReaderKeys).toEqual([key])
expect(usePaperSpaceStore.getState().readerKey).toBe(key)
list.mockResolvedValue(listing([]))
await refreshPaperSpace()
expect(usePaperSpaceStore.getState()).toMatchObject({ readerKey: null, openReaderKeys: [] })
})
})
