import type { BrowserWindow } from 'electron'
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DailyNoteFiles } from '../../../kun/src/adapters/file/daily-note-files'
import { AccountNotebook } from '../../../kun/src/adapters/file/account-notes/account-notebook'
import { parseDailyNoteTasks } from '../../../kun/src/contracts/daily-notes-markdown'
import { DAILY_NOTES_CHANNELS as channels, type DailyNotesApi } from '../../shared/daily-notes'
import { dailyNotesWorkbenchApi as workbench } from '../../preload/daily-notes-workbench-api'
import '../../preload/daily-notes'
import { registerDailyNotesIpc } from './window'

const harness = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  appEvents: new Map<string, () => void>(),
  directory: '',
  identity: 'guest:0:local',
  account: undefined as AccountNotebook | undefined,
  exposed: undefined as DailyNotesApi | undefined,
  noteWindow: undefined as unknown,
  sender: undefined as unknown,
  closeWatcher: vi.fn()
}))

vi.mock('node:fs', async importOriginal => ({
  ...await importOriginal<typeof import('node:fs')>(),
  watch: () => ({ on: vi.fn(), close: harness.closeWatcher })
}))
vi.mock('./account-sync', () => ({
  activeNotebook: () => harness.account,
  cloudStatus: vi.fn(),
  configureTodoSync: vi.fn(),
  ensureCloudAttachment: vi.fn(),
  notebookIdentity: () => harness.identity,
  notebookRecentlyVisible: () => false,
  onNotebookChange: () => vi.fn(),
  syncAccountNotes: async () => {},
  verifyNotebookScope: (scope?: string) => {
    if (scope !== undefined && scope !== harness.identity) throw new Error('ACCOUNT_CHANGED')
  }
}))
vi.mock('./shortcut', () => ({ setDailyNotesToggleHandler: vi.fn(), syncDailyNotesGlobalShortcut: vi.fn() }))
vi.mock('../main-paths', () => ({ resolveNamedPreloadPath: () => '/mock/preload' }))
vi.mock('electron', () => ({
  app: {
    getAppPath: () => harness.directory,
    getPath: () => harness.directory,
    on: vi.fn(),
    once: (name: string, fn: () => void) => harness.appEvents.set(name, fn),
    commandLine: { getSwitchValue: () => '' }
  },
  BrowserWindow: class {
    webContents = contents('')
    on = vi.fn()
    once = vi.fn()
    isDestroyed = () => false
    isMinimized = () => false
    isFocused = () => false
    show = vi.fn()
    focus = vi.fn()
    constructor() { harness.noteWindow = this }
    async loadURL(url: string) { this.webContents.mainFrame.url = url }
  },
  dialog: {},
  net: { fetch: vi.fn() },
  safeStorage: { isEncryptionAvailable: () => false },
  shell: { openExternal: vi.fn(async () => undefined) },
  ipcMain: { handle: (name: string, fn: (event: unknown, ...args: unknown[]) => unknown) => harness.handlers.set(name, fn), on: vi.fn() },
  nativeTheme: { shouldUseDarkColors: false },
  screen: { getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1600, height: 900 } }), on: vi.fn() },
  contextBridge: { exposeInMainWorld: (_key: string, api: DailyNotesApi) => { harness.exposed = api } },
  ipcRenderer: { invoke: async (channel: string, ...args: unknown[]) => harness.handlers.get(channel)!(harness.sender, ...args) }
}))

function contents(url: string) {
  return { mainFrame: { url }, setWindowOpenHandler: vi.fn(), on: vi.fn(), send: vi.fn(), isDestroyed: () => false }
}

const from = '2026-12-01'
const to = '2026-12-05'
const parentId = '11111111-1111-4111-8111-111111111111'
const childId = '22222222-2222-4222-8222-222222222222'
const attachmentId = '33333333-3333-4333-8333-333333333333'
const task = { line: 1, taskId: parentId }
const source = `# Project\n- [x] <!--kun:todo=${parentId}--> Ship\n  Note\n  <!--kun:attachment=${attachmentId}-->\n  - [ ] <!--kun:todo=${childId}--> Check\n- [ ] Keep here\n`
const destination = '- [ ] Already here\n'
const scope = 'guest:0:local'
const workbenchUrl = 'https://kun.test/index.html'
let owner: { webContents: ReturnType<typeof contents>; isDestroyed(): boolean; isFocused(): boolean; getBounds(): object }
let note: { webContents: ReturnType<typeof contents> }
let initialRevision: string
let files: DailyNoteFiles

function useSender(webContents: ReturnType<typeof contents>, senderFrame = webContents.mainFrame) {
  harness.sender = { sender: webContents, senderFrame }
}

