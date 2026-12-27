import type { ScheduledTaskHarnessV1 } from './schedule-task-harness'
import type { LocalWhisperDownloadSourceId } from './local-whisper'
import type { LocalSanottsDownloadSourceId } from './local-sanotts'
import type { LocalSanottsVoiceSetting } from './local-sanotts-voices'
import type { ToolOutputLimitsConfig } from '../../kun/src/contracts/tool-output-limits.js'
import type { KunGitHubMcpSettingsPatchV1 } from './github-mcp-authorization'
import type { KunColabSettingsPatchV1 } from './app-settings-colab'

import {
  KunBrowserUseSettingsV1,
  KunComputerUseSettingsV1,
  KunDesignQualitySettingsV1,
  KunFastContextSettingsV1,
  KunGraphSettingsPatchV1,
  KunHarnessDefaultsEntryV1,
  KunHarnessProviderOverrideV1,
  KunInstructionSettingsV1,
  KunLabSettingsPatchV1,
  KunPlanExecutionSettingsV1,
  KunRuntimeSettingsV1,
  KunSubagentsSettingsPatchV1
} from './app-settings-types-kun-runtime'
import {
  CheckpointCleanupIntervalDays,
  ImageGenerationProtocol,
  ImageGenerationQuality,
  ImageGenerationResolution,
  ModelProviderModelProfilePatchV1,
  MusicGenerationProtocol,
  ScheduleKind,
  ScheduleReasoningEffort,
  ScheduleRunMode,
  ScheduleTaskStatus,
  SpeechToTextProtocol,
  TextToSpeechProtocol,
  VideoGenerationProtocol
} from './app-settings-types-provider'

export type KunImageGenerationSettingsV1 = {
  enabled: boolean
  /** Existing provider profile to use for image generation. Empty or "custom" uses the fields below. */
  providerId: string
  /** Request protocol used when providerId is custom. Provider presets override this with their image capability. */
  protocol: ImageGenerationProtocol
  /** Custom image API root, or an override for the selected provider image API root. */
  baseUrl: string
  /** Custom image API key override. Empty inherits the selected provider API key when providerId is set. */
  apiKey: string
  /** Read-only renderer projection; never contains the API key itself. */
  apiKeyConfigured?: boolean
  model: string
  /** Default resolution tier used when the model does not explicitly request one. */
  defaultResolution: ImageGenerationResolution
  /** Optional custom "WxH" override used when the model omits a resolution. Empty uses defaultResolution. */
  defaultSize: string
  /** Provider quality/precision hint. "auto" lets the provider decide. */
  quality: ImageGenerationQuality
  timeoutMs: number
}

export type KunSpeechToTextSettingsV1 = {
  enabled: boolean
  /** Existing provider profile to use for speech recognition. Empty or "custom" uses the fields below. */
  providerId: string
  /** Request protocol used when providerId is custom. Provider presets override this with their speech capability. */
  protocol: SpeechToTextProtocol
  /** Custom speech API root, or an override for the selected provider speech API root. */
  baseUrl: string
  /** Custom speech API key override. Empty inherits the selected provider API key when providerId is set. */
  apiKey: string
  /** Read-only renderer projection; never contains the API key itself. */
  apiKeyConfigured?: boolean
  model: string
  /** Download source used when protocol is local-whisper. */
  localWhisperDownloadSource: LocalWhisperDownloadSourceId
  /** Language hint sent to the provider ("zh", "en", ...). Empty means auto-detect. */
  language: string
  timeoutMs: number
}

/**
 * Local sanoTTS speech playback for assistant answers ("Speak"). Independent
 * from `KunTextToSpeechSettingsV1`, which configures a remote TTS provider
 * exposed to agents as a tool.
 */
export type KunSpeakSettingsV1 = {
  /** Whether the Speak action appears under assistant answers. */
  enabled: boolean
  /**
   * Stored voice selection. `auto` follows the UI locale at speak time and is
   * not rewritten to a concrete id on disk.
   */
  voice: LocalSanottsVoiceSetting
  /** Playback rate passed to the model. 1 is the natural rate. */
  speed: number
  /** Mirror used to download runtime WASM and voice files. */
  downloadSource: LocalSanottsDownloadSourceId
  /** Start the runtime and voice download automatically the first time Speak is used. */
  autoDownload: boolean
  /**
   * Keep the audio produced for an answer on disk, so it can be replayed
   * without synthesizing again and saved to the user's device.
   */
  keepTracks: boolean
}

