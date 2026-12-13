import {
  cleanupAppIpcHandlerTestState,
  expectRendererModelCredentialsRedacted,
  getAppIpcElectronMock,
  handlers,
  registerOptions,
  resetAppIpcHandlerTestState,
  settings,
  settingsWithPlaintextModelCredentials,
  trustedWorkbenchFixture
} from './register-app-ipc-handlers.test-support'
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi
} from 'vitest'
import {
  mkdtempSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import {
  tmpdir
} from 'node:os'
import {
  join
} from 'node:path'
import {
  mergeKunRuntimeSettings,
  type AppSettingsV1
} from '../../shared/app-settings'
import {
  registerAppIpcHandlers
} from './register-app-ipc-handlers'

vi.mock('../main-window', () => ({
  trustedWorkbenchRendererUrl: () => 'http://127.0.0.1:5173/index.html'
}))


const electronMock = getAppIpcElectronMock()

describe('registerAppIpcHandlers settings and approvals', () => {
  beforeEach(resetAppIpcHandlerTestState)
  afterEach(cleanupAppIpcHandlerTestState)

  it('initializes and opens only the fixed settings configuration file', async () => {
    const loaded = settings()
    const store = { load: vi.fn(async () => loaded), save: vi.fn(async () => undefined) }
    const wb = trustedWorkbenchFixture()
    registerAppIpcHandlers(registerOptions({
      store: store as never,
      getMainWindow: wb.getMainWindow,
      resolveSettingsConfigPath: () => '/private/Kun/kun-settings.json'
    }))

    await expect(handlers.get('settings:open-config-file')?.(wb.trustedEvent)).resolves.toEqual({ ok: true })
    expect(store.save).toHaveBeenCalledWith(loaded)
    expect(electronMock.openPath).toHaveBeenCalledWith('/private/Kun/kun-settings.json')
  })

  it('reports failures while opening the settings configuration file', async () => {
    electronMock.openPath.mockResolvedValueOnce('No application can open this file')
    const store = { load: vi.fn(async () => settings()), save: vi.fn(async () => undefined) }
    const wb = trustedWorkbenchFixture()
    registerAppIpcHandlers(registerOptions({ store: store as never, getMainWindow: wb.getMainWindow }))

    await expect(handlers.get('settings:open-config-file')?.(wb.trustedEvent)).resolves.toEqual({
      ok: false,
      message: 'No application can open this file'
    })
  })

  it('rejects invalid settings patches at the handler boundary', async () => {
    const applySettingsPatch = vi.fn(async () => settings())
    const wb = trustedWorkbenchFixture()

    registerAppIpcHandlers(registerOptions({ applySettingsPatch, getMainWindow: wb.getMainWindow }))

    const handler = handlers.get('settings:set')
    expect(handler).toBeTypeOf('function')
    await expect(
      handler?.(wb.trustedEvent, { agents: { kun: { mysteryFlag: true } } })
    ).rejects.toThrow(/Invalid payload for settings:set/)
    expect(applySettingsPatch).not.toHaveBeenCalled()
  })

  it('passes the conversation visualization toggle through settings:set', async () => {
    const applySettingsPatch = vi.fn(async () => settings())
    const wb = trustedWorkbenchFixture()
    const payload = {
      agents: {
        kun: {
          lab: {
            conversationVisualization: { enabled: true }
          }
        }
      }
    }
    registerAppIpcHandlers(registerOptions({ applySettingsPatch, getMainWindow: wb.getMainWindow }))

    await expect(handlers.get('settings:set')?.(wb.trustedEvent, payload)).resolves.toEqual(settings())
    expect(applySettingsPatch).toHaveBeenCalledWith(payload)
  })

  it('includes the Zod path when settings:set rejects an empty primary model', async () => {
    const applySettingsPatch = vi.fn(async () => settings())
    const wb = trustedWorkbenchFixture()

    registerAppIpcHandlers(registerOptions({ applySettingsPatch, getMainWindow: wb.getMainWindow }))

    const handler = handlers.get('settings:set')
    await expect(
      handler?.(wb.trustedEvent, { agents: { kun: { model: '' } } })
    ).rejects.toThrow(/Invalid payload for settings:set: agents\.kun\.model: Too small/)
    expect(applySettingsPatch).not.toHaveBeenCalled()
  })

  it('redacts plaintext model credentials from settings:get without mutating the Main snapshot', async () => {
    const current = settingsWithPlaintextModelCredentials()
    const original = JSON.stringify(current)
    const mainFrame = { processId: 10, routingId: 20, url: 'http://127.0.0.1:5173/index.html' }
    const contents = { id: 7, mainFrame }
    registerAppIpcHandlers(registerOptions({
      store: { load: vi.fn(async () => current) } as never,
      getMainWindow: () => ({ isDestroyed: () => false, webContents: contents }) as never
    }))

    const result = await handlers.get('settings:get')?.({ sender: contents, senderFrame: mainFrame })

    expectRendererModelCredentialsRedacted(result)
    expect(JSON.stringify(current)).toBe(original)
  })

  it('redacts plaintext model credentials from both settings write responses', async () => {
    const persisted = settingsWithPlaintextModelCredentials()
    const original = JSON.stringify(persisted)
    const applySettingsPatch = vi.fn(async () => persisted)
    const saveSettingsPatch = vi.fn(async () => persisted)
    const wb = trustedWorkbenchFixture()
    registerAppIpcHandlers(registerOptions({ applySettingsPatch, saveSettingsPatch, getMainWindow: wb.getMainWindow }))

    const setResult = await handlers.get('settings:set')?.(wb.trustedEvent, { theme: 'dark' })
    const saveResult = await handlers.get('settings:save-silent')?.(wb.trustedEvent, { locale: 'zh' })

    expectRendererModelCredentialsRedacted(setResult)
    expectRendererModelCredentialsRedacted(saveResult)
    expect(applySettingsPatch).toHaveBeenCalledWith({ theme: 'dark' })
    expect(saveSettingsPatch).toHaveBeenCalledWith({ locale: 'zh' })
    expect(JSON.stringify(persisted)).toBe(original)
  })

  it('reveals only the requested provider credential to the trusted workbench', async () => {
    const projected = settingsWithPlaintextModelCredentials()
    const providerId = projected.provider.providers[0]!.id
    const stored: AppSettingsV1 = {
      ...projected,
      provider: {
        ...projected.provider,
        apiKey: '',
        providers: projected.provider.providers.map((provider) => ({
          ...provider,
          apiKey: ''
        }))
      }
    }
    const mainFrame = { processId: 10, routingId: 20, url: 'http://127.0.0.1:5173/index.html' }
    const contents = { id: 7, mainFrame }
    const mainWindow = { isDestroyed: () => false, webContents: contents }
    const trustedEvent = { sender: contents, senderFrame: mainFrame }
    const withRegistryCredentials = vi.fn(async () => projected)
    registerAppIpcHandlers(registerOptions({
      store: { load: vi.fn(async () => stored) } as never,
      getMainWindow: () => mainWindow as never,
      withRegistryCredentials
    }))

    await expect(handlers.get('model-provider:credential:reveal')?.(
      trustedEvent,
      { providerId }
    )).resolves.toEqual({ providerId, credential: 'provider-secret-0' })
    expect(withRegistryCredentials).toHaveBeenCalledOnce()
    expect(withRegistryCredentials).toHaveBeenCalledWith(stored, [providerId])
  })

  it('rejects untrusted provider credential reveal before loading protected settings', async () => {
    const mainFrame = { processId: 10, routingId: 20, url: 'http://127.0.0.1:5173/index.html' }
    const contents = { id: 7, mainFrame }
    const mainWindow = { isDestroyed: () => false, webContents: contents }
    const storeLoad = vi.fn(async () => settings())
    const withRegistryCredentials = vi.fn(async (value: AppSettingsV1) => value)
    registerAppIpcHandlers(registerOptions({
      store: { load: storeLoad } as never,
      getMainWindow: () => mainWindow as never,
      withRegistryCredentials
    }))

    await expect(handlers.get('model-provider:credential:reveal')?.(
      { sender: { id: 99 }, senderFrame: { processId: 90, routingId: 91, url: 'http://127.0.0.1:5173/index.html' } },
      { providerId: 'deepseek' }
    )).rejects.toThrow(/trusted workbench frame/)
    expect(storeLoad).not.toHaveBeenCalled()
    expect(withRegistryCredentials).not.toHaveBeenCalled()
  })

  it('requires trusted native confirmation before resetting unreadable credentials', async () => {
    const mainFrame = { processId: 10, routingId: 20, url: 'http://127.0.0.1:5173/index.html' }
    const contents = { id: 7, mainFrame }
    const mainWindow = { isDestroyed: () => false, webContents: contents }
    const resetUnreadableCredentials = vi.fn(async () => ({
      reset: true as const,
      backupPath: '/tmp/credential-recovery',
      movedItems: ['secret.key']
    }))
    registerAppIpcHandlers(registerOptions({
      getMainWindow: () => mainWindow as never,
      resetUnreadableCredentials
    }))
    const handler = handlers.get('credentials:reset-unreadable')

    await expect(handler?.({
      sender: { id: 99 },
      senderFrame: { processId: 90, routingId: 91, url: 'http://127.0.0.1:5173/index.html' }
    })).rejects.toThrow(/trusted workbench frame/)

    electronMock.showMessageBox.mockResolvedValueOnce({ response: 1 })
    await expect(handler?.({ sender: contents, senderFrame: mainFrame })).resolves.toEqual({ reset: false })
    expect(resetUnreadableCredentials).not.toHaveBeenCalled()

    electronMock.showMessageBox.mockResolvedValueOnce({ response: 0 })
    await expect(handler?.({ sender: contents, senderFrame: mainFrame })).resolves.toMatchObject({ reset: true })
    expect(resetUnreadableCredentials).toHaveBeenCalledOnce()
  })

  it('reports whether a workspace directory currently exists', async () => {
    const root = mkdtempSync(join(tmpdir(), 'kun-workspace-exists-'))
    const filePath = join(root, 'not-a-directory')
    writeFileSync(filePath, 'file', 'utf8')
    const wb = trustedWorkbenchFixture()
    registerAppIpcHandlers(registerOptions({ getMainWindow: wb.getMainWindow }))

    const handler = handlers.get('workspace:directory-exists')
    expect(handler).toBeTypeOf('function')
    await expect(handler?.(wb.trustedEvent, root)).resolves.toBe(true)
    await expect(handler?.(wb.trustedEvent, filePath)).resolves.toBe(false)
    await expect(handler?.(wb.trustedEvent, join(root, 'missing'))).resolves.toBe(false)
    await expect(handler?.(wb.untrustedEvent, root)).rejects.toThrow(/trusted workbench frame/)

    rmSync(root, { recursive: true, force: true })
  })

  it('passes valid settings patches through to applySettingsPatch', async () => {
    const applySettingsPatch = vi.fn(async () => settings())
    const wb = trustedWorkbenchFixture()

    registerAppIpcHandlers(registerOptions({ applySettingsPatch, getMainWindow: wb.getMainWindow }))

    const payload = {
      theme: 'dark' as const,
      agents: {
        kun: {
          port: 19000
        }
      }
    }
    const handler = handlers.get('settings:set')
    await expect(handler?.(wb.trustedEvent, payload)).resolves.toEqual(settings())
    expect(applySettingsPatch).toHaveBeenCalledWith(payload)
  })

  it('accepts ChatGPT subscription service tiers at the settings boundary', async () => {
    const applySettingsPatch = vi.fn(async () => settings())
    const wb = trustedWorkbenchFixture()
    registerAppIpcHandlers(registerOptions({ applySettingsPatch, getMainWindow: wb.getMainWindow }))
    const payload = {
      provider: {
        providers: [{
          id: 'codex',
          name: 'ChatGPT 订阅',
          modelProfiles: {
            'gpt-5.6-sol': {
              serviceTiers: ['priority' as const]
            }
          }
        }]
      }
    }

    await expect(handlers.get('settings:set')?.(wb.trustedEvent, payload)).resolves.toEqual(settings())
    expect(applySettingsPatch).toHaveBeenCalledWith(payload)
  })

  it('accepts strict multi-account provider source metadata with routing settings', async () => {
    const applySettingsPatch = vi.fn(async () => settings())
    const wb = trustedWorkbenchFixture()
    registerAppIpcHandlers(registerOptions({ applySettingsPatch, getMainWindow: wb.getMainWindow }))
    const payload = {
      provider: {
        providers: [{
          id: 'kimi-code-2',
          name: 'Kimi Code 2',
          presetSource: { presetId: 'kimi-code', mode: 'api' as const },
          models: ['kimi-for-coding']
        }],
        routePools: [{
          id: 'kimi-route', name: 'Kimi Route', modelId: 'kimi-auto', enabled: true, strategy: 'priority' as const,
          targets: [{ id: 'target-2', providerId: 'kimi-code-2', modelId: 'kimi-for-coding', enabled: true, weight: 1 }],
          failurePolicy: { failoverHttpStatusCodes: [429], failoverOnNetworkError: true, failoverOnTimeout: true, failoverOnAuthError: true },
          healthPolicy: { failureThreshold: 3, cooldownMs: 60_000, halfOpenMaxAttempts: 1 }
        }]
      }
    }

    await expect(handlers.get('settings:set')?.(wb.trustedEvent, payload)).resolves.toEqual(settings())
    expect(applySettingsPatch).toHaveBeenCalledWith(payload)
  })

  it('preserves project grants instead of accepting them through generic settings writes', async () => {
    const applySettingsPatch = vi.fn(async () => settings())
    const wb = trustedWorkbenchFixture()
    registerAppIpcHandlers(registerOptions({ applySettingsPatch, getMainWindow: wb.getMainWindow }))

    await handlers.get('settings:set')?.(wb.trustedEvent, {
      agents: {
        kun: {
          model: 'next-model',
          projectConfig: {
            grants: [{ workspaceRoot: '/workspace/forged', configDigest: 'a'.repeat(64) }]
          }
        }
      }
    })

    expect(applySettingsPatch).toHaveBeenCalledWith({
      agents: { kun: { model: 'next-model' } }
    })
  })

  it('does not persist renderer-requested full access without protected confirmation', async () => {
    const current = settings()
    current.agents.kun = mergeKunRuntimeSettings(current.agents.kun, {
      approvalPolicy: 'on-request',
      sandboxMode: 'workspace-write',
      approvalReviewer: 'user'
    })
    const mainFrame = { processId: 10, routingId: 20, url: 'http://127.0.0.1:5173/index.html' }
    const contents = { id: 7, mainFrame }
    const mainWindow = { isDestroyed: () => false, webContents: contents }
    const applySettingsPatch = vi.fn(async () => settings())
    const saveSettingsPatch = vi.fn(async () => settings())
    registerAppIpcHandlers(registerOptions({
      store: { load: vi.fn(async () => current) } as never,
      getMainWindow: () => mainWindow as never,
      applySettingsPatch,
      saveSettingsPatch
    }))
    const payload = {
      agents: {
        kun: {
          approvalPolicy: 'auto' as const,
          sandboxMode: 'danger-full-access' as const,
          approvalReviewer: 'user' as const
        }
      }
    }
    const trustedEvent = { sender: contents, senderFrame: mainFrame }

    await expect(handlers.get('settings:set')?.({
      sender: { id: 99 },
      senderFrame: { processId: 90, routingId: 91, url: 'http://127.0.0.1:5173/index.html' }
    }, payload)).rejects.toThrow(/trusted workbench frame/)
    expect(applySettingsPatch).not.toHaveBeenCalled()

    // A Direct DOM synthetic click can at most make the trusted renderer send
    // this request. Cancelling the Main-owned prompt leaves settings unchanged.
    electronMock.showProtectedDialog.mockResolvedValueOnce(false)
    await expect(handlers.get('settings:set')?.(trustedEvent, payload)).resolves.toEqual(current)
    expect(applySettingsPatch).not.toHaveBeenCalled()
    expect(electronMock.showProtectedDialog).toHaveBeenLastCalledWith(
      mainWindow,
      expect.objectContaining({
        description: expect.stringContaining(
          'Full access lets Kun access local files, run commands and use network tools'
        ),
        bodyLabel: 'Changes',
        body: 'Approval: Ask when approval is needed → Allow actions automatically\nAccess: Allow workspace changes → Full access to this computer'
      }),
      expect.any(Function)
    )

    electronMock.showProtectedDialog.mockResolvedValueOnce(true)
    await handlers.get('settings:set')?.(trustedEvent, payload)
    expect(applySettingsPatch).toHaveBeenCalledWith(payload)

    electronMock.showProtectedDialog.mockResolvedValueOnce(false)
    await handlers.get('settings:save-silent')?.(trustedEvent, payload)
    expect(saveSettingsPatch).not.toHaveBeenCalled()
  })

  it.each(['settings', 'sender', 'sender-after-read'] as const)('rejects a stale permissions confirmation: %s', async (changed) => {
    const current = settings()
    current.agents.kun = mergeKunRuntimeSettings(current.agents.kun, {
      approvalPolicy: 'on-request', sandboxMode: 'workspace-write', approvalReviewer: 'user'
    })
    const mainFrame = { processId: 10, routingId: 20, url: 'http://127.0.0.1:5173/index.html' }
    const contents = { id: 7, mainFrame }
    const parent = { isDestroyed: () => false, webContents: contents }
    const navigate = () => { contents.mainFrame = { ...mainFrame, processId: 11, routingId: 21 } }
    let confirmed = false
    const load = vi.fn(async () => {
      if (confirmed && changed === 'sender-after-read') navigate()
      return current
    })
    const applySettingsPatch = vi.fn(async () => current)
    registerAppIpcHandlers(registerOptions({ store: { load } as never, getMainWindow: () => parent as never, applySettingsPatch }))
    electronMock.showProtectedDialog.mockImplementationOnce(async () => {
      confirmed = true
      if (changed === 'settings') current.agents.kun.approvalReviewer = 'agent'
      if (changed === 'sender') navigate()
      return true
    })
    await expect(handlers.get('settings:set')?.({ sender: contents, senderFrame: mainFrame }, {
      agents: { kun: { approvalPolicy: 'auto', sandboxMode: 'danger-full-access', approvalReviewer: 'user' } }
    })).rejects.toThrow(changed === 'settings' ? 'settings changed' : 'no longer current')
    expect(applySettingsPatch).not.toHaveBeenCalled()
    expect(electronMock.showMessageBox).not.toHaveBeenCalled()
  })

  it('shows permission changes in Chinese with human-readable labels', async () => {
    const current = settings()
    current.locale = 'zh'
    current.theme = 'dark'
    current.agents.kun = mergeKunRuntimeSettings(current.agents.kun, { approvalPolicy: 'on-request', sandboxMode: 'workspace-write' })
    const frame = { processId: 10, routingId: 20, url: 'http://127.0.0.1:5173/index.html' }
    const contents = { id: 7, mainFrame: frame }
    const parent = { isDestroyed: () => false, webContents: contents }
    registerAppIpcHandlers(registerOptions({ store: { load: vi.fn(async () => current) } as never, getMainWindow: () => parent as never }))
    electronMock.showProtectedDialog.mockResolvedValueOnce(false)
    await handlers.get('settings:set')?.({ sender: contents, senderFrame: frame }, { agents: { kun: { sandboxMode: 'read-only' } } })
    expect(electronMock.showProtectedDialog).toHaveBeenCalledWith(parent, expect.objectContaining({
      title: '更改工具权限', language: 'zh', dark: true, bodyLabel: '本次变更',
      body: '访问范围：允许修改工作区 → 只读访问'
    }), expect.any(Function))
    expect(JSON.stringify(electronMock.showProtectedDialog.mock.calls)).not.toContain('Direct DOM')
  })

  it('shows reviewer and model-account changes without repeating unchanged permission fields', async () => {
    const current = settings()
    current.agents.kun.approvalReviewer = 'user'
    current.agents.kun.approvalReview = { mode: 'fixed', providerId: 'provider', model: 'model', accountId: 'old-account' }
    const frame = { processId: 10, routingId: 20, url: 'http://127.0.0.1:5173/index.html' }
    const contents = { id: 7, mainFrame: frame }, parent = { isDestroyed: () => false, webContents: contents }
    registerAppIpcHandlers(registerOptions({ store: { load: vi.fn(async () => current) } as never, getMainWindow: () => parent as never }))
    electronMock.showProtectedDialog.mockResolvedValueOnce(false)
    await handlers.get('settings:set')?.({ sender: contents, senderFrame: frame }, { agents: { kun: {
      approvalReviewer: 'agent', approvalReview: { mode: 'fixed', providerId: 'provider', model: 'model', accountId: 'new-account' }
    } } })
    expect(electronMock.showProtectedDialog).toHaveBeenCalledWith(parent, expect.objectContaining({
      bodyLabel: 'Changes', body: 'Reviewed by: You → Approval model\nReview model: provider (Account: old-account) / model → provider (Account: new-account) / model'
    }), expect.any(Function))
  })
})
