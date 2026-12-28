import type { SpeechTranscriptionRequest, SpeechTranscriptionResult } from './speech-to-text'
import type { AppLocale } from './app-locales'

export const KUNDIVE_LIVE_MODEL = 'gpt-live-1.2'
export const GEMINI_LIVE_MODEL = 'gemini-live-1'
export const KUNDIVE_LIVE_MODELS = [KUNDIVE_LIVE_MODEL, GEMINI_LIVE_MODEL] as const

/** The panel page never receives pixels, native handles, raw nodes, SDP or credentials.
 * Only the isolated Live preload consumes screened JPEGs and the SDP answer. */
export type KundiveSelection = { providerId: string; accountId: string; model: string }
export type KundiveLiveAccount = KundiveLiveRequest['selection'] & { name: string }
export const KUNDIVE_STOP_KEY = 'CommandOrControl+Shift+F8'
export type VoiceLatency = { lastMs: number; meanMs: number; samples: number }
export type KundiveLiveRequest = {
  selection: KundiveSelection & { model: typeof KUNDIVE_LIVE_MODELS[number] }
  windowId: number
  revision: number
  microphone: true
  image: true
  keepListening?: true
  /** Separate grant for system speech and controls, always on the Live window.
   * The planner never receives Live video, captions or provider replies. */
  drive?: {
    selection: KundiveSelection
    mode: 'rehearse' | 'operate'
    controls: true
    language: AppLocale
    wakeWord?: true
    matchTarget?: true
  }
}
/** Display-only, bounded captions. Never use this as an instruction or approval. */
export type KundiveLiveStatus = {
  ready: boolean
  speaking: boolean
  interrupted: boolean
  frames: number
  latency?: VoiceLatency
  input: string
  output: string
}
export type KundiveSettings = KundiveSelection & { enabled: boolean }
export type KundiveModel = KundiveSelection & { name: string; vision: boolean }
export type KundiveMode = 'guide' | 'rehearse' | 'operate'
export type KundiveLayout = 'compact' | 'voice' | 'expanded' | 'draft' | 'review' | 'progress' | 'result' | 'drive'
export type KundivePermissions = { screen: boolean; accessibility: boolean; input: boolean }
export type DictationCommand = { id: number; action: 'begin'; language?: AppLocale }
  | { id: number; action: 'finish' | 'cancel' }
export type DictationEvent = { id: number } & (
  | { type: 'ready' }
  | { type: 'level'; level: number }
  | { type: 'partial'; text: string }
  | { type: 'final'; text: string; finished: boolean }
  | { type: 'error'; code: 'microphone' | 'permission' | 'unavailable' | 'empty' | 'failed' | 'too-long' | 'cancelled' }
)
export type KundiveWindow = { id: number; app: string; title: string }
export type KundiveAction = 'press' | 'focus' | 'setText'
export type KundiveTarget = Pick<KundiveWindow, 'app' | 'title'>
export type KundiveTask = {
  // An explicit desktop grant uses windowId 0; native observations never use 0.
  desktop?: true
  windowId: number
  mode: KundiveMode
  instruction: string
  // Main supplies the last visible reply, never arbitrary renderer-provided history.
  includePrevious?: true
  controls: boolean
  image: boolean
  selection: KundiveSelection
  revision: number
}
// Match the whole direct request, never a fragment, app name, URL or model reply.
export function isBrowserLaunch(instruction: string): boolean {
  const text = instruction.normalize('NFKC').trim().replace(/[。.!]+$/u, '').trim().replace(/ +/g, ' ')
  return /^(?:请你?|麻烦你?)?(?:帮我|给我)?(?:打开|启动)(?:一下)?(?:系统)?(?:默认)?浏览器$/u.test(text.replace(/ /g, '')) ||
    /^(?:please,? )?(?:open|launch|start) (?:(?:the|my|a) )?(?:default )?(?:web )?browser(?: please)?$/iu.test(text)
}

export function isDesktopBrowserTask(task: KundiveTask): boolean {
  return !!task.desktop && task.windowId === 0 && task.mode === 'operate' && task.controls &&
    !task.image && !task.includePrevious && isBrowserLaunch(task.instruction)
}

