import type { ModelDiscoveryResult } from '../../../kun/src/services/provider-model-descriptors'
import { ProviderConfigurationDeleteGuard } from './provider-configuration-delete-guard'
import { registerGatewayLaunchProfileIpc } from './register-gateway-launch-profile-ipc'
import { registerGatewayClientsIpc } from './register-gateway-clients-ipc'
import { registerAgentWiringIpc } from './register-agent-wiring-ipc'
import { showCoordinatedMessageBox } from '../native-message-box'
import { roomProtectedControls } from './room-protected-controls'
import { protectedApprovalControls } from './protected-approval-controls'
import { protectedExecutionSettings } from './protected-execution-settings'
import {
  app,
  clipboard,
  ipcMain,
  shell,
  type BrowserWindow,
  type IpcMainInvokeEvent
} from 'electron'
import {
  join
} from 'node:path'
import {
  type AppSettingsPatch,
  type AppSettingsV1
} from '../../shared/app-settings'
import type {
  CredentialRecoveryResetResult,
  ModelProviderCredentialRevealResult
} from '../../shared/kun-gui-api'
import {
  cursorSubscriptionDiscoveryPayloadSchema,
  modelProviderCredentialRevealPayloadSchema,
  runtimeRequestPayloadSchema,
  runtimeRequestCancelPayloadSchema,
  runtimeImageAttachmentUploadPayloadSchema,
  runtimeDocumentAttachmentUploadPayloadSchema,
  kunProtectedApprovalPayloadSchema,
  settingsPatchSchema
} from './app-ipc-schemas'
import {
  uploadRuntimeImageAttachment
} from '../services/runtime-image-attachment-service'
import {
  uploadRuntimeDocumentAttachment
} from '../services/runtime-document-attachment-service'
import {
  NativeDialogCoordinator
} from '../native-dialog-coordinator'
import {
  resolveModelProviderProxyUrl
} from '../../shared/app-settings'
import {
  claudeSubscriptionStatus,
  probeClaudeSubscription,
  runClaudeSubscriptionLogin
} from '../claude-subscription-auth'
import {
  fetchSdkModels, fetchSdkModelCatalog
} from '../claude-subscription-models'
import {
  agentSdkDownloadState,
  agentSdkStatus,
  resolveClaudeBinary,
  startAgentSdkInstall
} from '../agent-sdk-installer'
import {
  requestOfficialProviderCliInstall,
  requestOfficialProviderCliModels,
  requestOfficialProviderCliStatus,
  startOfficialProviderCliProgress
} from '../runtime-official-provider-cli'
import {
  discoverCursorSubscription
} from '../cursor-subscription-models'
import {
  geminiCliSubscriptionModels,
  geminiCliSubscriptionStatus
} from '../gemini-cli-subscription'
import type {
  RegisterAppIpcHandlersOptions
} from './app-ipc-handler-options'
import {
  assertTrustedWorkbenchSender,
  parseIpcPayload,
  withoutRendererPlaintextCredentials,
  withoutRendererProjectConfigGrants
} from './app-ipc-handler-utils'

