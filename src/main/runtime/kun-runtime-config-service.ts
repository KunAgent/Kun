import { buildCanvasKunMcpServer, CANVAS_MCP_SERVER_ID } from '../canvas-mcp/canvas-mcp-config'
import { ASSISTANT_MCP_SERVER_ID, assistantMailboxEnabled, buildAssistantKunMcpServer } from '../assistant-mailbox/mcp-config'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import {
  AdeConfigSchema,
  ContextCompactionConfigSchema,
  GraphRuntimeConfigSchema,
  HarnessesConfigSchema,
  KunConfigSchema,
  KunServeConfigSchema,
  LabConfigSchema,
  FastContextConfigSchema,
  ModelConfigSchema,
  QualityConfigSchema,
  RolesConfigSchema,
  RuntimeTuningConfigSchema,
  type KunConfig
} from '../../../kun/src/config/kun-config.js'
import {
  RuntimeConfigApplyRequest,
  type BrowserUseHostBinding,
  type McpServersUpdatePayload,
  type RuntimeConfigApplyRequest as RuntimeConfigApplyPayload
} from '../../../kun/src/contracts/runtime-config.js'
import { HooksConfigSchema } from '../../../kun/src/hooks/hook-config.js'
import {
  AttachmentsCapabilityConfig,
  BrowserUseCapabilityConfig,
  ComputerUseCapabilityConfig,
  ImageGenCapabilityConfig,
  InstructionsCapabilityConfig,
  McpCapabilityConfig,
  MemoryCapabilityConfig,
  MusicGenCapabilityConfig,
  PaperSearchCapabilityConfig,
  SkillsCapabilityConfig,
  SpeechGenCapabilityConfig,
  SubagentsCapabilityConfig,
  VideoGenCapabilityConfig,
  WebCapabilityConfig
} from '../../../kun/src/contracts/capabilities.js'
import {
  DEFAULT_MODEL_PROVIDER_ID,
  MODEL_REASONING_EFFORTS,
  getModelProviderSettings,
  getKunRuntimeSettings,
  resolveKunRuntimeSettings,
  resolveModelProviderProxyUrl,
  type AppSettingsV1,
  type KunLabSettingsV1,
  type KunFastContextSettingsV1,
  type ModelProviderSettingsV1,
  type ModelReasoningEffort,
  type KunRuntimeSettingsV1
} from '../../shared/app-settings'
import { normalizeWritePaperModeSettings } from '../../shared/app-settings-paper-mode'
import {
  BUILTIN_GITHUB_MCP_SERVER_ID,
  buildBuiltinGitHubMcpServer,
  isBuiltinGitHubMcpServerOwnedByKun
} from '../../shared/github-mcp'
import { resolveCodexOAuthApiKey } from '../codex-auth'
import {
  resolveKunMcpJsonPath,
  type ClawScheduleMcpLaunchConfig
} from '../claw-schedule-mcp-config'
import {
  browserUseConfigForRuntime,
  computerUseConfigForRuntime,
  graphConfigForRuntime,
  imageGenConfigForRuntime,
  musicGenConfigForRuntime,
  paperSearchConfigForRuntime,
  paperSearchSecretsForRuntime,
  qualityConfigForRuntime,
  runtimeTuningConfigForRuntime,
  speechGenConfigForRuntime,
  videoGenConfigForRuntime
} from './kun-runtime-capability-config'
import {
  buildGuiScheduleKunMcpServer,
  mcpServersUpdateFromConfig,
  GUI_SCHEDULE_MCP_SERVER_NAME,
  readGuiManagedMcpServers,
  readJsonObjectIfExists,
  skillCapabilityConfigForRuntime
} from './kun-runtime-mcp-config'
import {
  contextCompactionConfigForRuntime,
  modelConfigForRuntime,
  localModelGatewayConfigForRuntime,
  modelRoutesForRuntime,
  providersConfigForRuntime,
  rolesConfigForRuntime,
  adeConfigForRuntime,
  harnessesConfigForRuntime,
  storageConfigForRuntime,
  tokenEconomyConfigForRuntime,
  toolOutputLimitsConfigForRuntime
} from './kun-runtime-model-config'
import { subagentProfilesForRuntime } from './kun-runtime-subagent-config'
import {
  LEGACY_RUNTIME_OVERRIDE_SOURCE_ID,
  legacyProviderCredentialSourceId
} from '../legacy-provider-settings-migration'
import {
  approvedProjectConfigForRuntime,
  stripGeneratedProjectMcpServers
} from '../services/project-config-service'
import { assertManagedKunDataDirIsCurrent } from '../kun-data-dir-paths'
import { mcpDataLockPath, withMcpLock } from '../../../kun/src/server/runtime-mcp-lock.js'
import { recoverPendingMcpTransaction } from '../../../kun/src/server/runtime-mcp-transaction.js'
import { atomicWriteFile } from '../atomic-json-file'