beforeEach(async () => {
  harness.directory = await mkdtemp(join(tmpdir(), 'kun-note-move-'))
  harness.identity = scope
  harness.handlers.clear()
  harness.appEvents.clear()
  const dir = join(harness.directory, 'daily-notes')
  await mkdir(dir)
  await writeFile(join(dir, from + '.md'), source)
  await writeFile(join(dir, to + '.md'), destination)
  files = new DailyNoteFiles(dir)
  initialRevision = (await files.read(from)).revision
  owner = { webContents: contents(workbenchUrl), isDestroyed: () => false, isFocused: () => false, getBounds: () => ({}) }
  const open = registerDailyNotesIpc({
    getMainWindow: () => owner as unknown as BrowserWindow,
    getAppearance: () => ({ theme: 'system', locale: 'en' }),
    developmentUrl: workbenchUrl
  })
  await open()
  note = harness.noteWindow as typeof note
  useSender(owner.webContents)
})

afterEach(async () => {
  harness.appEvents.get('will-quit')?.()
  await harness.account?.store.close()
  harness.account = undefined
  await rm(harness.directory, { recursive: true, force: true })
})

describe('cross-day task move IPC', () => {
  it.each(['note', 'workbench'])('moves the subtree from the %s preload and notifies both surfaces of both days', async surface => {
    const api = surface === 'note' ? harness.exposed! : workbench
    if (surface === 'note') useSender(note.webContents)
    await expect(api.moveTask!(from, to, task, initialRevision, scope)).resolves.toBe(true)
    const sourceAfter = (await files.read(from)).markdown
    const destinationAfter = (await files.read(to)).markdown
    expect(sourceAfter).toBe('# Project\n- [ ] Keep here\n')
    expect(destinationAfter).toBe(destination + source.replace('- [ ] Keep here\n', ''))
    expect(parseDailyNoteTasks(destinationAfter).slice(1).map(t => [t.taskId, t.parentLine])).toEqual([
      [parentId, null], [childId, 2]
    ])
    await vi.waitFor(() => {
      const payloads = [from, to].map(day => ({ day, days: [to, from] }))
      for (const [send, channel] of [
        [note.webContents.send, channels.externalChange], [owner.webContents.send, channels.workbenchExternalChange]
      ] as const) {
        expect(send).toHaveBeenCalledTimes(2)
        for (const payload of payloads) expect(send).toHaveBeenCalledWith(channel, payload)
      }
    })
  })

  it('rejects a sender on the wrong channel, a subframe, and a non-workbench URL', async () => {
    await expect(harness.exposed!.moveTask!(from, to, task, initialRevision, scope)).rejects.toThrow('Untrusted daily notes window')
    useSender(note.webContents)
    await expect(workbench.moveTask!(from, to, task, initialRevision, scope)).rejects.toThrow('Untrusted workbench')
    useSender(owner.webContents, { url: workbenchUrl })
    await expect(workbench.moveTask!(from, to, task, initialRevision, scope)).rejects.toThrow('Untrusted workbench')
    owner.webContents.mainFrame.url += '?storageRelocation=1'
    useSender(owner.webContents)
    await expect(workbench.moveTask!(from, to, task, initialRevision, scope)).rejects.toThrow('Untrusted workbench')
    expect((await files.read(from)).markdown).toBe(source)
    expect((await files.read(to)).markdown).toBe(destination)
  })

  it('rejects stale scopes and stale task id/line pairs without writing either day', async () => {
    await expect(workbench.moveTask!(from, to, task, initialRevision)).rejects.toThrow('ACCOUNT_CHANGED')
    await expect(workbench.moveTask!(from, to, task, initialRevision, 'guest:9:local')).rejects.toThrow('ACCOUNT_CHANGED')
    await expect(workbench.moveTask!(from, to, { taskId: childId, line: 1 }, initialRevision, scope)).resolves.toBe(false)
    await expect(workbench.moveTask!(from, from, task, initialRevision, scope)).resolves.toBe(false)
    await expect(workbench.moveTask!(from, to, { line: -1 }, initialRevision, scope)).resolves.toBe(false)
    expect((await files.read(from)).markdown).toBe(source)
    expect((await files.read(to)).markdown).toBe(destination)
  })

  it('moves a legacy line after a queued destination save, preserving the new destination text', async () => {
    const prior = await files.read(to)
    const text = 'New text\n' + prior.markdown
    const saving = workbench.save(to, text, prior.revision, scope)
    const moving = workbench.moveTask!(from, to, { line: 5 }, initialRevision, scope)
    await expect(saving).resolves.toMatchObject({ status: 'saved' })
    await expect(moving).resolves.toBe(true)
    expect((await files.read(to)).markdown).toBe(text + '# Project\n- [ ] Keep here\n')
    expect((await files.read(from)).markdown).toBe(source.replace('- [ ] Keep here\n', ''))
    await vi.waitFor(() => expect(owner.webContents.send).toHaveBeenCalledWith(
      channels.workbenchExternalChange, expect.objectContaining({ day: from })
    ))
  })

  it('refuses an ID already present at the destination without touching either day', async () => {
    const collision = destination + `- [ ] <!--kun:todo=${childId}--> Existing ID\n`
    await files.save(to, collision, (await files.read(to)).revision)
    await expect(workbench.moveTask!(from, to, task, initialRevision, scope)).rejects.toThrow('Duplicate daily note task ID')
    expect((await files.read(from)).markdown).toBe(source)
    expect((await files.read(to)).markdown).toBe(collision)
    expect(owner.webContents.send).not.toHaveBeenCalled()
  })

  it('rejects a stale source revision after an already queued save', async () => {
    const changed = '# Added before move\n' + source
    const saving = workbench.save(from, changed, initialRevision, scope)
    const moving = workbench.moveTask!(from, to, { line: 1 }, initialRevision, scope)
    await expect(saving).resolves.toMatchObject({ status: 'saved' })
    await expect(moving).resolves.toBe(false)
    expect((await files.read(from)).markdown).toBe(changed)
    expect((await files.read(to)).markdown).toBe(destination)
    await vi.waitFor(() => expect(owner.webContents.send).toHaveBeenCalledWith(channels.workbenchExternalChange, expect.objectContaining({ day: from })))
    expect(owner.webContents.send).not.toHaveBeenCalledWith(channels.workbenchExternalChange, expect.objectContaining({ day: to }))
  })

  it.each(['identity', 'sender'])('rechecks the %s after waiting for the write lock', async changed => {
    let release!: () => void
    let held!: () => void
    const hold = new Promise<void>(resolve => { release = resolve })
    const acquired = new Promise<void>(resolve => { held = resolve })
    const lock = files.mutate(async () => { held(); await hold })
    await acquired
    const moving = workbench.moveTask!(from, to, task, initialRevision, scope)
    if (changed === 'identity') harness.identity = 'guest:1:local'
    else owner.webContents.mainFrame.url += '?storageRelocation=1'
    release()
    await expect(moving).rejects.toThrow(changed === 'identity' ? 'ACCOUNT_CHANGED' : 'Untrusted workbench')
    await lock
    expect((await files.read(from)).markdown).toBe(source)
    expect((await files.read(to)).markdown).toBe(destination)
  })

  it('rolls back the account edit if identity changes before SQLite commit', async () => {
    const book = new AccountNotebook(join(harness.directory, 'account'), parentId)
    harness.account = book
    harness.identity = parentId + ':1:account'
    await book.save(from, source, (await book.read(from)).revision)
    const before = await book.read(from)
    const pending = await book.store.transaction(s => s.queue.length)
    const revision = book.revision.bind(book)
    vi.spyOn(book, 'revision').mockImplementationOnce((day, markdown) => {
      queueMicrotask(() => { harness.identity = 'guest:2:local' })
      return revision(day, markdown)
    })

    await expect(workbench.moveTask!(from, to, task, before.revision, harness.identity)).rejects.toThrow('ACCOUNT_CHANGED')
    expect(await book.read(from)).toEqual(before)
    expect((await book.read(to)).markdown).toBe('')
    expect(await book.store.transaction(s => s.queue.length)).toBe(pending)
    expect(owner.webContents.send).not.toHaveBeenCalled()
  })

  it('moves an account subtree as one queued move intent with the original IDs', async () => {
    const book = new AccountNotebook(join(harness.directory, 'account'), parentId)
    harness.account = book
    harness.identity = parentId + ':1:account'
    await book.save(from, source, (await book.read(from)).revision)
    const accountRevision = (await book.read(from)).revision
    await expect(workbench.moveTask!(from, to, task, initialRevision, harness.identity)).resolves.toBe(false)
    await expect(workbench.moveTask!(from, to, task, accountRevision, harness.identity)).resolves.toBe(true)
    expect(parseDailyNoteTasks((await book.read(to)).markdown).map(t => t.taskId)).toEqual([parentId, childId])
    expect((await book.read(from)).markdown).not.toContain(parentId)
    expect((await files.read(from)).markdown).toBe(source)
    const operation = await book.store.transaction(s => s.queue.at(-1))
    expect(operation).toMatchObject({ intent: 'move', roots: [parentId], changes: [
      { taskId: parentId, patch: { day: to } }, { taskId: childId, patch: { day: to } }
    ] })
    await vi.waitFor(() => expect(owner.webContents.send).toHaveBeenCalledTimes(2))
  })

  it('moves a task between a dated page and the undated inbox pool over IPC', async () => {
    await expect(workbench.moveTask!(from, 'inbox', task, initialRevision, scope)).resolves.toBe(true)
    const inboxSnap = await files.read('inbox')
    expect(parseDailyNoteTasks(inboxSnap.markdown).map(t => t.taskId)).toEqual([parentId, childId])
    expect((await files.read(from)).markdown).not.toContain(parentId)

    const movedBack = parseDailyNoteTasks(inboxSnap.markdown)[0]!
    await expect(
      workbench.moveTask!('inbox', to, { line: movedBack.line, taskId: parentId }, inboxSnap.revision, scope)
    ).resolves.toBe(true)
    expect(parseDailyNoteTasks((await files.read(to)).markdown).map(t => t.taskId)).toContain(parentId)
    expect((await files.read('inbox')).markdown).not.toContain(parentId)
  })
})