export function registerAppSettingsIpcHandlers(options: RegisterAppIpcHandlersOptions): void {
  registerGatewayClientsIpc(options)
  registerGatewayLaunchProfileIpc(options)
  registerAgentWiringIpc(options)
  const {
    store,
    getMainWindow,
    applySettingsPatch,
    saveSettingsPatch,
    resetUnreadableCredentials,
    runtimeRequest,
    getRuntimeSettingsSyncStatus,
    restartRuntime,
    restartKunServe,
    resolveSettingsConfigPath,
    logError
  } = options
  const runtimeRequestControllers = new Map<string, {
    ownerId: number
    controller: AbortController
  }>()
  const observedRuntimeRequestOwners = new Set<number>()
  const runtimeRequestKey = (ownerId: number, requestId: string): string => `${ownerId}:${requestId}`
  const observeRuntimeRequestOwner = (owner: IpcMainInvokeEvent['sender']): void => {
    if (observedRuntimeRequestOwners.has(owner.id)) return
    observedRuntimeRequestOwners.add(owner.id)
    owner.once('destroyed', () => {
      observedRuntimeRequestOwners.delete(owner.id)
      for (const [key, pending] of runtimeRequestControllers) {
        if (pending.ownerId !== owner.id) continue
        pending.controller.abort()
        runtimeRequestControllers.delete(key)
      }
    })
  }
  const withRegistryCredentials = options.withRegistryCredentials ?? (async (settings) => settings)
  const handleTrusted = <TArgs extends unknown[], TResult>(
    channel: string,
    listener: (event: IpcMainInvokeEvent, ...args: TArgs) => Promise<TResult> | TResult
  ): void => {
    ipcMain.handle(channel, async (event, ...args) => {
      assertTrustedWorkbenchSender(event, getMainWindow)
      return listener(event, ...(args as TArgs))
    })
  }
  const nativeDialogs = options.nativeDialogs ?? new NativeDialogCoordinator()
  handleTrusted('settings:open-config-file', async () => {
    try {
      await store.save(await store.load())
      const message = await shell.openPath(resolveSettingsConfigPath())
      return message ? { ok: false as const, message } : { ok: true as const }
    } catch (error) {
      return { ok: false as const, message: error instanceof Error ? error.message : String(error) }
    }
  })
  const showMainWindowMessageBox = (
    parent: BrowserWindow,
    messageBoxOptions: Electron.MessageBoxOptions
  ): Promise<Electron.MessageBoxReturnValue> => showCoordinatedMessageBox(nativeDialogs, parent, messageBoxOptions)
  const applyProtectedSettingsPatch = protectedExecutionSettings(options, nativeDialogs)
  handleTrusted('settings:get', async () => {
    return withoutRendererPlaintextCredentials(await withRegistryCredentials(await store.load(), undefined, { refreshOAuth: false }))
  })
  handleTrusted(
    'model-provider:credential:reveal',
    async (_, payload: unknown): Promise<ModelProviderCredentialRevealResult> => {
      const { providerId } = parseIpcPayload(
        'model-provider:credential:reveal',
        modelProviderCredentialRevealPayloadSchema,
        payload
      )
      const stored = await store.load()
      if (!stored.provider.providers.some((provider) => provider.id === providerId)) {
        throw new Error(`Provider profile "${providerId}" is unavailable`)
      }
      const projected = await withRegistryCredentials(stored, [providerId])
      const credential = projected.provider.providers
        .find((provider) => provider.id === providerId)
        ?.apiKey.trim() ?? ''
      if (!credential) throw new Error('Protected provider credential is unavailable')
      return { providerId, credential }
    }
  )
  handleTrusted('credentials:reset-unreadable', async (): Promise<CredentialRecoveryResetResult> => {
    const parent = getMainWindow()
    if (!parent || parent.isDestroyed()) {
      throw new Error('Credential recovery window is unavailable.')
    }
    const confirmation = await showMainWindowMessageBox(parent, {
      type: 'warning',
      title: 'Reset encrypted credentials',
      message: 'Reset the credentials that Windows can no longer decrypt?',
      detail: [
        'Kun will back up the unreadable encrypted data before resetting it.',
        'Saved API keys and OAuth sessions must be entered or authorized again.',
        'Conversations, workspaces, and ordinary settings are not removed.'
      ].join('\n'),
      buttons: ['Back up and reset', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
      normalizeAccessKeys: true
    })
    if (confirmation.response !== 0) return { reset: false }
    return resetUnreadableCredentials()
  })
  // The Claude Code binary (~222MB) is NOT bundled — it's downloaded on demand
  // into userData/agent-sdk and resolved from there (or kun/node_modules in dev).
  const claudeSubKunDirs = (): string[] =>
    [
      app.isPackaged ? app.getAppPath().replace(/app\.asar$/, 'app.asar.unpacked') : app.getAppPath(),
      process.cwd()
    ].map((root) => join(root, 'kun'))
  const claudeSubBinary = (): string | undefined =>
    resolveClaudeBinary(app.getPath('userData'), claudeSubKunDirs())
  const resolveProtectedProviderCredential = async (
    explicitCredential: unknown,
    providerId: unknown,
    expectedKind: 'agent-sdk' | 'cursor-sdk'
  ): Promise<string | undefined> => {
    const explicit = typeof explicitCredential === 'string' ? explicitCredential.trim() : ''
    if (explicit) return explicit
    const id = typeof providerId === 'string' ? providerId.trim() : ''
    if (!id) return undefined
    const expectedProvider = (settings: AppSettingsV1) => {
      const provider = settings.provider.providers.find((candidate) => candidate.id === id)
      if (!provider) throw new Error(`Provider profile "${id}" is unavailable`)
      if (provider.kind !== expectedKind) {
        const kind = expectedKind === 'agent-sdk' ? 'an agent-sdk' : 'a cursor-sdk'
        throw new Error(`Provider profile "${id}" is not ${kind} provider`)
      }
      return provider
    }
    const storedSettings = await store.load()
    expectedProvider(storedSettings)
    const projectedSettings = await withRegistryCredentials(storedSettings, [id])
    return expectedProvider(projectedSettings).apiKey.trim() || undefined
  }
  // Claude Pro/Max subscription login. The official CLI owns browser OAuth and
  // platform credential storage; Kun observes only structured, redacted state.
  handleTrusted('claude-subscription:status', async () =>
    claudeSubscriptionStatus({ binaryPath: claudeSubBinary() })
  )
  handleTrusted('claude-subscription:sdk-status', async () => ({
    ...agentSdkStatus(app.getPath('userData'), claudeSubKunDirs()),
    download: agentSdkDownloadState()
  }))
  handleTrusted('claude-subscription:sdk-install', async () =>
    startAgentSdkInstall(
      {
        userDataDir: app.getPath('userData'),
        proxyUrl: resolveModelProviderProxyUrl(await store.load()),
        restartRuntime: restartKunServe
      },
      (state) => getMainWindow()?.webContents.send('claude-subscription:sdk-progress', state)
    )
  )
  handleTrusted('claude-subscription:login', async () =>
    runClaudeSubscriptionLogin({ binaryPath: claudeSubBinary() })
  )
  handleTrusted('claude-subscription:probe', async (_, token: unknown, providerId: unknown) =>
    probeClaudeSubscription({
      token: await resolveProtectedProviderCredential(token, providerId, 'agent-sdk'),
      binaryPath: claudeSubBinary()
    })
  )
  const savedNativeCatalog = async (token: unknown, providerId: unknown,
    kind: 'agent-sdk' | 'cursor-sdk'): Promise<ModelDiscoveryResult | undefined> => {
    if (typeof providerId !== 'string' || !providerId.trim() || typeof token === 'string' && token.trim()) return undefined
    // Validate the saved provider kind using the existing boundary (caller verified by handleTrusted).
    await resolveProtectedProviderCredential(token, providerId, kind)
    const response = await runtimeRequest(`/v1/model-connections/${encodeURIComponent(providerId)}/probe`, 'POST')
    const body = JSON.parse(response.body)
    if (!response.ok || !Array.isArray(body.models) || !body.modelProfiles) throw new Error(body.message || 'Kun native model discovery failed')
    return body as ModelDiscoveryResult
  }
  handleTrusted('claude-subscription:models', async (_, token: unknown, providerId: unknown) => {
    const saved = await savedNativeCatalog(token, providerId, 'agent-sdk')
    return saved ? saved.models : fetchSdkModels({
      token: await resolveProtectedProviderCredential(token, providerId, 'agent-sdk'),
      kunRoots: claudeSubKunDirs(), binaryPath: claudeSubBinary() })
  })
  handleTrusted('claude-subscription:model-catalog', async (_, token: unknown, providerId: unknown) => {
    const saved = await savedNativeCatalog(token, providerId, 'agent-sdk')
    return saved ? saved.models.map((id) => ({ id, ...saved.modelDetails?.[id], displayName: saved.modelProfiles[id]?.name, profile: saved.modelProfiles[id] }))
      : fetchSdkModelCatalog({ token: await resolveProtectedProviderCredential(token, providerId, 'agent-sdk'),
        kunRoots: claudeSubKunDirs(), binaryPath: claudeSubBinary() })
  })
  handleTrusted('gemini-subscription:cli-status', async () =>
    requestOfficialProviderCliStatus(runtimeRequest)
  )
  let stopOfficialProviderCliProgress: (() => void) | undefined
  handleTrusted('gemini-subscription:cli-install', async () => {
    const state = await requestOfficialProviderCliInstall(runtimeRequest)
    if (!stopOfficialProviderCliProgress) {
      stopOfficialProviderCliProgress = startOfficialProviderCliProgress(
        runtimeRequest,
        (progress) => getMainWindow()?.webContents.send('gemini-subscription:cli-progress', progress)
      )
    }
    return state
  })
  handleTrusted('gemini-subscription:models', async () =>
    requestOfficialProviderCliModels(runtimeRequest)
  )
  handleTrusted('gemini-cli-subscription:status', async () =>
    geminiCliSubscriptionStatus()
  )
  handleTrusted('gemini-cli-subscription:models', async (_, providerId: unknown) => {
    if (typeof providerId !== 'string' || !providerId.trim()) return geminiCliSubscriptionModels()
    const result = await runtimeRequest(`/v1/model-connections/${encodeURIComponent(providerId)}/probe`, 'POST')
    const payload = JSON.parse(result.body) as { models?: unknown; message?: string }
    if (!result.ok || !Array.isArray(payload.models)) throw new Error(payload.message || 'Gemini CLI model discovery failed')
    return payload.models.filter((model): model is string => typeof model === 'string')
  })
  handleTrusted('cursor-subscription:discover', async (_, payload: unknown) => {
    const { apiKey, providerId } = parseIpcPayload(
      'cursor-subscription:discover',
      cursorSubscriptionDiscoveryPayloadSchema,
      payload
    )
    const saved = await savedNativeCatalog(apiKey, providerId, 'cursor-sdk')
    if (saved) return { account: { apiKeyName: saved.account?.apiKeyName ?? 'Cursor', ...saved.account },
      models: saved.models.map((id) => ({ id, ...saved.modelDetails?.[id], displayName: saved.modelProfiles[id]?.name ?? id, profile: saved.modelProfiles[id] })) }
    const credential = await resolveProtectedProviderCredential(
      apiKey,
      providerId,
      'cursor-sdk'
    )
    if (!credential) throw new Error('Cursor subscription credential is unavailable')
    return discoverCursorSubscription({
      apiKey: credential,
      kunRoots: claudeSubKunDirs()
    })
  })
  handleTrusted('settings:set', async (event, partial: unknown) => {
    const persisted = await applyProtectedSettingsPatch(
      event,
      withoutRendererProjectConfigGrants(
        parseIpcPayload('settings:set', settingsPatchSchema, partial) as AppSettingsPatch
      ),
      applySettingsPatch
    )
    return withoutRendererPlaintextCredentials(await withRegistryCredentials(persisted, undefined, { refreshOAuth: false }))
  })
  handleTrusted('settings:save-silent', async (event, partial: unknown) => {
    const persisted = await applyProtectedSettingsPatch(
      event,
      withoutRendererProjectConfigGrants(
        parseIpcPayload('settings:save-silent', settingsPatchSchema, partial) as AppSettingsPatch
      ),
      saveSettingsPatch
    )
    return withoutRendererPlaintextCredentials(await withRegistryCredentials(persisted, undefined, { refreshOAuth: false }))
  })

  const providerDeleteGuard = new ProviderConfigurationDeleteGuard()
  handleTrusted('runtime:request', async (event, payload: unknown) => {
    options.assertRendererRuntimeReady()
    const request = parseIpcPayload('runtime:request', runtimeRequestPayloadSchema, payload)
    if (!request.requestId) {
      return providerDeleteGuard.run(request, () => store.load(), () => runtimeRequest(request.path, request.method, request.body, undefined, {
        priority: request.priority
      }))
    }
    observeRuntimeRequestOwner(event.sender)
    const key = runtimeRequestKey(event.sender.id, request.requestId)
    runtimeRequestControllers.get(key)?.controller.abort()
    const controller = new AbortController()
    runtimeRequestControllers.set(key, { ownerId: event.sender.id, controller })
    try {
      return await providerDeleteGuard.run(request, () => store.load(), () => runtimeRequest(request.path, request.method, request.body, undefined, {
        signal: controller.signal,
        priority: request.priority
      }))
    } finally {
      if (runtimeRequestControllers.get(key)?.controller === controller) {
        runtimeRequestControllers.delete(key)
      }
    }
  })

  handleTrusted('runtime:request:cancel', async (event, payload: unknown) => {
    const request = parseIpcPayload(
      'runtime:request:cancel',
      runtimeRequestCancelPayloadSchema,
      payload
    )
    const key = runtimeRequestKey(event.sender.id, request.requestId)
    const pending = runtimeRequestControllers.get(key)
    if (!pending) return false
    pending.controller.abort()
    runtimeRequestControllers.delete(key)
    return true
  })

  handleTrusted('gateway:credential', async (_, action: unknown) => {
    options.assertRendererRuntimeReady()
    if (!['status', 'ensure', 'copy', 'rotate', 'revoke'].includes(String(action))) {
      throw new Error('gateway:credential received an invalid action')
    }
    const paths = {
      status: ['/v1/model-gateway/credential/status', 'GET'],
      ensure: ['/v1/model-gateway/credential/ensure', 'POST'],
      copy: ['/v1/model-gateway/credential/reveal', 'POST'],
      rotate: ['/v1/model-gateway/credential/rotate', 'POST'],
      revoke: ['/v1/model-gateway/credential', 'DELETE']
    } as const
    const [path, method] = paths[action as keyof typeof paths]
    const response = await runtimeRequest(path, method)
    const parsed = JSON.parse(response.body) as {
      key?: string
      credential?: { configured?: boolean; createdAt?: string; rotatedAt?: string }
    }
    if (action === 'copy') {
      if (!response.ok || typeof parsed.key !== 'string') {
        return { ok: false, status: response.status, credential: { configured: false } }
      }
      await clipboard.writeText(parsed.key)
      return { ok: true, status: response.status, copied: true, credential: { configured: true } }
    }
    const credential = parsed.credential ?? { configured: false }
    return {
      ok: response.ok,
      status: response.status,
      credential: {
        configured: credential.configured === true,
        ...(credential.createdAt ? { createdAt: credential.createdAt } : {}),
        ...(credential.rotatedAt ? { rotatedAt: credential.rotatedAt } : {})
      }
    }
  })

  handleTrusted('runtime:attachment:upload-image', async (_, payload: unknown) => {
    options.assertRendererRuntimeReady()
    const request = parseIpcPayload(
      'runtime:attachment:upload-image',
      runtimeImageAttachmentUploadPayloadSchema,
      payload
    )
    return uploadRuntimeImageAttachment(request, { runtimeRequest })
  })

  handleTrusted('runtime:attachment:upload-document', async (_, payload: unknown) => {
    options.assertRendererRuntimeReady()
    const request = parseIpcPayload(
      'runtime:attachment:upload-document',
      runtimeDocumentAttachmentUploadPayloadSchema,
      payload
    )
    return uploadRuntimeDocumentAttachment(request, { runtimeRequest })
  })

  const decideRoomApproval = roomProtectedControls(options, nativeDialogs)
  const decideApproval = protectedApprovalControls(options)
  handleTrusted('approval:decide', async (event, payload: unknown) => {
    options.assertRendererRuntimeReady()
    const request = parseIpcPayload('approval:decide', kunProtectedApprovalPayloadSchema, payload)
    if (request.source === 'policy' && request.decision === 'allow') throw new Error('Policy allow decisions are Runtime-owned.')
    if (request.presentation === 'room') return decideRoomApproval(event, request)
    return decideApproval(event, request)
  })

  handleTrusted('runtime:restart', async () => {
    options.assertRendererRuntimeReady()
    return restartRuntime()
  })
  handleTrusted('runtime:restart-serve', async (): Promise<{ accepted: boolean; error?: string }> => {
    options.assertRendererRuntimeReady()
    const parent = getMainWindow()
    if (!parent || parent.isDestroyed()) throw new Error('Kun restart window is unavailable.')
    const chinese = app.getLocale?.().toLowerCase().startsWith('zh') === true
    const confirmation = await showMainWindowMessageBox(parent, {
      type: 'warning',
      title: chinese ? '重启桌面 Runtime' : 'Restart desktop Runtime',
      message: chinese
        ? '停止并重新启动当前桌面应用拥有的 Runtime？'
        : 'Stop and restart the Runtime owned by this desktop app?',
      detail: chinese
        ? [
            '只会重启当前桌面应用拥有的 Kun Runtime；不会扫描或停止 TUI、其他数据目录的 Runtime 或 Kun Service Manager。',
            '运行中的 Agent 任务、工具调用、后台任务和待审批操作可能中断。已经开始的工作区修改会原样保留，可能处于未完成状态。',
            '已保存的会话和对话记录、记忆、归档、设置、日志及工作区文件不会被删除。'
          ].join('\n\n')
        : [
            'Only the Kun Runtime owned by this desktop app will restart. TUI processes, Runtimes for other data directories, and Kun Service Manager will not be scanned or stopped.',
            'Running Agent tasks, tool calls, background work, and pending approvals may be interrupted. Workspace changes already in progress will remain and may be incomplete.',
            'Saved sessions and conversations, memory, archives, settings, logs, and workspace files will not be deleted.'
          ].join('\n\n'),
      buttons: chinese ? ['重启桌面 Runtime', '取消'] : ['Restart desktop Runtime', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
      normalizeAccessKeys: true
    })
    if (confirmation.response !== 0) return { accepted: false }
    try {
      await restartKunServe()
      return { accepted: true }
    } catch (error) {
      logError('runtime-restart-serve', 'Failed to restart the GUI-owned Kun Runtime', {
        message: error instanceof Error ? error.message : String(error)
      })
      await showMainWindowMessageBox(parent, {
        type: 'error',
        title: chinese ? 'Kun 重启失败' : 'Kun restart failed',
        message: chinese
          ? '桌面 Runtime 未能完成重启。'
          : 'The desktop Runtime could not finish restarting.',
        detail: chinese
          ? '原桌面 Runtime 可能已经停止。已保存的数据未被删除；请查看日志后重试。'
          : 'The previous desktop Runtime may already have stopped. Saved data was not deleted; check the logs and retry.',
        buttons: [chinese ? '知道了' : 'OK'],
        defaultId: 0,
        cancelId: 0,
        noLink: true
      })
      return {
        accepted: true,
        error: chinese ? '重启失败，请查看日志后重试。' : 'Restart failed. Check the logs and retry.'
      }
    }
  })
  ipcMain.handle('runtime:settings-sync-status:get', (event) => {
    assertTrustedWorkbenchSender(event, getMainWindow)
    return getRuntimeSettingsSyncStatus()
  })

}