export type ManagedRuntimeHotApplyResult = 'applied' | 'restart_required' | 'failed'

export type ManagedRuntimeHotApplySection = { code: string; message: string }

export type ManagedRuntimeHotApplyResponse = {
  result: ManagedRuntimeHotApplyResult
  message: string
  /** Sections rejected while the rest of the apply committed. */
  sections?: Record<string, ManagedRuntimeHotApplySection>
}

type SyncGuiManagedKunConfigOptions = {
  scheduleMcp?: { settings: AppSettingsV1; launch: ClawScheduleMcpLaunchConfig }
  mcpConfigPath?: string
  appSettings?: AppSettingsV1
  builtinSkillsRoot?: string
  /** MCP hot-apply decision for the serialized apply that follows this sync. */
  onMcpServersUpdate?: (update: McpServersUpdatePayload) => void
}

export async function syncGuiManagedKunConfig(
  dataDir: string,
  runtime: KunRuntimeConfigSettings,
  options?: SyncGuiManagedKunConfigOptions
): Promise<KunConfig> {
  assertManagedKunDataDirIsCurrent(dataDir)
  const configPath = join(dataDir, 'config.json')
  const sharedMcpPath = options?.mcpConfigPath ?? resolveKunMcpJsonPath()
  // One cross-process lock covers recovery, the read-merge and the commit: a
  // snapshot read outside it could be written over a Runtime mutation that
  // finished in between, resurrecting an enabled server.
  return withMcpLock(mcpDataLockPath(dataDir), async () => {
    // Recovery runs under this same lock; acquiring it again would deadlock.
    await recoverPendingMcpTransaction({ dataDir, configPath, sharedMcpConfigPath: sharedMcpPath })
    return writeGuiManagedKunConfig(dataDir, configPath, sharedMcpPath, runtime, options)
  })
}