export type KunTextToSpeechSettingsV1 = {
  enabled: boolean
  /** Existing provider profile to use for speech generation. Empty or "custom" uses the fields below. */
  providerId: string
  /** Request protocol used when providerId is custom. Provider presets override this with their TTS capability. */
  protocol: TextToSpeechProtocol
  /** Custom TTS API root, or an override for the selected provider TTS API root. */
  baseUrl: string
  /** Custom TTS API key override. Empty inherits the selected provider API key when providerId is set. */
  apiKey: string
  /** Read-only renderer projection; never contains the API key itself. */
  apiKeyConfigured?: boolean
  model: string
  /** Provider voice id/name. Empty means provider default. */
  voice: string
  /** Default output audio format such as mp3 or wav. */
  format: string
  timeoutMs: number
}

export type KunComposerPredictionSettingsV1 = {
  enabled: boolean
  providerId: string
  model: string
}

export type KunPromptOptimizationSettingsV1 = {
  /** Shows the composer's prompt-enhance button. */
  enabled: boolean
  /**
   * Pinned provider profile. Empty (with an empty model) follows the
   * composer's selected Kun model.
   */
  providerId: string
  /** Pinned model. Empty follows the composer, or the pinned provider's default. */
  model: string
  /** Empty means use DEFAULT_PROMPT_OPTIMIZATION_PROMPT. */
  prompt: string
  timeoutMs: number
  /** Defaults migration marker; see KUN_PROMPT_OPTIMIZATION_DEFAULTS_VERSION. */
  defaultsVersion?: number
}

export type KunMusicGenerationSettingsV1 = {
  enabled: boolean
  /** Existing provider profile to use for music generation. Empty or "custom" uses the fields below. */
  providerId: string
  protocol: MusicGenerationProtocol
  baseUrl: string
  apiKey: string
  /** Read-only renderer projection; never contains the API key itself. */
  apiKeyConfigured?: boolean
  model: string
  /** Default output audio format such as mp3 or wav. */
  format: string
  timeoutMs: number
}

export type KunVideoGenerationSettingsV1 = {
  enabled: boolean
  /** Existing provider profile to use for video generation. Empty or "custom" uses the fields below. */
  providerId: string
  protocol: VideoGenerationProtocol
  baseUrl: string
  apiKey: string
  /** Read-only renderer projection; never contains the API key itself. */
  apiKeyConfigured?: boolean
  model: string
  /** Default video duration in seconds. */
  defaultDuration: number
  /** Default provider resolution value, e.g. 1080P. */
  defaultResolution: string
  timeoutMs: number
  pollIntervalMs: number
}

export type KunMcpSearchMode = 'direct' | 'search' | 'auto'

export type KunMcpSearchSettingsV1 = {
  enabled: boolean
  mode: KunMcpSearchMode
  autoThresholdToolCount: number
  topKDefault: number
  topKMax: number
  minScore: number
}

export type KunProjectConfigGrantV1 = {
  /** Canonical real workspace path. Project files never persist this grant. */
  workspaceRoot: string
  /** SHA-256 of the normalized versioned `.kun/project.json` document. */
  configDigest: string
}

export type KunProjectConfigSettingsV1 = {
  grants: KunProjectConfigGrantV1[]
}

export type KunStorageBackend = 'hybrid' | 'file'

export type KunStorageSettingsV1 = {
  backend: KunStorageBackend
  sqlitePath: string
}

export type KunCompactionSummaryMode = 'heuristic' | 'model'

export type KunHistoryHygieneSettingsV1 = {
  maxToolResultLines: number
  maxToolResultBytes: number
  maxToolResultTokens: number
  maxToolArgumentStringBytes: number
  maxToolArgumentStringTokens: number
  maxArrayItems: number
}

export type KunTokenEconomySettingsV1 = {
  enabled: boolean
  compressToolDescriptions: boolean
  compressToolResults: boolean
  conciseResponses: boolean
  historyHygiene: KunHistoryHygieneSettingsV1
}

export type KunToolOutputLimitsSettingsV1 = Required<ToolOutputLimitsConfig>