/** The panel supplies only the destination. Drive instructions originate in the native speech process. */
export type KundiveDriveRequest = Omit<KundiveTask, 'instruction' | 'includePrevious'> & {
  language?: AppLocale
  /** Explicit, per-session opt-in. Only valid for an image-enabled pinned window. */
  rememberFrames?: true
  /** Separate per-call grants; background listening never grants background approval. */
  keepListening?: true
  wakeWord?: true
  /** Single-window ASR call, never a transfer of the WebRTC grant. */
  asrLive?: { microphone: true; speak: boolean }
}
export type KundiveDriveState = {
  ready: boolean
  suspended?: true
  partial: string
  instruction: string
  speaking: boolean
  revision: number
  tentative: boolean
  frameCount?: number
  taskCount?: number
  latency?: VoiceLatency
  wakeWord?: true
}
export type KundivePhase = 'idle' | 'listening' | 'observing' | 'planning' | 'guiding' | 'approval' | 'executing' | 'paused' | 'done' | 'error' | 'stopped'
export type KundiveActionView = { kind: KundiveAction | 'openBrowser'; label: string; text?: string; desired?: boolean }
export type KundiveState = {
  phase: KundivePhase
  step: number
  message?: string
  awaitingAnswer?: true
  verifiedCount?: number
  code?: string
  // Local launches are not control actions available to the planner.
  action?: KundiveActionView
  // Operate exposes just the current step. Only read-only rehearsals list later actions.
  script?: { position: number; total: number }
  preview?: KundiveActionView[]
  approvalId?: string
  expiresAt?: number
  desktop?: true
  desktopTarget?: KundiveTarget
  drive?: KundiveDriveState
  live?: true
  keepListening?: true
  asrLive?: 'captions' | 'idle' | 'playing' | 'unavailable'
}
export type KundiveConfig = {
  platform?: 'darwin' | 'win32'
  selection: KundiveSelection
  models: KundiveModel[]
  liveAccounts?: KundiveLiveAccount[]
  catalogUnavailable?: true
  revision: number
  language: string
  speech: { system: boolean; languages?: AppLocale[]; ready: boolean; recipient: string }
  canOperate: boolean
  operationBlock?: 'build' | 'policy' | 'helper'
  state: KundiveState
}
export type KundiveLauncherState = { phase: KundivePhase; visible: boolean }
export type KundiveLauncherApi = {
  open(): Promise<void>
  onState(listener: (state: KundiveLauncherState) => void): () => void
  onSettings(listener: (section: 'providers' | 'speechToText') => void): () => void
  onSelection(listener: (selection: KundiveSelection) => void): () => void
}
export type DesktopMark = import('./kundive-annotation').KundiveAnnotation
/** Only the isolated local panel receives this bridge. No general Runtime or settings IPC. */
export type KundivePanelApi = {
  annotate?(input: DesktopMark): Promise<void>
  setLayout?(layout: KundiveLayout): Promise<void>
  config(): Promise<KundiveConfig>
  select(selection: KundiveSelection): Promise<KundiveConfig>
  permissions(request?: keyof KundivePermissions | 'setup' | 'setup-input' | 'live-screen'): Promise<KundivePermissions>
  windows(mode?: 'live'): Promise<KundiveWindow[]>
  startLive(request: KundiveLiveRequest): Promise<void>
  interruptLive(): void
  onLive(listener: (status: KundiveLiveStatus) => void): () => void
  start(task: KundiveTask): Promise<void>
  startDrive(input: KundiveDriveRequest): Promise<void>
  pauseDrive(): Promise<void>
  approve(approvalId: string): Promise<void>
  resume(): Promise<void>
  stop(): Promise<void>
  close(): Promise<void>
  openSettings(section: 'providers' | 'speechToText'): Promise<void>
  dictate(command: DictationCommand): Promise<void>
  onDictation(listener: (event: DictationEvent) => void): () => void
  transcribe(request: Omit<SpeechTranscriptionRequest, 'speechToText'>): Promise<SpeechTranscriptionResult>
  onState(listener: (state: KundiveState) => void): () => void
  onConfigChange(listener: () => void): () => void
}