async function writeGuiManagedKunConfig(
  dataDir: string,
  configPath: string,
  sharedMcpPath: string,
  runtime: KunRuntimeConfigSettings,
  options?: SyncGuiManagedKunConfigOptions
): Promise<KunConfig> {
  const existing = sanitizeKunConfigSections(await readJsonObjectIfExists(configPath))
  const importedMcpServers = stripGeneratedProjectMcpServers(
    await readGuiManagedMcpServers(sharedMcpPath)
  )
  const appSettings = options?.appSettings ?? options?.scheduleMcp?.settings
  const modelProfiles = {
    ...runtime.modelProfiles,
    ...(appSettings ? resolveKunRuntimeSettings(appSettings).modelProfiles : {})
  }
  const { servers: projectMcpServers, worktrees: approvedWorktrees } = appSettings
    ? await approvedProjectConfigForRuntime(appSettings)
    : { servers: {}, worktrees: [] }
  const serve = objectValue(existing?.serve)
  const capabilities = objectValue(existing?.capabilities)
  const mcp = objectValue(capabilities.mcp)
  // MCP servers this sync starts from. The hot apply may only replace the live
  // set when it derives from exactly this state.
  const baseMcpServersRaw = structuredClone(objectValue(mcp.servers))
  const retainedMcpServers = stripGeneratedProjectMcpServers(objectValue(mcp.servers))
  // The built-in canvas MCP App is host-owned: rebuilt on every sync.
  delete retainedMcpServers[CANVAS_MCP_SERVER_ID]
  const canvasMcpServer = options?.scheduleMcp
    ? { [CANVAS_MCP_SERVER_ID]: buildCanvasKunMcpServer(options.scheduleMcp.launch, dataDir) }
    : {}
  delete retainedMcpServers[ASSISTANT_MCP_SERVER_ID]
  const userDataDir = options?.scheduleMcp?.launch.userDataDir
  const assistantMcpServer = options?.scheduleMcp && userDataDir && assistantMailboxEnabled(appSettings)
    ? { [ASSISTANT_MCP_SERVER_ID]: buildAssistantKunMcpServer({ ...options.scheduleMcp.launch, userDataDir }) }
    : {}
  // Replace only the host-authored entry. Use the stable ownership marker and
  // transport identity here so legacy Kun entries missing githubPolicy are
  // rebuilt instead of being mistaken for user-owned `github` servers.
  if (isBuiltinGitHubMcpServerOwnedByKun(retainedMcpServers[BUILTIN_GITHUB_MCP_SERVER_ID])) {
    delete retainedMcpServers[BUILTIN_GITHUB_MCP_SERVER_ID]
  }
  const hasUserGitHubServer = [retainedMcpServers, importedMcpServers, projectMcpServers]
    .some((servers) => BUILTIN_GITHUB_MCP_SERVER_ID in servers)
  const managedGitHubServer = hasUserGitHubServer
    ? {}
    : { [BUILTIN_GITHUB_MCP_SERVER_ID]: buildBuiltinGitHubMcpServer(runtime.githubMcp) }
  const search = objectValue(mcp.search)
  const skills = await skillCapabilityConfigForRuntime(
    objectValue(capabilities.skills),
    appSettings,
    options?.builtinSkillsRoot
  )
  // Normalization traverses every model profile. Share it only within this
  // synchronous projection so a later hot apply always sees fresh settings.
  const providerSettings = appSettings ? getModelProviderSettings(appSettings) : undefined
  const providers = appSettings ? providersConfigForRuntime(appSettings, providerSettings) : undefined
  const { routePools, providerFailover } = providerSettings ? modelRoutesForRuntime(providerSettings) : {}
  const localModelGateway = providerSettings ? localModelGatewayConfigForRuntime(providerSettings) : undefined
  // The top-level value remains the shared Registry master/fallback. Every
  // managed Provider below carries its own explicit effective route, so the
  // selected compatibility client cannot inherit this value accidentally.
  const appProxyUrl = appSettings
    ? resolveModelProviderProxyUrl(appSettings)
    : undefined
  const workflowHooks = buildWorkflowHookEntries(appSettings?.workflow)
  const roles = rolesConfigForRuntime(runtime)
  const mergedMcpServers: Record<string, unknown> = {
    ...managedGitHubServer,
    ...retainedMcpServers,
    ...importedMcpServers,
    ...projectMcpServers,
    ...canvasMcpServer,
    ...assistantMcpServer,
    ...(options?.scheduleMcp ? {
      [GUI_SCHEDULE_MCP_SERVER_NAME]: buildGuiScheduleKunMcpServer(
        options.scheduleMcp.settings,
        options.scheduleMcp.launch
      )
    } : {})
  }
  const next = {
    serve: {
      ...serve,
      storage: storageConfigForRuntime(runtime.storage),
      // Secrets and credential-derived headers are process-local only.
      apiKey: undefined,
      headers: undefined,
      credentialSourceId: appSettings && providerSettings
        ? defaultCredentialSourceId(appSettings, providerSettings)
        : undefined,
      baseUrl: runtime.baseUrl.trim() || undefined,
      endpointFormat: runtime.endpointFormat,
      model: runtime.model.trim() || undefined,
      approvalPolicy: runtime.approvalPolicy,
      sandboxMode: runtime.sandboxMode,
      approvalReviewer: runtime.approvalReviewer,
      approvalReview: runtime.approvalReview,
      modelProxyUrl: appProxyUrl,
      retry: runtime.retry,
      tokenEconomy: tokenEconomyConfigForRuntime(runtime.tokenEconomy, objectValue(serve.tokenEconomy)),
      toolOutputLimits: toolOutputLimitsConfigForRuntime(runtime.toolOutputLimits),
      ...(providers && Object.keys(providers).length ? { providers } : {}),
      ...(routePools ? { routePools } : {}),
      ...(providerFailover && providerFailover.length > 0 ? { providerFailover } : {}),
      ...(localModelGateway ? { localModelGateway } : {})
    },
    models: modelConfigForRuntime(objectValue(existing?.models), modelProfiles,
      providerSettings?.providers.flatMap(provider => provider.models)),
    contextCompaction: contextCompactionConfigForRuntime(
      runtime.contextCompaction,
      objectValue(existing?.contextCompaction)
    ),
    runtime: runtimeTuningConfigForRuntime(
      runtime.runtimeTuning,
      objectValue(existing?.runtime),
      runtime.llmDebug
    ),
    graph: graphConfigForRuntime(runtime.graph),
    harnesses: harnessesConfigForRuntime(runtime.harnesses),
    ade: adeConfigForRuntime(runtime.ade, {
      approvedWorktreeConfigs: approvedWorktrees,
      worktreeSharedPaths: runtime.worktrees?.sharedPaths ?? {}
    }),
    quality: qualityConfigForRuntime(runtime.quality, objectValue(existing?.quality)),
    ...(Object.keys(roles).length ? { roles } : {}),
    fastContext: fastContextConfigForRuntime(runtime.fastContext),
    lab: labConfigForRuntime(runtime.lab),
    capabilities: {
      ...capabilities,
      attachments: enabledByDefault(objectValue(capabilities.attachments)),
      web: {
        ...enabledByDefault(objectValue(capabilities.web)),
        fetchEnabled: objectValue(capabilities.web).fetchEnabled === false ? false : true, searchEnabled: objectValue(capabilities.web).searchEnabled === false ? false : true
      },
      skills,
      imageGen: imageGenConfigForRuntime(runtime.imageGeneration, objectValue(capabilities.imageGen)),
      speechGen: speechGenConfigForRuntime(runtime.textToSpeech, objectValue(capabilities.speechGen)),
      musicGen: musicGenConfigForRuntime(runtime.musicGeneration, objectValue(capabilities.musicGen)),
      videoGen: videoGenConfigForRuntime(runtime.videoGeneration, objectValue(capabilities.videoGen)),
      computerUse: computerUseConfigForRuntime(runtime.computerUse, objectValue(capabilities.computerUse)),
      browserUse: browserUseConfigForRuntime(runtime.browserUse, objectValue(capabilities.browserUse)),
      paperSearch: paperSearchConfigForRuntime(
        appSettings ? normalizeWritePaperModeSettings(appSettings.write?.paperMode).search : undefined,
        appSettings ? normalizeWritePaperModeSettings(appSettings.write?.paperMode).scholar.crossrefMailto : '',
        objectValue(capabilities.paperSearch)
      ),
      memory: {
        ...objectValue(capabilities.memory),
        ...(runtime.memoryFeedbackEnabled !== undefined && { feedback: {
          ...objectValue(objectValue(capabilities.memory).feedback), enabled: runtime.memoryFeedbackEnabled
        } }),
        extraction: runtime.memoryExtraction ?? { mode: 'auto' },
        enabled: runtime.memoryEnabled,
        relationContextEnabled: runtime.memoryRelationContextEnabled === true,
        distillation: {
          ...objectValue(objectValue(capabilities.memory).distillation),
          enabled: runtime.memoryDistillationEnabled
        },
        directives: {
          ...objectValue(objectValue(capabilities.memory).directives),
          enabled: runtime.memoryDirectivesEnabled
        }
      },
      instructions: {
        ...objectValue(capabilities.instructions),
        enabled: runtime.instructions?.enabled ?? true
      },
      subagents: subagentProfilesForRuntime(
        runtime.subagents ?? { enabled: true, useExistingAgents: true, profiles: [] }
      ),
      mcp: {
        ...mcp,
        enabled: mcp.enabled === false ? false : true,
        servers: mergedMcpServers,
        search: { ...search, ...runtime.mcpSearch }
      }
    },
    ...(workflowHooks.length ? { hooks: workflowHooks } : {})
  }
  const parsed = KunConfigSchema.safeParse(next)
  if (!parsed.success) {
    throw new Error(
      `Refusing to write invalid GUI-managed Kun config at ${configPath}: ${JSON.stringify(parsed.error.issues, null, 2)}`
    )
  }
  // Canonical comparison: persisted entries are builder-shaped while validation
  // and the Runtime fill schema defaults.
  options?.onMcpServersUpdate?.(
    mcpServersUpdateFromConfig(baseMcpServersRaw, parsed.data.capabilities?.mcp?.servers ?? {})
  )
  if (existing) {
    const parsedExisting = KunConfigSchema.safeParse(existing)
    if (
      parsedExisting.success &&
      isDeepStrictEqual(
        JSON.parse(JSON.stringify(parsed.data)),
        JSON.parse(JSON.stringify(parsedExisting.data))
      )
    ) {
      return parsed.data
    }
  }
  const nextText = `${JSON.stringify(next, null, 2)}\n`
  // The lock is the mutual exclusion primitive here; no read-then-rename can
  // provide compare-and-swap across processes for a plain JSON file.
  await atomicWriteFile(configPath, nextText)
  return parsed.data
}