export type KunContextCompactionSettingsV1 = {
  /** Tracks one-time migrations when the product's context-window defaults change. */
  defaultsVersion?: number
  defaultSoftThreshold: number
  defaultHardThreshold: number
  summaryMode: KunCompactionSummaryMode
  /**
   * Parent switch for model-initiated context compression. When enabled the
   * model receives 25/50/75 budget notices and a mid-turn compression tool.
   * Missing or non-boolean values normalize to false, except a stored
   * `windowModeEnabled: true` without this field migrates it on.
   */
  modelInitiatedCompactionEnabled: boolean
  /**
   * Experimental opt-in window-based context management. Effective only when
   * `modelInitiatedCompactionEnabled` is also on. Then the model gets budget
   * notices plus history/notes/new_context tools and pressure triggers a
   * no-summary window transition instead of summary compaction. Missing or
   * non-boolean values normalize to false. Turning the parent switch off also
   * clears this flag.
   */
  windowModeEnabled: boolean
  summaryTimeoutMs: number
  summaryMaxTokens: number
  summaryInputMaxBytes: number
  /** Optional model override for context compaction (empty = follow default model). */
  summaryModel?: string
  /** Provider id paired with summaryModel for per-provider routing. */
  summaryProviderId?: string
}

export type KunToolStormSettingsV1 = {
  enabled: boolean
}

export type KunToolArgumentRepairSettingsV1 = {
  maxStringBytes: number
}

export type KunInterruptedTurnResumeSettingsV1 = {
  /**
   * Auto-resume ordinary threads (no active goal) whose turn was interrupted
   * by a runtime restart or host shutdown. Defaults to true.
   */
  enabled: boolean
}

export type KunRuntimeTuningSettingsV1 = {
  /** Tracks one-time migrations when runtime tuning defaults change. */
  defaultsVersion: number
  /** Global admission cap for concurrently active turns in one Kun runtime. */
  maxConcurrentTurns: number
  /**
   * 单轮代理任务的总运行时长上限（毫秒），包含模型响应和工具执行。
   */
  maxWallTimeMs: number
  /**
   * Max idle gap (ms) between streaming chunks before a turn fails with
   * `stream_idle_timeout`. `0` disables the guard — useful for local LLM
   * servers that stay silent while prefilling a very large prompt.
   */
  streamIdleTimeoutMs: number
  codexTransport?: 'auto' | 'http' | 'observe' | 'websocket'
  toolStorm: KunToolStormSettingsV1
  toolArgumentRepair: KunToolArgumentRepairSettingsV1
  interruptedTurnResume: KunInterruptedTurnResumeSettingsV1
}

export type KunLlmDebugSettingsV1 = {
  /** Initial Agent Perspective capture state for newly created conversations. */
  defaultThreadCaptureEnabled: boolean
}

/**
 * Compatibility shell kept because persisted settings still use the
 * `agents.kun` envelope. Prefer operating on the contained
 * `KunRuntimeSettingsV1` directly in new code.
 */
export type KunSettingsEnvelopeV1 = {
  kun: KunRuntimeSettingsV1
}

export type KunRuntimeTuningSettingsPatchV1 = {
  defaultsVersion?: number
  maxConcurrentTurns?: number
  maxWallTimeMs?: number
  streamIdleTimeoutMs?: number
  codexTransport?: KunRuntimeTuningSettingsV1['codexTransport']
  toolStorm?: Partial<KunToolStormSettingsV1>
  toolArgumentRepair?: Partial<KunToolArgumentRepairSettingsV1>
  interruptedTurnResume?: Partial<KunInterruptedTurnResumeSettingsV1>
}

export type KunTokenEconomySettingsPatchV1 = Partial<
  Omit<KunTokenEconomySettingsV1, 'historyHygiene'>
> & {
  historyHygiene?: Partial<KunHistoryHygieneSettingsV1>
}

/** Patch shape for agents.kun.harnesses; arrays/records replace whole. */
export type KunHarnessSettingsPatchV1 = {
  enabledProfiles?: import('./app-settings-types-kun-runtime').KunHarnessEnabledProfileV1[]
  disabledIds?: string[]
  /** Replaces the whole override map, like the other records. */
  providers?: Record<string, KunHarnessProviderOverrideV1>
  defaults?: Record<string, KunHarnessDefaultsEntryV1>
  /**
   * Legacy shape: merges into `defaults[*].permissionMode` for
   * entries that lack one. New writers should send `defaults` only.
   */
  defaultPermissionMode?: Record<string, string>
  defaultHarnessId?: string
  agentOrder?: string[]
}

