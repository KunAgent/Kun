import { scheduleTasksBulkInputSchema, type ScheduleTasksBulkResult } from '../../shared/schedule-task-bulk'
import { captureDesktopAnalytics } from '../product-analytics/report'
import {
  ipcMain,
  shell,
  type IpcMainInvokeEvent
} from 'electron'
import {
  resolve
} from 'node:path'
import {
  z
} from 'zod'
import {
  type ClawTaskFromTextResult,
  type ClawRuntimeStatus,
  type DaemonActionResult,
  type DaemonLogPage,
  type DaemonRuntimeStatus,
  type ScheduleRunResult,
  type ScheduleRuntimeStatus,
  type ScheduleTaskCreateInput,
  type ScheduleTaskDeleteResult,
  type ScheduleTaskMutationResult,
  type ScheduleTaskUpdateInput,
  type ScheduleTaskFromTextResult,
  resolveProviderProxyUrl,
  type WorkflowCodeCheckResult,
  type WorkflowNodeTestResult,
  type WorkflowRunResult,
  type WorkflowRuntimeStatus
} from '../../shared/app-settings'
import {
  composerPredictionCancelPayloadSchema,
  composerPredictionPayloadSchema,
  clawMirrorPayloadSchema,
  clawImInstallPollPayloadSchema,
  clawImTelegramTokenPayloadSchema,
  clawTaskFromTextPayloadSchema,
  modelsDevCatalogPayloadSchema,
  providerProbePayloadSchema,
  promptOptimizationCancelPayloadSchema,
  promptOptimizationPayloadSchema,
  scheduleTaskCreatePayloadSchema,
  scheduleTaskUpdatePayloadSchema,
  scheduleTaskFromTextPayloadSchema,
  streamIdSchema,
  daemonLogsPayloadSchema,
  workflowRunNodePayloadSchema,
  workflowTestNodePayloadSchema,
  workflowResolveApprovalPayloadSchema,
  workflowCodeCheckPayloadSchema
} from './app-ipc-schemas'
import {
  probeModelProvider
} from '../provider-connection'
import {
  importExternalProvider,
  scanExternalProviders,
  withRegistryCredentials as withRegistryCredentialFingerprints
} from '../provider-external-import'
import {
  commitProviderImportLink,
  stageProviderImportLink
} from '../provider-import-link'
import {
  importProviderIcon,
  providerIconDataUrl,
  pruneProviderIcons
} from '../provider-icons'
import { getModelProviderSettings } from '../../shared/app-settings'
import type { ModelProviderProfileV1 } from '../../shared/app-settings'
import {
  requestRuntimeProviderQuotas
} from '../runtime-provider-quota'
import { ProviderQuotaTargetIdSchema } from '../../../kun/src/contracts/provider-quota.js'
import { observeProviderQuotasForReminders } from '../services/provider-quota-reminder-service'
import {
  verifyTelegramBotToken
} from '../telegram-runtime'
import {
  startCodexDeviceAuth,
  pollCodexDeviceAuth,
  startCodexBrowserAuth
} from '../codex-auth'
import {
  startGrokBrowserAuth,
  submitGrokBrowserAuthCode,
  cancelGrokBrowserAuth
} from '../grok-auth'
import { fetchWithOptionalProxy } from '../proxy-fetch'
import {
  checkWorkflowCode
} from '../workflow-runtime'
import {
  cancelPromptOptimization,
  optimizePrompt
} from '../services/prompt-optimization-service'
import { cancelObservation, observeLesson } from '../services/learning-observer-service'
import { cancelComposerPrediction, predictComposerMessage } from '../services/composer-prediction-service'
import { cancelChatTranslation, translateChat } from '../services/chat-translation-service'
import { CHAT_TRANSLATION_MAX_CHARS } from '../../shared/chat-translation'
import type { RegisterAppIpcHandlersOptions } from './app-ipc-handler-options'
import { assertTrustedWorkbenchSender, parseIpcPayload } from './app-ipc-handler-utils'

