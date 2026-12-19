import { EventEmitter } from 'node:events'
import type { MenuItemConstructorOptions, PopupOptions } from 'electron'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEV_PREVIEW_COOKIE_MENU_CHANNEL } from '../../shared/dev-preview-cookies'
import { NativeDialogCoordinator } from '../native-dialog-coordinator'
import { REMOTE_ALLOWED_INVOKE_CHANNELS } from '../remote/remote-allowlist'
import { registerDevPreviewCookieIpc } from './register'
import { browserProfiles, readCookieFile, readSelectedProfile } from './sources'
import { dialog, Menu, session, webContents } from 'electron'

vi.mock('electron', () => ({
  webContents: { fromId: vi.fn() }, session: { fromPartition: vi.fn() },
  Menu: { buildFromTemplate: vi.fn() },
  dialog: { showOpenDialog: vi.fn(), showMessageBox: vi.fn() }
}))
vi.mock('./sources', () => ({
  browserProfiles: vi.fn(), readCookieFile: vi.fn(), readSelectedProfile: vi.fn()
}))

const profile = { label: 'Test Browser · Default', candidate: { databasePath: 'PRIVATE_PATH' } }
const cookie = {
  domain: 'docs.example.test', name: 'PRIVATE_NAME', value: 'PRIVATE_VALUE',
  path: '/', sameSite: 'strict' as const, secure: true, httpOnly: true
}

function setup() {
  const senderFrame = { url: 'file:///test/index.html', processId: 1, routingId: 2, detached: false }
  const sender = { id: 42, mainFrame: senderFrame, isDestroyed: () => false, getZoomFactor: () => 1 }
  const win = {
    webContents: sender, isDestroyed: () => false, isVisible: () => true,
    isMinimized: () => false, isFocused: () => true, getContentSize: () => [580, 430]
  }
  const cookies = { get: vi.fn(async () => [cookie]), set: vi.fn(async () => {}), flushStore: vi.fn() }
  const guest = Object.assign(new EventEmitter(), {
    id: 8, hostWebContents: sender, session: { cookies }, getType: () => 'webview',
    getURL: () => 'https://docs.example.test/login?private=token', mainFrame: { detached: false },
    isDestroyed: () => false, isLoadingMainFrame: (): boolean => false, reloadIgnoringCache: vi.fn()
  })
  const event = { sender, senderFrame }
  const input = { guestWebContentsId: guest.id, origin: 'https://docs.example.test', x: 100, y: 60 }
  const handle = vi.fn()
  vi.mocked(webContents.fromId).mockReturnValue(guest as never)
  vi.mocked(session.fromPartition).mockReturnValue(guest.session as never)
  vi.mocked(browserProfiles).mockReturnValue([profile as never])
  vi.mocked(readSelectedProfile).mockResolvedValue([cookie])
  vi.mocked(readCookieFile).mockResolvedValue([cookie])
  registerDevPreviewCookieIpc({
    ipcMain: { handle }, getMainWindow: () => win as never,
    getTrustedRendererUrl: () => senderFrame.url, getLocale: () => 'en',
    nativeDialogs: new NativeDialogCoordinator()
  })
  expect(handle.mock.calls[0][0]).toBe(DEV_PREVIEW_COOKIE_MENU_CHANNEL)
  const invoke = (payload: unknown = input) => handle.mock.calls[0][1](event, payload)
  const select = (item?: string, before?: () => void) => {
    vi.mocked(Menu.buildFromTemplate).mockImplementation((template) => ({
      popup: (options: PopupOptions) => {
        const entries = template as MenuItemConstructorOptions[]
        expect(entries[0].label).toContain(input.origin.slice(8))
        expect(JSON.stringify(entries)).not.toContain('PRIVATE')
        before?.()
        if (item) entries.find(entry => entry.label?.startsWith(item))!.click!(null!, null!, null!)
        options.callback?.()
      }
    }) as never)
  }
  return { win, event, input, guest, cookies, invoke, select }
}

beforeEach(() => vi.resetAllMocks())