/** Patch shape for agents.kun.ade; nested objects merge field-wise. */
export type KunAdeSettingsPatchV1 = {
  enabled?: boolean
  /** Dedicated project mutation API writes this map; generic IPC does not. */
  projectDefaults?: KunRuntimeSettingsV1['ade']['projectDefaults']
  harnessRouter?: boolean
  deterministicHandoff?: boolean
  managerModel?: { providerId?: string; model?: string }
  managerMayApprove?: boolean
  allowUnattendedFullAccess?: boolean
  limits?: { softWorkers?: number; hardWorkers?: number }
  budget?: { softTokens?: number; hardTokens?: number } | null
  hibernation?: { enabled?: boolean; idleMinutes?: number }
  stall?: { structuredMinutes?: number; terminalMinutes?: number }
  dispatch?: { autoStartSeconds?: number; autoStartWhenConfirmationRequired?: boolean; preferencePrompt?: string;
    preferences?: import('./ade-collaboration-settings').AdeDispatchPreferenceRule[] }
  tasks?: { autoStartSeconds?: number; worktree?: boolean; inheritContext?: boolean }
  notifications?: {
    waiting?: boolean
    failed?: boolean
    done?: boolean
    stalled?: boolean
    sound?: boolean
    keepAwake?: boolean
  }
}

/** Patch shape for agents.kun.worktrees. */
export type KunWorktreeSettingsPatchV1 = {
  sharedPaths?: Record<string, Array<{ path: string; mode?: string }>>
}

export type KunRuntimeSettingsPatchV1 = Partial<
  Omit<
    KunRuntimeSettingsV1,
    'mcpSearch' | 'githubMcp' | 'projectConfig' | 'storage' | 'contextCompaction' | 'runtimeTuning' | 'llmDebug' | 'tokenEconomy' | 'toolOutputLimits' | 'imageGeneration' | 'speechToText' | 'speak' | 'textToSpeech' | 'composerPrediction' | 'learningObserver' | 'chatTranslation' | 'promptOptimization' | 'musicGeneration' | 'videoGeneration' | 'instructions' | 'computerUse' | 'browserUse' | 'quality' | 'modelProfiles' | 'subagents' | 'graph' | 'planExecution' | 'colab' | 'fastContext' | 'lab' | 'harnesses' | 'ade' | 'worktrees'
  >
> & {
  mcpSearch?: Partial<KunMcpSearchSettingsV1>
  githubMcp?: KunGitHubMcpSettingsPatchV1
  projectConfig?: Partial<KunProjectConfigSettingsV1>
  tokenEconomy?: KunTokenEconomySettingsPatchV1
  toolOutputLimits?: Partial<KunToolOutputLimitsSettingsV1>
  storage?: Partial<KunStorageSettingsV1>
  contextCompaction?: Partial<KunContextCompactionSettingsV1>
  runtimeTuning?: KunRuntimeTuningSettingsPatchV1
  llmDebug?: Partial<KunLlmDebugSettingsV1>
  imageGeneration?: Partial<KunImageGenerationSettingsV1>
  speechToText?: Partial<KunSpeechToTextSettingsV1>
  speak?: Partial<KunSpeakSettingsV1>
  textToSpeech?: Partial<KunTextToSpeechSettingsV1>
  learningObserver?: Partial<KunRuntimeSettingsV1['learningObserver']>
  composerPrediction?: Partial<KunComposerPredictionSettingsV1>
  chatTranslation?: Partial<KunRuntimeSettingsV1['chatTranslation']>
  promptOptimization?: Partial<KunPromptOptimizationSettingsV1>
  musicGeneration?: Partial<KunMusicGenerationSettingsV1>
  videoGeneration?: Partial<KunVideoGenerationSettingsV1>
  instructions?: Partial<KunInstructionSettingsV1>
  computerUse?: Partial<KunComputerUseSettingsV1>
  browserUse?: Partial<KunBrowserUseSettingsV1>
  quality?: Partial<KunDesignQualitySettingsV1>
  modelProfiles?: Record<string, ModelProviderModelProfilePatchV1 | null>
  subagents?: KunSubagentsSettingsPatchV1
  graph?: KunGraphSettingsPatchV1
  planExecution?: Partial<KunPlanExecutionSettingsV1>
  colab?: KunColabSettingsPatchV1
  fastContext?: Partial<KunFastContextSettingsV1>
  lab?: KunLabSettingsPatchV1
  harnesses?: KunHarnessSettingsPatchV1
  ade?: KunAdeSettingsPatchV1
  worktrees?: KunWorktreeSettingsPatchV1
}

export type KunSettingsEnvelopePatchV1 = {
  kun?: KunRuntimeSettingsPatchV1
}

export type LogConfigV1 = {
  enabled: boolean
  retentionDays: number
}