function fastContextConfigForRuntime(fastContext: KunFastContextSettingsV1 | undefined): KunConfig['fastContext'] {
  return labAgentConfigForRuntime(fastContext)
}

function labConfigForRuntime(lab: KunLabSettingsV1 | undefined): KunConfig['lab'] {
  return {
    pptAgent: {
      enabled: true,
      imageAssets: lab?.pptAgent?.imageAssets !== false
    },
    conversationVisualization: {
      enabled: lab?.conversationVisualization?.enabled === true
    },
    opencodeReferenceBranches: { enabled: lab?.opencodeReferenceBranches?.enabled === true },
    claudeCodeReferenceBranches: { enabled: lab?.claudeCodeReferenceBranches?.enabled === true },
    codexReferenceBranches: { enabled: lab?.codexReferenceBranches?.enabled === true },
    codeMode: { enabled: lab?.codeMode?.enabled ?? true },
    projectBoard: {
      enabled: lab?.projectBoard?.enabled === true
    }
  }
}

/** Lab agent runtime config with an optional model override (fastContext). */
function labAgentConfigForRuntime(
  agent: { enabled: boolean; model: string; providerId: string; reasoningEffort?: string; fast: boolean } | undefined
): { enabled: boolean; fast: boolean; model?: string; providerId?: string; reasoningEffort?: ModelReasoningEffort } {
  if (!agent) return { enabled: true, fast: false }
  const model = agent.model?.trim()
  const providerId = agent.providerId?.trim()
  return {
    enabled: agent.enabled !== false,
    ...(model && providerId
      ? {
          model,
          providerId,
          ...(typeof agent.reasoningEffort === 'string' &&
          MODEL_REASONING_EFFORTS.includes(agent.reasoningEffort as ModelReasoningEffort)
            ? { reasoningEffort: agent.reasoningEffort as ModelReasoningEffort }
            : {})
        }
      : {}),
    fast: agent.fast === true
  }
}