export function registerAppRuntimeIpcHandlers(options: RegisterAppIpcHandlersOptions): void {
  const {
    store,
    getMainWindow,
    runtimeRequest,
    fetchUpstreamModels,
    getClawRuntime,
    getScheduleRuntime,
    getDaemonRuntime,
    getWorkflowRuntime,
    startFeishuInstallQrcode,
    pollFeishuInstall,
    startWeixinInstallQrcode,
    pollWeixinInstall
  } = options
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
  const scheduleRuntime = getScheduleRuntime()
  if (typeof scheduleRuntime?.subscribeStatus === 'function') {
    scheduleRuntime.subscribeStatus((status) => {
      const window = getMainWindow()
      if (!window || window.isDestroyed() || window.webContents.isDestroyed()) return
      window.webContents.send('schedule:status-changed', status)
    })
  }
  const authProxySelectionSchema = z.object({
    providerId: z.string().trim().min(1),
    useProxy: z.boolean()
  }).strict()
  const resolveAuthProxyUrl = async (payload: unknown): Promise<string> => {
    const selection = parseIpcPayload('provider:auth-proxy', authProxySelectionSchema, payload)
    return resolveProviderProxyUrl(await store.load(), {
      id: selection.providerId,
      kind: 'http',
      useProxy: selection.useProxy
    })
  }
  handleTrusted('upstream:models', async () => fetchUpstreamModels())

  handleTrusted('provider:probe', async (event, payload: unknown) => {
    const report = captureDesktopAnalytics(event)
    const request = parseIpcPayload('provider:probe', providerProbePayloadSchema, payload)
    const started = Date.now()
    const result = await probeModelProvider(request, await store.load())
    report({ name: 'provider_check_finished', properties: {
      status: result.ok ? 'completed' : 'failed', durationMs: Math.min(86_400_000, Date.now() - started)
    } })
    return result
  })

  // Protocol detection for the custom-provider flow is a Kun route; forward
  // the draft verbatim (the optional credential is user input, not a stored
  // key) and return the sanitized JSON result.
  const detectProtocolPayloadSchema = z.object({
    baseUrl: z.string().url().max(2_048),
    credential: z.string().max(64 * 1024).optional(),
    customHeaders: z.record(z.string().min(1).max(128), z.string().max(8 * 1024)).optional(),
    verifyModel: z.string().min(1).max(512).optional(),
    useProxy: z.boolean().optional()
  }).strict()
  handleTrusted('provider:detect-protocol', async (_, payload: unknown) => {
    const request = parseIpcPayload('provider:detect-protocol', detectProtocolPayloadSchema, payload)
    const response = await runtimeRequest(
      '/v1/model-connections/detect-protocol',
      'POST',
      JSON.stringify(request)
    )
    let body: unknown
    try {
      body = JSON.parse(response.body)
    } catch {
      throw new Error('Kun returned malformed protocol detection data.')
    }
    if (!response.ok) {
      const message = body && typeof body === 'object' && !Array.isArray(body)
        ? ((body as Record<string, unknown>).message ?? (body as Record<string, unknown>).error)
        : undefined
      throw new Error(
        typeof message === 'string' && message.trim()
          ? message
          : `Kun protocol detection failed (HTTP ${response.status}).`
      )
    }
    return body
  })

  const quotaListPayloadSchema = z.union([
    z.object({ forceRefresh: z.boolean().optional(), providerId: ProviderQuotaTargetIdSchema.optional() }).strict(),
    z.object({ cachedOnly: z.literal(true) }).strict()
  ]).optional()
  handleTrusted('provider:quota:list', async (_, payload: unknown) => {
    options.assertRendererRuntimeReady()
    const request = parseIpcPayload('provider:quota:list', quotaListPayloadSchema, payload)
    if (request && 'cachedOnly' in request) return requestRuntimeProviderQuotas(runtimeRequest, false, undefined, true)
    const result = await requestRuntimeProviderQuotas(runtimeRequest, request?.forceRefresh === true, request?.providerId)
    // Only complete snapshots can schedule global allowance reminders.
    if (request?.providerId === undefined) observeProviderQuotasForReminders(result)
    return result
  })

  handleTrusted('provider:models-dev-catalog', async (_, payload: unknown) => {
    const request = parseIpcPayload(
      'provider:models-dev-catalog',
      modelsDevCatalogPayloadSchema,
      payload
    )
    const profile = getModelProviderSettings(await store.load()).providers.find((profile) => profile.id === request.providerId)
    const response = await runtimeRequest('/v1/model-catalog/public', 'POST', JSON.stringify({ ...request,
      ...(profile?.catalogSources?.length ? { catalogSources: profile.catalogSources.slice(0, 8) } : {}) }))
    if (!response.ok) throw new Error(`Kun catalog request failed (HTTP ${response.status}).`)
    return JSON.parse(response.body)
  })

  const externalImportPayloadSchema = z.object({
    source: z.enum(['cc-switch', 'claude-code', 'codex', 'opencode']),
    ref: z.string().min(1).max(512),
    name: z.string().trim().max(80).optional()
  }).strict()

  // Read-only scan of other tools' config. Credentials never leave the main
  // process: results carry hasKey/masked hints, and the commit step re-reads
  // the source file itself.
  handleTrusted('provider:external-scan', async () => {
    const settings = await store.load()
    return withRegistryCredentialFingerprints(runtimeRequest, (credentialFingerprints) =>
      scanExternalProviders(settings, { credentialFingerprints }))
  })

  const appendProviderProfile = async (profile: ModelProviderProfileV1): Promise<void> => {
    await store.update((current) => {
      const providerSettings = getModelProviderSettings(current)
      return {
        ...current,
        provider: {
          ...providerSettings,
          providers: [...providerSettings.providers, profile]
        }
      }
    })
  }

  handleTrusted('provider:external-import', async (_, payload: unknown) => {
    const request = parseIpcPayload(
      'provider:external-import',
      externalImportPayloadSchema,
      payload
    )
    const result = importExternalProvider(await store.load(), request)
    if (!result.ok) return { ok: false, message: result.message }
    await appendProviderProfile(result.profile)
    return { ok: true, providerId: result.providerId }
  })

  // kun://import paste fallback. The staged key stays main-side; the renderer
  // only sees the sanitized draft + token until it commits.
  handleTrusted('provider:import-link:stage', async (_, payload: unknown) => {
    const request = parseIpcPayload(
      'provider:import-link:stage',
      z.object({ link: z.string().min(8).max(8192) }).strict(),
      payload
    )
    return stageProviderImportLink(request.link)
  })

  handleTrusted('provider:import-link:commit', async (_, payload: unknown) => {
    const request = parseIpcPayload(
      'provider:import-link:commit',
      z.object({ token: z.string().min(1).max(64) }).strict(),
      payload
    )
    const result = commitProviderImportLink(request.token, await store.load())
    if (!result.ok) return { ok: false, message: result.message }
    if (!result.unchanged) await appendProviderProfile(result.profile)
    return { ok: true, providerId: result.profile.id, ...(result.unchanged ? { unchanged: true } : {}) }
  })

  handleTrusted('provider:icon:import', async (_, payload: unknown) => {
    const request = parseIpcPayload(
      'provider:icon:import',
      z.object({
        mime: z.string().min(1).max(64),
        dataBase64: z.string().min(1).max(1_500_000)
      }).strict(),
      payload
    )
    const result = await importProviderIcon(request)
    if (result.ok) void pruneProviderIcons(await store.load()).catch(() => undefined)
    return result
  })

  handleTrusted('provider:icon:data', async (_, payload: unknown) => {
    const request = parseIpcPayload(
      'provider:icon:data',
      z.object({ iconId: z.string().min(1).max(128) }).strict(),
      payload
    )
    return { dataUrl: await providerIconDataUrl(request.iconId) }
  })

  handleTrusted('learning:observe', (event, payload: unknown) =>
    observeLesson(event.sender.id, payload, () => store.load()))
  handleTrusted('learning:cancel', (event, payload: unknown) => {
    if (typeof payload === 'string') cancelObservation(event.sender.id, payload)
  })

  handleTrusted('composer:predict', (event, payload: unknown) => {
    const request = composerPredictionPayloadSchema.safeParse(payload)
    if (!request.success) return { suggestion: null }
    return predictComposerMessage(event.sender.id, request.data, () => store.load(), {
      log: { info: options.logInfo, error: options.logError }
    })
  })
  handleTrusted('composer:predict-cancel', (event, payload: unknown) => {
    const { requestId } = parseIpcPayload('composer:predict-cancel', composerPredictionCancelPayloadSchema, payload)
    cancelComposerPrediction(event.sender.id, requestId)
  })

  const translationId = z.object({ requestId: z.string().trim().min(1).max(128) }).strict()
  const translationPayload = translationId.extend({
    expectedRoute: z.string().min(1).max(2048),
    target: z.enum(['zh', 'en']),
    kind: z.enum(['draft', 'polish', 'selection', 'paragraph']),
    text: z.string().min(1).max(CHAT_TRANSLATION_MAX_CHARS),
    context: z.string().max(600).optional()
  })
  handleTrusted('chat:translate', (event, payload: unknown) => {
    const request = parseIpcPayload('chat:translate', translationPayload, payload)
    return translateChat(event.sender.id, request, () => store.load())
  })
  handleTrusted('chat:translate-cancel', (event, payload: unknown) => {
    const { requestId } = parseIpcPayload('chat:translate-cancel', translationId, payload)
    cancelChatTranslation(event.sender.id, requestId)
  })

  handleTrusted('prompt:optimize', async (_, payload: unknown) => {
    const request = parseIpcPayload('prompt:optimize', promptOptimizationPayloadSchema, payload)
    return optimizePrompt(await withRegistryCredentials(await store.load()), request.text, {
      requestId: request.requestId,
      // No provider id means the composer runs Kun on its default model.
      selection: request.providerId ? { providerId: request.providerId, model: request.model ?? '' } : undefined,
      log: { info: options.logInfo, error: options.logError }
    })
  })

  handleTrusted('prompt:optimize-cancel', (_, payload: unknown) => {
    const request = parseIpcPayload('prompt:optimize-cancel', promptOptimizationCancelPayloadSchema, payload)
    cancelPromptOptimization(request.requestId)
  })

  handleTrusted('claw:status', async (): Promise<ClawRuntimeStatus> =>
    getClawRuntime()?.status() ?? {
      imServerRunning: false,
      imUrl: '',
      runningTaskIds: []
    }
  )

  handleTrusted('claw:task:run', async (_, taskId: unknown): Promise<ScheduleRunResult> => {
    options.assertRendererRuntimeReady()
    const normalizedTaskId = parseIpcPayload('claw:task:run', streamIdSchema, taskId)
    const scheduleRuntime = getScheduleRuntime()
    if (!scheduleRuntime) return { ok: false, message: 'Schedule runtime is not initialized.' }
    return scheduleRuntime.runTask(normalizedTaskId)
  })

  handleTrusted('schedule:status', async (): Promise<ScheduleRuntimeStatus> =>
    getScheduleRuntime()?.status() ?? {
      internalServerRunning: false,
      internalUrl: '',
      runningTaskIds: [],
      queuedTaskIds: [],
      boundThreadTasks: [],
      powerSaveBlockerActive: false
    }
  )

  handleTrusted('schedule:task:create', async (_, payload: unknown): Promise<ScheduleTaskMutationResult> => {
    try {
      const input = parseIpcPayload('schedule:task:create', scheduleTaskCreatePayloadSchema, payload) as ScheduleTaskCreateInput
      const scheduleRuntime = getScheduleRuntime()
      if (!scheduleRuntime) return { ok: false, message: 'Schedule runtime is not initialized.' }
      const task = await scheduleRuntime.createTaskFromInput(input)
      return { ok: true, task }
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) }
    }
  })

  handleTrusted('schedule:task:update', async (_, payload: unknown): Promise<ScheduleTaskMutationResult> => {
    try {
      const input = parseIpcPayload('schedule:task:update', scheduleTaskUpdatePayloadSchema, payload) as ScheduleTaskUpdateInput
      const scheduleRuntime = getScheduleRuntime()
      if (!scheduleRuntime) return { ok: false, message: 'Schedule runtime is not initialized.' }
      const task = await scheduleRuntime.updateTaskById(input.taskId, {
        providerId: input.providerId,
        model: input.model,
        reasoningEffort: input.reasoningEffort,
        ...(input.harness ? { harness: input.harness } : {}),
        schedule: input.schedule
      })
      return task ? { ok: true, task } : { ok: false, message: 'Scheduled task was not found.' }
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) }
    }
  })

  handleTrusted('schedule:tasks:bulk', async (_, payload: unknown): Promise<ScheduleTasksBulkResult> => {
    try {
      const input = parseIpcPayload('schedule:tasks:bulk', scheduleTasksBulkInputSchema, payload)
      const runtime = getScheduleRuntime()
      if (!runtime) return { ok: false, message: 'Schedule runtime is not initialized.' }
      return { ok: true, tasks: await runtime.bulkMutateTasksById(input) }
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) }
    }
  })

  handleTrusted('schedule:task:delete', async (_, taskId: unknown): Promise<ScheduleTaskDeleteResult> => {
    try {
      const normalizedTaskId = parseIpcPayload('schedule:task:delete', streamIdSchema, taskId)
      const scheduleRuntime = getScheduleRuntime()
      if (!scheduleRuntime) return { ok: false, message: 'Schedule runtime is not initialized.' }
      return await scheduleRuntime.deleteTaskById(normalizedTaskId)
        ? { ok: true }
        : { ok: false, message: 'Scheduled task was not found.' }
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) }
    }
  })

  handleTrusted('schedule:task:run', async (_, taskId: unknown): Promise<ScheduleRunResult> => {
    options.assertRendererRuntimeReady()
    const normalizedTaskId = parseIpcPayload('schedule:task:run', streamIdSchema, taskId)
    const scheduleRuntime = getScheduleRuntime()
    if (!scheduleRuntime) return { ok: false, message: 'Schedule runtime is not initialized.' }
    return scheduleRuntime.runTask(normalizedTaskId)
  })

  handleTrusted('daemon:status', async (): Promise<DaemonRuntimeStatus> =>
    getDaemonRuntime()?.status() ?? {
      items: [],
      powerSaveBlockerActive: false
    }
  )

  handleTrusted('daemon:restart', async (_, payload: unknown): Promise<DaemonActionResult> => {
    options.assertRendererRuntimeReady()
    const daemonId = parseIpcPayload('daemon:restart', streamIdSchema, payload)
    const daemonRuntime = getDaemonRuntime()
    if (!daemonRuntime) return { ok: false, message: 'Daemon runtime is not initialized.' }
    return daemonRuntime.restart(daemonId)
  })

  handleTrusted('daemon:logs', async (_, payload: unknown): Promise<DaemonLogPage> => {
    const request = parseIpcPayload('daemon:logs', daemonLogsPayloadSchema, payload)
    const daemonRuntime = getDaemonRuntime()
    if (!daemonRuntime) return { lines: [], eof: true }
    return daemonRuntime.readLogs(request.id, { cursor: request.cursor, limit: request.limit })
  })

  handleTrusted('workflow:status', async (): Promise<WorkflowRuntimeStatus> =>
    getWorkflowRuntime()?.status() ?? {
      runningWorkflowIds: [],
      nodeStatus: {},
      nodeResults: {},
      powerSaveBlockerActive: false,
      pendingApprovals: []
    }
  )

  handleTrusted('workflow:run', async (_, workflowId: unknown, input?: unknown): Promise<WorkflowRunResult> => {
    options.assertRendererRuntimeReady()
    const normalizedId = parseIpcPayload('workflow:run', streamIdSchema, workflowId)
    const workflowRuntime = getWorkflowRuntime()
    if (!workflowRuntime) return { ok: false, message: 'Workflow runtime is not initialized.' }
    // input is validated/coerced against the trigger's input schema inside runWorkflow.
    return workflowRuntime.runWorkflow(normalizedId, input)
  })

  handleTrusted('workflow:stop', async (_, workflowId: unknown): Promise<WorkflowRunResult> => {
    const normalizedId = parseIpcPayload('workflow:stop', streamIdSchema, workflowId)
    const workflowRuntime = getWorkflowRuntime()
    if (!workflowRuntime) return { ok: false, message: 'Workflow runtime is not initialized.' }
    return workflowRuntime.stopWorkflow(normalizedId)
  })

  handleTrusted('workflow:node:run', async (_, payload: unknown): Promise<WorkflowRunResult> => {
    options.assertRendererRuntimeReady()
    const request = parseIpcPayload('workflow:node:run', workflowRunNodePayloadSchema, payload)
    const workflowRuntime = getWorkflowRuntime()
    if (!workflowRuntime) return { ok: false, message: 'Workflow runtime is not initialized.' }
    return workflowRuntime.runSingleNode(request.workflowId, request.nodeId)
  })

  handleTrusted('workflow:node:test', async (_, payload: unknown): Promise<WorkflowNodeTestResult> => {
    const request = parseIpcPayload('workflow:node:test', workflowTestNodePayloadSchema, payload)
    const workflowRuntime = getWorkflowRuntime()
    if (!workflowRuntime) return { ok: false, message: 'Workflow runtime is not initialized.' }
    return workflowRuntime.testNode(request.workflowId, request.nodeId, request.mockJson)
  })

  handleTrusted('workflow:approval:resolve', async (_, payload: unknown): Promise<{ ok: boolean }> => {
    options.assertRendererRuntimeReady()
    const request = parseIpcPayload('workflow:approval:resolve', workflowResolveApprovalPayloadSchema, payload)
    const workflowRuntime = getWorkflowRuntime()
    if (!workflowRuntime) return { ok: false }
    return { ok: workflowRuntime.resolveApproval(request.token, request.decision) }
  })

  handleTrusted('workflow:code:check', async (_, payload: unknown): Promise<WorkflowCodeCheckResult> => {
    const request = parseIpcPayload('workflow:code:check', workflowCodeCheckPayloadSchema, payload)
    return checkWorkflowCode(request.language, request.code)
  })

  handleTrusted(
    'claw:channel:mirror',
    async (_, payload: unknown) => {
      const request = parseIpcPayload('claw:channel:mirror', clawMirrorPayloadSchema, payload)
      const clawRuntime = getClawRuntime()
      if (!clawRuntime) return { ok: false as const, message: 'Claw runtime is not initialized.' }
      return clawRuntime.mirrorThreadMessageToIm(
        request.threadId,
        request.text,
        request.direction
      )
    }
  )

  handleTrusted(
    'claw:channel:mirror-to-feishu',
    async (_, payload: unknown) => {
      const request = parseIpcPayload('claw:channel:mirror-to-feishu', clawMirrorPayloadSchema, payload)
      const clawRuntime = getClawRuntime()
      if (!clawRuntime) return { ok: false as const, message: 'Claw runtime is not initialized.' }
      return clawRuntime.mirrorThreadMessageToIm(
        request.threadId,
        request.text,
        request.direction
      )
    }
  )

  handleTrusted(
    'claw:task:create-from-text',
    async (_, payload: unknown): Promise<ClawTaskFromTextResult> => {
      const request = parseIpcPayload(
        'claw:task:create-from-text',
        clawTaskFromTextPayloadSchema,
        payload
      )
      const scheduleRuntime = getScheduleRuntime()
      if (!scheduleRuntime) return { kind: 'error', message: 'Schedule runtime is not initialized.' }
      const settings = await store.load()
      const channel = request.channelId
        ? settings.claw.channels.find((item) => item.id === request.channelId)
        : undefined
      return scheduleRuntime.createScheduledTaskFromText(request.text, {
        workspaceRoot: channel?.workspaceRoot || settings.schedule.defaultWorkspaceRoot || settings.workspaceRoot,
        clawChannelId: channel?.id ?? request.channelId,
        providerId: request.providerId,
        modelHint: request.modelHint,
        reasoningEffort: request.reasoningEffort,
        mode: request.mode
      })
    }
  )

  handleTrusted(
    'schedule:task:create-from-text',
    async (_, payload: unknown): Promise<ScheduleTaskFromTextResult> => {
      const request = parseIpcPayload(
        'schedule:task:create-from-text',
        scheduleTaskFromTextPayloadSchema,
        payload
      )
      const scheduleRuntime = getScheduleRuntime()
      if (!scheduleRuntime) return { kind: 'error', message: 'Schedule runtime is not initialized.' }
      return scheduleRuntime.createScheduledTaskFromText(request.text, {
        workspaceRoot: request.workspaceRoot,
        clawChannelId: request.clawChannelId,
        providerId: request.providerId,
        modelHint: request.modelHint,
        reasoningEffort: request.reasoningEffort,
        mode: request.mode
      })
    }
  )

  handleTrusted('personal-agent:im', async (_, payload: unknown) => {
    const [{ imControlSchema }, { directImCard, telegramTokenPattern }] = await Promise.all([
      import('../personal-im-commands'),
      import('../../shared/personal-agent-im')
    ])
    const baseActionSchema = z.object({
      action: z.enum(['start', 'poll', 'cancel', 'status', 'disconnect']),
      roomId: z.string().min(1).max(128),
      cardId: z.string().min(1).max(128),
      attemptId: z.string().uuid().optional(),
      isLark: z.boolean().optional()
    }).strict().refine(
      (value) => value.action !== 'start' || directImCard.exec(value.cardId)?.[1] !== 'telegram'
    )
    const startTelegramSchema = z.object({
      action: z.literal('startTelegram'),
      roomId: z.string().min(1).max(128),
      cardId: z.string().regex(directImCard).refine((id) => directImCard.exec(id)?.[1] === 'telegram'),
      botToken: z.string().regex(telegramTokenPattern)
    }).strict()
    const progressSchema = z.object({
      action: z.literal('progress'),
      connectionId: z.string().uuid(),
      roomId: z.string().min(1).max(128),
      cardId: z.string().min(1).max(128),
      progress: z.boolean()
    }).strict()
    const targetsSchema = z.object({ action: z.literal('targets') }).strict()
    const parsed = baseActionSchema
      .or(startTelegramSchema)
      .or(imControlSchema)
      .or(progressSchema)
      .or(targetsSchema)
      .safeParse(payload)
    if (!parsed.success) throw new Error('Invalid personal-agent:im request')
    const service = getClawRuntime()?.personalIm
    return service ? service.handle(parsed.data) : { status: 'error', message: 'Keep the Kun desktop open to connect IM' }
  })

  handleTrusted(
    'claw:im-install:qrcode',
    async (_, payload: unknown) => {
      const request = parseIpcPayload(
        'claw:im-install:qrcode',
        z.object({ provider: z.enum(['feishu', 'weixin']), isLark: z.boolean().optional() }).strict(),
        payload
      )
      if (request.provider === 'weixin') {
        return startWeixinInstallQrcode()
      }
      return startFeishuInstallQrcode(request.isLark === true)
    }
  )

  handleTrusted(
    'claw:im-install:poll',
    async (_, payload: unknown) => {
      const request = parseIpcPayload('claw:im-install:poll', clawImInstallPollPayloadSchema, payload)
      if (request.provider === 'weixin') {
        return pollWeixinInstall(request.deviceCode)
      }
      return pollFeishuInstall(request.deviceCode)
    }
  )

  handleTrusted(
    'claw:im-install:telegram-token',
    async (_, payload: unknown) => {
      const request = parseIpcPayload(
        'claw:im-install:telegram-token',
        clawImTelegramTokenPayloadSchema,
        payload
      )
      return verifyTelegramBotToken(request.botToken, request.proxy)
    }
  )

  handleTrusted('codex:auth:start', async (_, payload: unknown) => {
    const proxyUrl = await resolveAuthProxyUrl(payload)
    return startCodexDeviceAuth({ fetcher: fetchWithOptionalProxy, proxyUrl })
  })

  handleTrusted('codex:auth:poll', async (_, payload: unknown) => {
    const request = parseIpcPayload(
      'codex:auth:poll',
      z.object({
        deviceCode: z.string().min(1),
        userCode: z.string().min(1),
        providerId: z.string().trim().min(1),
        useProxy: z.boolean()
      }).strict(),
      payload
    )
    const proxyUrl = await resolveAuthProxyUrl({
      providerId: request.providerId,
      useProxy: request.useProxy
    })
    return pollCodexDeviceAuth(request.deviceCode, request.userCode, {
      fetcher: fetchWithOptionalProxy,
      proxyUrl
    })
  })

  handleTrusted('codex:auth:browser', async (_, payload: unknown) => {
    const proxyUrl = await resolveAuthProxyUrl(payload)
    return startCodexBrowserAuth(async (url: string) => {
      await shell.openExternal(url)
    }, { fetcher: fetchWithOptionalProxy, proxyUrl })
  })

  handleTrusted('grok:auth:browser', async (_, payload: unknown) => {
    const proxyUrl = await resolveAuthProxyUrl(payload)
    const result = await startGrokBrowserAuth(async (url: string) => {
      await shell.openExternal(url)
    }, { fetcher: fetchWithOptionalProxy, proxyUrl })
    if (!result.ok) {
      options.logError('grok-auth', 'Grok browser authentication failed.', {
        code: result.code ?? 'unknown',
        platform: process.platform,
        proxyEnabled: Boolean(proxyUrl),
        message: result.message
      })
    }
    return result
  })

  handleTrusted('grok:auth:browser:paste', async (_, payload: unknown) => {
    const request = parseIpcPayload(
      'grok:auth:browser:paste',
      z.object({ code: z.string().min(1) }).strict(),
      payload
    )
    return submitGrokBrowserAuthCode(request.code)
  })

  handleTrusted('grok:auth:browser:cancel', async () => {
    cancelGrokBrowserAuth()
    return { ok: true as const }
  })

}