describe('native sidebar cookie menu', () => {
  it('exposes no remote, source-selection or arbitrary-path RPC and rejects the wrong owner', async () => {
    expect(REMOTE_ALLOWED_INVOKE_CHANNELS.has(DEV_PREVIEW_COOKIE_MENU_CHANNEL)).toBe(false)
    const { invoke, input, event } = setup()
    for (const key of ['path', 'source', 'cookies', 'action']) {
      await expect(invoke({ ...input, [key]: 'anything' })).resolves.toEqual({ status: 'failed' })
    }
    event.senderFrame = { ...event.senderFrame, routingId: 7 }
    await expect(invoke()).resolves.toEqual({ status: 'changed' })
    event.senderFrame = event.sender.mainFrame
    event.sender = { ...event.sender }
    await expect(invoke()).resolves.toEqual({ status: 'changed' })
    expect(browserProfiles).not.toHaveBeenCalled()
  })

  it('rejects mismatched origins, guest sessions, owners and loading documents before listing profiles', async () => {
    const { invoke, input, guest } = setup()
    await expect(invoke({ ...input, origin: 'https://example.test' })).resolves.toEqual({ status: 'changed' })
    guest.isLoadingMainFrame = () => true
    await expect(invoke()).resolves.toEqual({ status: 'changed' })
    guest.isLoadingMainFrame = () => false
    const owner = guest.hostWebContents
    guest.hostWebContents = { ...owner }
    await expect(invoke()).resolves.toEqual({ status: 'changed' })
    guest.hostWebContents = owner
    guest.session = { ...guest.session }
    await expect(invoke()).resolves.toEqual({ status: 'changed' })
    expect(browserProfiles).not.toHaveBeenCalled()
  })

  it('does not read or change cookies on menu dismissal or declined deletion', async () => {
    const { invoke, select, cookies } = setup()
    select()
    await expect(invoke()).resolves.toEqual({ status: 'cancelled' })
    select('Clear')
    vi.mocked(dialog.showMessageBox).mockResolvedValue({ response: 0, checkboxChecked: false })
    await expect(invoke()).resolves.toEqual({ status: 'cancelled' })
    expect(readSelectedProfile).not.toHaveBeenCalled()
    expect(cookies.get).not.toHaveBeenCalled()
  })

  it('accepts only the selected profile, returns counts and reloads the same guest once', async () => {
    const { invoke, select, guest, cookies } = setup()
    select(profile.label)
    await expect(invoke()).resolves.toEqual({ status: 'imported', count: 1 })
    expect(readSelectedProfile).toHaveBeenCalledWith(profile, expect.objectContaining({
      hostKeys: ['docs.example.test', '.docs.example.test', '.example.test']
    }))
    expect(cookies.set).toHaveBeenCalledOnce()
    expect(guest.reloadIgnoringCache).toHaveBeenCalledOnce()
    expect(guest.listenerCount('did-start-navigation')).toBe(0)
  })

  it('rejects navigation during the menu or during Keychain access without writing', async () => {
    const { invoke, select, guest, cookies } = setup()
    const navigate = () => guest.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
    select(profile.label, navigate)
    await expect(invoke()).resolves.toEqual({ status: 'changed' })
    expect(readSelectedProfile).not.toHaveBeenCalled()
    select(profile.label)
    vi.mocked(readSelectedProfile).mockImplementationOnce(async () => {
      navigate()
      return [cookie]
    })
    await expect(invoke()).resolves.toEqual({ status: 'changed' })
    expect(cookies.set).not.toHaveBeenCalled()
    expect(guest.reloadIgnoringCache).not.toHaveBeenCalled()
  })

  it('handles profile access errors without falling back or leaking details', async () => {
    const { invoke, select, guest } = setup()
    select(profile.label)
    vi.mocked(readSelectedProfile).mockResolvedValueOnce('locked').mockRejectedValueOnce(new Error('PRIVATE_PATH'))
    await expect(invoke()).resolves.toEqual({ status: 'locked' })
    await expect(invoke()).resolves.toEqual({ status: 'failed' })
    expect(readCookieFile).not.toHaveBeenCalled()
    expect(guest.reloadIgnoringCache).not.toHaveBeenCalled()
  })

  it('supports a native file selection and a separately confirmed site clear', async () => {
    const { invoke, select, guest } = setup()
    select('Import from')
    vi.mocked(dialog.showOpenDialog).mockResolvedValue({ canceled: false, filePaths: ['export.json'] })
    await expect(invoke()).resolves.toEqual({ status: 'imported', count: 1 })
    expect(readCookieFile).toHaveBeenCalledWith('export.json')
    select('Clear')
    vi.mocked(dialog.showMessageBox).mockResolvedValue({ response: 1, checkboxChecked: false })
    await expect(invoke()).resolves.toEqual({ status: 'cleared', count: 1 })
    expect(guest.reloadIgnoringCache).toHaveBeenCalledTimes(2)
  })
})