function defaultCredentialSourceId(settings: AppSettingsV1, providerSettings: ModelProviderSettingsV1): string | undefined {
  const storedRuntime = getKunRuntimeSettings(settings)
  if (storedRuntime.apiKey.trim()) return LEGACY_RUNTIME_OVERRIDE_SOURCE_ID
  const providerId = storedRuntime.providerId.trim() || DEFAULT_MODEL_PROVIDER_ID
  const provider = providerSettings.providers
    .find((candidate) => candidate.id === providerId)
  return provider?.apiKey.trim() ? legacyProviderCredentialSourceId(providerId) : undefined
}

type KunRuntimeConfigSettings = Pick<KunRuntimeSettingsV1,
  'apiKey' | 'baseUrl' | 'endpointFormat' | 'model' | 'providerId' |
  'approvalPolicy' | 'sandboxMode' | 'approvalReviewer' | 'approvalReview' |
  'mcpSearch' | 'retry' |
  'tokenEconomy' | 'toolOutputLimits' | 'storage' | 'contextCompaction' |
  'runtimeTuning' | 'llmDebug' | 'imageGeneration' | 'textToSpeech' | 'musicGeneration' |
  'videoGeneration' | 'computerUse' | 'browserUse' | 'modelProfiles' | 'memoryEnabled' | 'memoryFeedbackEnabled' |
  'memoryDistillationEnabled' | 'memoryDirectivesEnabled' | 'memoryRelationContextEnabled' | 'memoryExtraction' |
  'instructions' | 'quality' | 'subagents' | 'graph' | 'fastContext' | 'lab' | 'githubMcp' | 'smallModel' |
  'harnesses' | 'ade' | 'worktrees' |
  'smallModelProviderId' | 'smallModelAccountId' |
  'titleModel' | 'titleProviderId' | 'titleAccountId' |
  'summaryModel' | 'summaryProviderId' | 'summaryAccountId' |
  'codeReviewModel' | 'codeReviewProviderId' | 'codeReviewAccountId'