export type CheckpointCleanupConfigV1 = {
  /**
   * Whether to create a Git checkpoint before each user turn.
   * Defaults to off so checkpoint storage does not grow unless the user opts in.
   */
  createEnabled: boolean
  /**
   * Whether automatic cleanup runs. When enabled, unused checkpoints and
   * checkpoints older than `intervalDays` are removed on that schedule.
   */
  enabled: boolean
  /**
   * Cleanup cadence and age retention (default 3 days): scan on this interval
   * and delete checkpoints older than this many days.
   */
  intervalDays: CheckpointCleanupIntervalDays
  /**
   * Optional override for the Git checkpoint storage directory (issue #651).
   * Lets users point checkpoints at another drive with more free space instead
   * of filling the system drive under the Kun data dir. Absent = default
   * (`<dataDir>/git-checkpoints`).
   */
  directory?: string
  /**
   * One-time migration marker (issue #1156). When absent, a previously stored
   * `createEnabled: true` (persisted while creation used to default on) is
   * discarded so the new off-by-default applies to existing installs too.
   * Once written, the user's current choice is always respected.
   */
  createEnabledResetAt?: string
  /**
   * Hard cap for the total bytes consumed by checkpoint directories. Oldest
   * checkpoints (referenced or not) are evicted first when the cap is exceeded;
   * creation is skipped when the cap still cannot be met. Absent = default.
   */
  maxTotalBytes?: number
  /**
   * Skip checkpoint creation when the disk backing the checkpoints root has
   * less free space than this. Absent = default.
   */
  minFreeDiskBytes?: number
  /** Keep at most this many checkpoints per thread (oldest pruned). Absent = default 5. */
  maxPerThread?: number
}

export type NotificationConfigV1 = {
  /** Master switch for native reply-completion notifications. */
  turnComplete: boolean
  /** Main-agent completion notifications. Missing legacy values normalize to enabled. */
  mainAgentTurnComplete?: boolean
  /** Subagent side-session completion notifications. Missing legacy values normalize to disabled. */
  subagentTurnComplete?: boolean
  /** Remind before a provider allowance window renews with much of it unused. Normalized settings keep only `false`. */
  quotaReminders?: boolean
}

export const WINDOW_CLOSE_ACTIONS = ['ask', 'tray', 'quit'] as const

export type WindowCloseAction = typeof WINDOW_CLOSE_ACTIONS[number]

export type AppBehaviorConfigV1 = {
  openAtLogin: boolean
  startMinimized: boolean
  /** Keep the computer from sleeping while the Kun desktop host is running. */
  keepAwake?: boolean
  /** macOS remote desktop sessions prevent idle sleep by default. */
  remoteDesktopKeepAwake?: boolean
  /** Linux only. Use the desktop environment/window manager title bar after restart. */
  useSystemTitleBar?: boolean
  closeAction?: WindowCloseAction
  /** Legacy compatibility field mirrored from closeAction === 'tray'. New code should use closeAction. */
  closeToTray: boolean
}

export type ScheduleSkillSettingsV1 = {
  defaultNames: string[]
  extraDirs: string[]
  /**
   * Discovered skill roots the user turned off. Holds common-directory ids
   * (e.g. `global-codex`) and/or normalized absolute paths for custom dirs.
   */
  disabledDirs: string[]
}

export type ScheduledTaskScheduleV1 = {
  kind: ScheduleKind
  everyMinutes: number
  timeOfDay: string
  atTime: string
  /** IANA zone used when the user chose the wall-clock time. Execution uses atTime. */
  timeZone?: string
}

export type ScheduleTaskOrchestration = 'direct' | 'graph'

export type ScheduleTaskCreateInput = {
  title: string
  prompt: string
  workspaceRoot: string
  /** Plan artifact that owns this scheduled build. */
  sourcePlanId: string
  /** Existing GUI thread that should receive this scheduled turn. */
  sourceThreadId?: string
  providerId: string
  model: string
  reasoningEffort: ScheduleReasoningEffort
  mode: ScheduleRunMode
  orchestration: ScheduleTaskOrchestration
  harness?: ScheduledTaskHarnessV1
  schedule: {
    kind: 'at'
    atTime: string
    timeZone: string
  }
}

export type ScheduleTaskUpdateInput = {
  taskId: string
  providerId: string
  model: string
  reasoningEffort: ScheduleReasoningEffort
  harness?: ScheduledTaskHarnessV1
  schedule: {
    kind: 'at'
    atTime: string
    timeZone: string
  }
}

