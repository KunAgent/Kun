import {
  fixture,
  getExtensionIpcElectronMock,
  resetExtensionIpcHandlerTestState
} from './register-extension-ipc-handlers.test-support'
import {
  ExtensionManifestSchema
} from '@kun/extension-api'
import {
  beforeEach,
  describe,
  expect,
  it,
  vi
} from 'vitest'

import { resolve } from 'node:path'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'

const protectedDialog = vi.hoisted(() => vi.fn())
vi.mock('../protected-room-dialog', () => ({ showProtectedRoomDialog: protectedDialog }))
const electronMock = getExtensionIpcElectronMock()

describe('extension IPC security bridge management', () => {
  beforeEach(resetExtensionIpcHandlerTestState)

  it('blocks DSH downloads outside the trusted workbench', async () => {
    const state = fixture()
    await expect(electronMock.handlers.get('extension:dsh-market')!(state.untrustedEvent, {})).rejects.toThrow(/trusted workbench/)
  })

  it('blocks Orca package operations outside the trusted workbench', async () => {
    const state = fixture()
    await expect(electronMock.handlers.get('extension:orca')!(state.untrustedEvent, { op: 'import' })).rejects.toThrow(/trusted workbench/)
  })

  it('connects a trusted Orca request to the picker, native consent, store, and workbench updates', async () => {
    const dir = await mkdtemp(resolve(tmpdir(), 'orca-ipc-'))
    const source = resolve(dir, 'fixture')
    electronMock.getPath.mockReturnValue(dir)
    const state = fixture()
    const invoke = (payload: unknown) => electronMock.handlers.get('extension:orca')!(state.trustedEvent, payload)
    try {
      await mkdir(source)
      await writeFile(resolve(source, 'orca-plugin.json'), JSON.stringify({
        manifestVersion: 2, id: 'demo', name: 'Test', version: '1.0.0', execution: 'data',
        engines: { orca: '>=1.4.248' }, contributes: { themes: [{ path: 'theme.json' }] }
      }))
      await writeFile(resolve(source, 'theme.json'), JSON.stringify({ base: 'dark', tokens: { '--background': '#123456' } }))
      electronMock.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [source] })
      protectedDialog.mockReset().mockResolvedValueOnce(false).mockResolvedValue(true)
      await expect(invoke({ op: 'import' })).resolves.toMatchObject({ cancelled: true, installed: [] })
      expect(protectedDialog.mock.calls[0][1]).toMatchObject({ variant: 'confirmation', artwork: 'theme', kind: 'package' })
      expect(electronMock.showMessageBox).not.toHaveBeenCalled()
      await expect(invoke({ op: 'import' })).resolves.toMatchObject({ installed: [{ id: 'local.demo', enabled: false }] })
      await expect(invoke({ op: 'enable', id: 'local.demo' })).resolves.toMatchObject({ installed: [{ enabled: true }] })
      expect(state.mainContents.send).toHaveBeenLastCalledWith('extension:orca-update', expect.objectContaining({
        theme: { app: { base: 'dark', tokens: { '--background': '#123456' } } }
      }))
      await expect(invoke({ op: 'uninstall', id: 'local.demo' })).resolves.toMatchObject({ installed: [] })
      expect(state.mainContents.send).toHaveBeenLastCalledWith('extension:orca-update', { status: [], theme: {} })
    } finally {
      state.registration.dispose()
      await rm(dir, { recursive: true, force: true })
    }
    expect(electronMock.handlers.has('extension:orca')).toBe(false)
  })

  it('binds provider install to one protected workspace approval and does not install on cancellation', async () => {
    const state = fixture()
    const workspaceRoot = resolve('workspace')
    const path = resolve('examples/extensions/streaming-model-provider')
    const request = { source: 'development', path, workspaceRoot }
    const install = electronMock.handlers.get('extension:install')!
    state.protectedActions.authorizeAndPerform.mockResolvedValueOnce(undefined)
    await expect(install(state.trustedEvent, request)).rejects.toThrow('The protected operation was cancelled.')
    expect(state.runtimeRequest).not.toHaveBeenCalled()
    state.protectedActions.authorizeAndPerform.mockClear()
    await install(state.trustedEvent, request)
    expect(state.protectedActions.authorizeAndPerform).toHaveBeenCalledTimes(1)
    expect(state.protectedActions.authorizeAndPerform).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceRoot, operationKind: 'extension.install' }),
      expect.objectContaining({ detail: expect.stringContaining('providers.register') }), expect.any(Function)
    )
    expect(JSON.parse(state.runtimeRequest.mock.calls[0]![2]!)).toMatchObject({
      source: 'development', enable: false, grantedPermissions: expect.arrayContaining(['providers.register']),
      providerReview: { workspaceRoot, extensionId: 'kun-examples.streaming-model-provider', expectedVersion: '0.1.0' }
    })
  })

  it('uses the current manifest instead of the empty untrusted grant, and applies only after approval', async () => {
    const state = fixture()
    const request = { extensionId: 'acme.demo', workspaceRoot: resolve('workspace') }
    const review = electronMock.handlers.get('extension:review-permissions')!
    const permissions = ['accounts.read', 'providers.register']
    state.descriptors.resolveForReview.mockResolvedValue({
      extensionVersion: '2.0.0', development: true, packageRoot: resolve('provider'), grantedPermissions: [],
      manifest: { permissions, contributes: { modelProviders: [{ id: 'demo' }] } }
    })
    state.protectedActions.authorizeAndPerform.mockResolvedValueOnce(undefined)
    expect(await review(state.trustedEvent, request)).toMatchObject({ ok: false, status: 403 })
    expect(state.runtimeRequest).not.toHaveBeenCalled()
    await review(state.trustedEvent, request)
    expect(state.runtimeRequest).toHaveBeenCalledWith('/v1/extensions/acme.demo/reload', 'POST', expect.any(String))
    expect(JSON.parse(state.runtimeRequest.mock.calls[0]![2]!)).toEqual({
      workspaceRoot: request.workspaceRoot, expectedVersion: '2.0.0', expectedPath: resolve('provider'), permissions
    })
    await expect(review(state.trustedEvent, { ...request, permissions: [] })).rejects.toThrow()
  })

  it('presents source, digest, signature, and high-risk contributions before installation', async () => {
    const state = fixture()
    const manifest = ExtensionManifestSchema.parse({
      manifestVersion: 1,
      apiVersion: '1.0.0',
      publisher: 'acme',
      name: 'example',
      version: '1.2.3',
      engines: { kun: '*' },
      main: 'dist/main.mjs',
      activationEvents: ['onStartup'],
      contributes: {
        hostContentScripts: [{
          id: 'direct-dom',
          matches: ['workbench:code'],
          scripts: ['dist/content.js']
        }]
      },
      permissions: ['hostDom'],
      stateSchemaVersion: 0
    })
    state.runtimeRequest.mockImplementation(async (path: string) => path === '/v1/extensions/inspect'
      ? {
          ok: true,
          status: 200,
          body: JSON.stringify({
            inspection: {
              id: 'acme.example',
              version: '1.2.3',
              archiveSha256: 'a'.repeat(64),
              signatureStatus: 'present-unverified',
              manifest
            }
          })
        }
      : { ok: true, status: 201, body: JSON.stringify({ extension: { id: 'acme.example' } }) })

    await electronMock.handlers.get('extension:install')!(state.trustedEvent, {
      source: 'archive',
      path: '/tmp/example.kunx'
    })

    expect(state.protectedActions.authorizeAndPerform).toHaveBeenCalledWith(
      expect.objectContaining({
        extensionId: 'acme.example',
        extensionVersion: '1.2.3',
        operationKind: 'extension.install'
      }),
      expect.objectContaining({
        detail: expect.stringMatching(/Local \.kunx archive[\s\S]*a{64}[\s\S]*not verified[\s\S]*Direct DOM/i)
      }),
      expect.any(Function)
    )
  })

  it('rejects extension management calls from a non-workbench sender', async () => {
    const state = fixture()
    await expect(
      electronMock.handlers.get('extension:list')!(state.untrustedEvent, undefined)
    ).rejects.toThrow(/trusted workbench frame/)
    expect(state.runtimeRequest).not.toHaveBeenCalled()
  })

  it('binds permission consent to the expected version and discloses the actual workspace delta', async () => {
    const state = fixture()
    state.descriptors.resolvePackage.mockResolvedValue({
      extensionId: 'acme.example',
      extensionVersion: '1.2.3',
      grantedPermissions: ['media.read'],
      workspaceTrusted: true
    })

    await electronMock.handlers.get('extension:set-permissions')!(state.trustedEvent, {
      extensionId: 'acme.example',
      expectedVersion: '1.2.3',
      permissions: ['workspace.write'],
      workspaceRoot: '/workspace'
    })

    expect(state.protectedActions.authorizeAndPerform).toHaveBeenCalledWith(
      expect.objectContaining({
        extensionId: 'acme.example',
        extensionVersion: '1.2.3',
        operationKind: 'extension.permissions',
        parameters: expect.objectContaining({ expectedVersion: '1.2.3' })
      }),
      expect.objectContaining({
        detail: expect.stringMatching(
          /Added broker permissions:[\s\S]*workspace\.write[\s\S]*Removed broker permissions:[\s\S]*media\.read[\s\S]*Workspace write permission/
        )
      }),
      expect.any(Function)
    )
    expect(state.runtimeRequest).toHaveBeenCalledWith(
      '/v1/extensions/acme.example/permissions',
      'PUT',
      JSON.stringify({
        workspaceRoot: '/workspace',
        permissions: ['workspace.write'],
        expectedVersion: '1.2.3'
      })
    )
  })

  it.each([
    ['global', '{}'],
    ['workspace', JSON.stringify({ workspaceRoot: '/workspace' })]
  ] as const)('applies reviewed permissions and enables the %s scope in one protected decision', async (
    enableAfterApply,
    expectedEnableBody
  ) => {
    const state = fixture()
    state.descriptors.resolvePackage.mockResolvedValue({
      extensionId: 'acme.example',
      extensionVersion: '1.2.3',
      grantedPermissions: [],
      workspaceTrusted: false
    })

    await electronMock.handlers.get('extension:set-permissions')!(state.trustedEvent, {
      extensionId: 'acme.example',
      expectedVersion: '1.2.3',
      permissions: ['ui.views', 'webview'],
      workspaceRoot: '/workspace',
      enableAfterApply
    })

    expect(state.protectedActions.authorizeAndPerform).toHaveBeenCalledWith(
      expect.objectContaining({
        operationKind: 'extension.permissions',
        parameters: {
          extensionId: 'acme.example',
          expectedVersion: '1.2.3',
          permissions: ['ui.views', 'webview'],
          workspaceRoot: '/workspace',
          enableAfterApply
        }
      }),
      expect.objectContaining({
        title: 'Review permissions and enable extension',
        detail: expect.stringMatching(/apply these permissions[\s\S]*Resulting broker permissions/i)
      }),
      expect.any(Function)
    )
    expect(state.runtimeRequest).toHaveBeenNthCalledWith(
      1,
      '/v1/extensions/acme.example/permissions',
      'PUT',
      JSON.stringify({
        workspaceRoot: '/workspace',
        permissions: ['ui.views', 'webview'],
        expectedVersion: '1.2.3'
      })
    )
    expect(state.runtimeRequest).toHaveBeenNthCalledWith(
      2,
      '/v1/extensions/acme.example/enable',
      'POST',
      expectedEnableBody
    )
  })

  it('does not change permissions or enable when the combined review is cancelled', async () => {
    const state = fixture()
    state.descriptors.resolvePackage.mockResolvedValue({
      extensionId: 'acme.example',
      extensionVersion: '1.2.3',
      grantedPermissions: [],
      workspaceTrusted: false
    })
    state.protectedActions.authorizeAndPerform.mockResolvedValueOnce(undefined)

    const result = await electronMock.handlers.get('extension:set-permissions')!(state.trustedEvent, {
      extensionId: 'acme.example',
      expectedVersion: '1.2.3',
      permissions: ['ui.views'],
      workspaceRoot: '/workspace',
      enableAfterApply: 'global'
    })

    expect(result).toMatchObject({ ok: false, status: 403 })
    expect(state.runtimeRequest).not.toHaveBeenCalled()
  })

  it('does not enable when the reviewed permission update fails', async () => {
    const state = fixture()
    state.descriptors.resolvePackage.mockResolvedValue({
      extensionId: 'acme.example',
      extensionVersion: '1.2.3',
      grantedPermissions: [],
      workspaceTrusted: false
    })
    state.runtimeRequest.mockResolvedValueOnce({
      ok: false,
      status: 409,
      body: JSON.stringify({ code: 'EXTENSION_VERSION_CONFLICT' })
    })

    const result = await electronMock.handlers.get('extension:set-permissions')!(state.trustedEvent, {
      extensionId: 'acme.example',
      expectedVersion: '1.2.3',
      permissions: ['ui.views'],
      workspaceRoot: '/workspace',
      enableAfterApply: 'workspace'
    })

    expect(result).toMatchObject({ ok: false, status: 409 })
    expect(state.runtimeRequest).toHaveBeenCalledTimes(1)
    expect(state.runtimeRequest).not.toHaveBeenCalledWith(
      '/v1/extensions/acme.example/enable',
      expect.anything(),
      expect.anything()
    )
  })

  it('omits an absent workspace from the protected enable binding', async () => {
    const state = fixture()
    state.descriptors.resolvePackage.mockResolvedValue({
      extensionId: 'acme.example',
      extensionVersion: '1.2.3',
      grantedPermissions: [],
      workspaceTrusted: true
    })

    await electronMock.handlers.get('extension:enable')!(state.trustedEvent, {
      extensionId: 'acme.example'
    })

    expect(state.protectedActions.authorizeAndPerform).toHaveBeenCalledWith(
      expect.objectContaining({
        operationKind: 'extension.enable',
        parameters: { extensionId: 'acme.example' }
      }),
      expect.any(Object),
      expect.any(Function)
    )
  })

  it('rejects a stale permission review before presenting native consent', async () => {
    const state = fixture()
    state.descriptors.resolvePackage.mockResolvedValue({
      extensionId: 'acme.example',
      extensionVersion: '2.0.0',
      grantedPermissions: [],
      workspaceTrusted: false
    })

    await expect(electronMock.handlers.get('extension:set-permissions')!(state.trustedEvent, {
      extensionId: 'acme.example',
      expectedVersion: '1.0.0',
      permissions: ['ui.views'],
      workspaceRoot: '/workspace'
    })).rejects.toThrow(/version changed/i)

    expect(state.protectedActions.authorizeAndPerform).not.toHaveBeenCalled()
    expect(state.runtimeRequest).not.toHaveBeenCalled()
  })

  it('treats an identical persisted workspace grant as an idempotent no-op', async () => {
    const state = fixture()
    state.descriptors.resolvePackage.mockResolvedValue({
      extensionId: 'acme.example',
      extensionVersion: '1.2.3',
      grantedPermissions: ['webview', 'ui.views'],
      workspaceTrusted: true
    })
    const view = state.viewSessions.create({
      sessionId: 'permission-noop-view',
      extensionId: 'acme.example',
      extensionVersion: '1.2.3',
      contributionId: 'issues',
      workspaceRoot: '/workspace',
      entryPath: 'dist/index.html',
      parentWebContentsId: 1
    })

    const result = await electronMock.handlers.get('extension:set-permissions')!(state.trustedEvent, {
      extensionId: 'acme.example',
      expectedVersion: '1.2.3',
      permissions: ['ui.views', 'webview'],
      workspaceRoot: '/workspace'
    })

    expect(result).toEqual({
      ok: true,
      status: 200,
      body: JSON.stringify({ unchanged: true })
    })
    expect(state.protectedActions.authorizeAndPerform).not.toHaveBeenCalled()
    expect(state.runtimeRequest).not.toHaveBeenCalled()
    expect(state.viewSessions.get(view.sessionId)).toMatchObject({ workspaceRoot: '/workspace' })
    expect(state.contentScripts.revokeExtension).not.toHaveBeenCalled()
  })

})