>

/** Pure request projection for the serve runtime's hot-config endpoint. */
export function buildManagedRuntimeHotApplyBody(
  settings: AppSettingsV1,
  config: KunConfig,
  browserUseHostBinding?: BrowserUseHostBinding | null,
  mcpServers?: McpServersUpdatePayload
): RuntimeConfigApplyPayload {
  const runtime = resolveKunRuntimeSettings(settings)
  const serve = config.serve ?? {}
  // Process-owned fields are valid in persisted config, but the hot-apply API
  // deliberately rejects them because changing them requires a restart.
  const hotServe = { ...serve }
  delete hotServe.host
  delete hotServe.port
  delete hotServe.dataDir
  delete hotServe.runtimeToken
  delete hotServe.insecure
  delete hotServe.storage
  // Local Model Gateway is owned by the revisioned model-connections registry.
  // Re-sending its persisted flag here can reject unrelated hot updates (for
  // example Fast Context) when the registry has no independent gateway key.
  delete hotServe.localModelGateway
  const defaultClientApiKey = resolveCodexOAuthApiKey(runtime.apiKey).apiKey
  return RuntimeConfigApplyRequest.parse({
    ...config,
    ...(mcpServers ? { mcpServers } : {}),
    ...(browserUseHostBinding !== undefined ? { browserUseHostBinding } : {}),
    capabilities: {
      ...config.capabilities,
      memory: {
        ...config.capabilities?.memory,
        ...(runtime.memoryFeedbackEnabled !== undefined && { feedback: {
          ...config.capabilities?.memory?.feedback, enabled: runtime.memoryFeedbackEnabled
        } }),
        extraction: runtime.memoryExtraction,
        enabled: runtime.memoryEnabled,
        relationContextEnabled: runtime.memoryRelationContextEnabled === true,
        distillation: {
          ...config.capabilities?.memory?.distillation,
          enabled: runtime.memoryDistillationEnabled
        },
        directives: {
          ...config.capabilities?.memory?.directives,
          enabled: runtime.memoryDirectivesEnabled
        }
      },
      paperSearch: {
        ...config.capabilities?.paperSearch,
        // API keys ride the in-memory body only; the persisted file strips them.
        ...paperSearchSecretsForRuntime(
          normalizeWritePaperModeSettings(settings.write?.paperMode).search,
          normalizeWritePaperModeSettings(settings.write?.paperMode).scholar.semanticScholarApiKey
        )
      }
    },
    serve: {
      ...hotServe,
      apiKey: defaultClientApiKey || runtime.apiKey,
      baseUrl: runtime.baseUrl,
      modelProxyUrl: resolveModelProviderProxyUrl(settings),
      endpointFormat: runtime.endpointFormat,
      model: runtime.model,
      approvalPolicy: runtime.approvalPolicy,
      sandboxMode: runtime.sandboxMode,
      approvalReviewer: runtime.approvalReviewer,
      approvalReview: runtime.approvalReview,
      tokenEconomyMode: runtime.tokenEconomyMode,
      tokenEconomy: runtime.tokenEconomy,
      toolOutputLimits: runtime.toolOutputLimits,
      providers: serve.providers ?? {},
      ...modelRoutesForRuntime(getModelProviderSettings(settings))
    }
  })
}