export type ScheduleTaskDeleteResult =
  | { ok: true }
  | { ok: false; message: string }

export type ScheduleTaskMutationResult =
  | { ok: true; task: ScheduledTaskV1 }
  | { ok: false; message: string }

export type ScheduledTaskV1 = {
  id: string
  title: string
  enabled: boolean
  prompt: string
  workspaceRoot: string
  /** Plan artifact that owns this scheduled build. */
  sourcePlanId?: string
  /** Existing GUI thread reused by plan-scheduled builds. */
  sourceThreadId?: string
  /** Optional Claw IM channel whose persona/defaults should drive this scheduled task. */
  clawChannelId: string
  /** Selected model provider for this scheduled task. Empty means the current/default runtime provider. */
  providerId?: string
  model: string
  reasoningEffort: ScheduleReasoningEffort
  mode: ScheduleRunMode
  /** Runtime orchestration for this task. Old tasks normalize to direct. */
  orchestration?: ScheduleTaskOrchestration
  priority?: number
  /** Task ids that must have completed successfully before this task runs. */
  dependsOn?: string[]
  /** Run the task in an isolated worktree from workspaceRoot. */
  useWorktree?: boolean
  /** Optional local preflight. Only successful scheduled analyses advance the baseline. */
  webWatch?: import('./web-reader').WebWatch
  /** External Agent for a handed-off plan build; absent = Kun. */
  harness?: ScheduledTaskHarnessV1
  schedule: ScheduledTaskScheduleV1
  createdAt: string
  updatedAt: string
  lastRunAt: string
  nextRunAt: string
  lastStatus: ScheduleTaskStatus
  lastMessage: string
  lastThreadId: string
}

export type ScheduleInternalSettingsV1 = {
  port: number
  secret: string
}

export type ScheduleSettingsV1 = {
  enabled: boolean
  defaultWorkspaceRoot: string
  /** Default model provider used when creating scheduled tasks. Empty means the current/default runtime provider. */
  providerId?: string
  model: string
  mode: ScheduleRunMode
  promptPrefix: string
  skills: ScheduleSkillSettingsV1
  keepAwake: boolean
  internal: ScheduleInternalSettingsV1
  tasks: ScheduledTaskV1[]
  /** Session-level daemon threads (long-running per-session scripts). */
  daemons: SessionDaemonSettingsV1
}

export type SessionDaemonInterpreter = 'auto' | 'python' | 'node'

export type SessionDaemonPushV1 = {
  enabled: boolean
  /** Must reference an enabled weixin Claw IM channel. */
  channelId: string
  /** Must reference a conversation owned by that channel; resolved to chatId at runtime. */
  conversationId: string
}

export type SessionDaemonV1 = {
  id: string
  title: string
  /** Per-daemon on/off. Global kill switch lives in SessionDaemonSettingsV1.enabled. */
  enabled: boolean
  workspaceRoot: string
  /** Kun thread this daemon is bound to (explicit). */
  threadId: string
  /** Workspace-relative or absolute script path. */
  scriptPath: string
  interpreter: SessionDaemonInterpreter
  heartbeatIntervalSeconds: number
  silenceTimeoutSeconds: number
  restartOnFailure: boolean
  push: SessionDaemonPushV1
  createdAt: string
  updatedAt: string
}

export type SessionDaemonSettingsV1 = {
  /** Global kill switch: off stops every daemon but keeps per-daemon config. */
  enabled: boolean
  items: SessionDaemonV1[]
}

export type DaemonProcessState = 'starting' | 'running' | 'restarting' | 'paused' | 'error'

export type DaemonPushStatusV1 = {
  /** 'sent' means the WeChat bridge accepted the send attempt, not a delivery receipt. */
  status: 'sent' | 'failed'
  at: string
  message?: string
}

export type DaemonRuntimeItemStatus = {
  id: string
  state: DaemonProcessState
  pid?: number
  startedAt?: string
  lastHeartbeatAt?: string
  lastOutputAt?: string
  restartCount: number
  lastError?: string
  logPath: string
  lastPush?: DaemonPushStatusV1
}

export type DaemonRuntimeStatus = {
  items: DaemonRuntimeItemStatus[]
  powerSaveBlockerActive: boolean
}

export type DaemonActionResult = {
  ok: boolean
  message?: string
}

export type DaemonLogPage = {
  lines: string[]
  nextCursor?: string
  eof: boolean
}