/**
 * Sections that carry the process authority the GUI shows in the permission
 * chip. A rejected authority section leaves the running runtime on the previous
 * approval/sandbox policy while settings already hold the new one, so it must
 * never be reported as an applied change.
 */
const AUTHORITY_CONFIG_SECTIONS = new Set(['serve'])

/** Pure response policy: callers own logging, retry, restart, and status effects. */
export function classifyManagedRuntimeHotApplyResponse(
  status: number,
  ok: boolean,
  text: string
): ManagedRuntimeHotApplyResponse {
  if (status === 404 || status === 405) {
    return { result: 'restart_required', message: 'runtime does not support hot config apply' }
  }
  const parsed = parseResponseObject(text)
  if (ok && parsed?.ok === true) {
    const sections = parseRejectedSections(parsed.rejectedSections)
    const message = sections
      ? Object.values(sections).map((section) => section.message).join('; ')
      : ''
    if (sections && Object.keys(sections).some((name) => AUTHORITY_CONFIG_SECTIONS.has(name))) {
      return { result: 'restart_required', message, sections }
    }
    return { result: 'applied', message, ...(sections ? { sections } : {}) }
  }
  const message = String(parsed?.message ?? text).trim()
  if (parsed?.code === 'restart_required') {
    return { result: 'restart_required', message }
  }
  return {
    result: 'failed',
    message: message || `Kun hot config apply failed with HTTP ${status}`
  }
}

function parseRejectedSections(
  value: unknown
): Record<string, ManagedRuntimeHotApplySection> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const entries = Object.entries(value as Record<string, unknown>).flatMap(([section, raw]) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return []
    const candidate = raw as { code?: unknown; message?: unknown }
    if (typeof candidate.code !== 'string' || typeof candidate.message !== 'string') return []
    return [[section, { code: candidate.code, message: candidate.message }]]
  })
  return entries.length ? Object.fromEntries(entries) : undefined
}

function parseResponseObject(text: string): Record<string, unknown> | null {
  if (!text.trim()) return null
  try {
    const value: unknown = JSON.parse(text)
    return value && typeof value === 'object' && !Array.isArray(value)
      ? value as Record<string, unknown>
      : null
  } catch {
    return null
  }
}

type SafeParseSchema = {
  safeParse: (value: unknown) =>
    | { success: true; data: unknown }
    | { success: false }
}

function sanitizeKunConfigSections(
  existing: Record<string, unknown> | null
): Record<string, unknown> | null {
  if (!existing) return null
  const hooks = parseKunHooksSection(existing.hooks)
  return {
    serve: parseKunConfigSection(KunServeConfigSchema, existing.serve),
    models: parseKunConfigSection(ModelConfigSchema, existing.models),
    contextCompaction: parseKunConfigSection(ContextCompactionConfigSchema, existing.contextCompaction),
    runtime: parseKunConfigSection(RuntimeTuningConfigSchema, existing.runtime),
    graph: parseKunConfigSection(GraphRuntimeConfigSchema, existing.graph),
    harnesses: parseKunConfigSection(HarnessesConfigSchema, existing.harnesses),
    ade: parseKunConfigSection(AdeConfigSchema, existing.ade),
    quality: parseKunConfigSection(QualityConfigSchema, existing.quality),
    ...('fastContext' in existing ? { fastContext: parseKunConfigSection(FastContextConfigSchema, existing.fastContext) } : {}),
    ...('lab' in existing ? { lab: parseKunConfigSection(LabConfigSchema, existing.lab) } : {}),
    capabilities: sanitizeCapabilities(existing.capabilities),
    ...('roles' in existing ? { roles: parseKunConfigSection(RolesConfigSchema, existing.roles) } : {}),
    ...(hooks.length ? { hooks } : {})
  }
}

function sanitizeCapabilities(value: unknown): Record<string, unknown> {
  const raw = objectValue(value)
  const schemas: Record<string, SafeParseSchema> = {
    mcp: McpCapabilityConfig,
    web: WebCapabilityConfig,
    instructions: InstructionsCapabilityConfig,
    skills: SkillsCapabilityConfig,
    subagents: SubagentsCapabilityConfig,
    attachments: AttachmentsCapabilityConfig,
    memory: MemoryCapabilityConfig,
    imageGen: ImageGenCapabilityConfig,
    speechGen: SpeechGenCapabilityConfig,
    musicGen: MusicGenCapabilityConfig,
    videoGen: VideoGenCapabilityConfig,
    computerUse: ComputerUseCapabilityConfig,
    browserUse: BrowserUseCapabilityConfig,
    paperSearch: PaperSearchCapabilityConfig
  }
  const next: Record<string, unknown> = {}
  for (const [key, schema] of Object.entries(schemas)) {
    if (key in raw) next[key] = parseKunConfigSection(schema, raw[key])
  }
  return next
}

function parseKunConfigSection(schema: SafeParseSchema, value: unknown): Record<string, unknown> {
  const raw = objectValue(value)
  const parsed = schema.safeParse(raw)
  if (parsed.success) return objectValue(parsed.data)

  // Older GUI/runtime versions may leave a newly introduced top-level key in
  // the config. A strict schema should reject that key, but dropping the
  // entire section also discards valid credentials and endpoint settings.
  // Retry with only keys known by the object schema; invalid known values are
  // still rejected by the normal schema and therefore fail closed.
  const shape = schemaShape(schema)
  if (!shape) return {}
  const known = Object.fromEntries(Object.keys(shape).flatMap((key) =>
    key in raw ? [[key, raw[key]] as const] : []
  ))
  const sanitized = schema.safeParse(known)
  if (sanitized.success) return objectValue(sanitized.data)

  // A known nested object may itself contain an obsolete key. Validate each
  // top-level value independently so one stale nested option cannot discard
  // unrelated credentials or endpoint fields from the section.
  const validEntries = Object.entries(known).flatMap(([key, entry]) => {
    const parsedEntry = schema.safeParse({ [key]: entry })
    return parsedEntry.success ? [[key, objectValue(parsedEntry.data)[key]] as const] : []
  })
  return Object.fromEntries(validEntries)
}

function schemaShape(schema: SafeParseSchema): Record<string, unknown> | undefined {
  const candidate = schema as SafeParseSchema & {
    shape?: unknown
    def?: unknown
    _def?: unknown
  }
  for (const container of [candidate, candidate.def, candidate._def]) {
    if (!container || typeof container !== 'object') continue
    const rawShape = 'shape' in container ? (container as { shape?: unknown }).shape : undefined
    const shape = typeof rawShape === 'function' ? rawShape() : rawShape
    if (shape && typeof shape === 'object' && !Array.isArray(shape)) {
      return shape as Record<string, unknown>
    }
  }
  return undefined
}

function parseKunHooksSection(value: unknown): unknown[] {
  const parsed = HooksConfigSchema.safeParse(Array.isArray(value) ? value : [])
  return parsed.success ? parsed.data : []
}

function buildWorkflowHookEntries(workflow: AppSettingsV1['workflow'] | undefined): unknown[] {
  if (!workflow) return []
  const baseUrl = `http://127.0.0.1:${workflow.webhookPort}`
  const secret = workflow.webhookSecret.trim()
  return (workflow.hookTriggers ?? [])
    .filter((trigger) => trigger.enabled && trigger.workflowId)
    .map((trigger) => ({
      phase: trigger.phase,
      ...(trigger.toolNames.length ? { toolNames: trigger.toolNames } : {}),
      clientSurfaces: ['gui'],
      workflow: trigger.workflowId,
      mode: trigger.mode,
      baseUrl,
      ...(secret ? { secret } : {}),
      ...(trigger.timeoutMs > 0 ? { timeoutMs: trigger.timeoutMs } : {})
    }))
}

function enabledByDefault(existing: Record<string, unknown>): Record<string, unknown> {
  return { ...existing, enabled: existing.enabled === false ? false : true }
}

function objectValue(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}
