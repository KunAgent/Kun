import type { SpeechTranscriptionRequest, SpeechTranscriptionResult } from './speech-to-text'
import type { AppLocale } from './app-locales'

/** No pixels, raw accessibility nodes, model messages, credentials or native handles cross IPC. */
export type KundiveSelection = { providerId: string; accountId: string; model: string }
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
export type KundiveTask = {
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
/** The panel supplies only the destination. Drive instructions originate in the native speech process. */
export type KundiveDriveRequest = Omit<KundiveTask, 'instruction' | 'includePrevious'> & { language?: AppLocale }
export type KundiveDriveState = {
  ready: boolean
  partial: string
  instruction: string
  speaking: boolean
  revision: number
  tentative: boolean
}
export type KundivePhase = 'idle' | 'listening' | 'observing' | 'planning' | 'guiding' | 'approval' | 'executing' | 'paused' | 'done' | 'error' | 'stopped'
export type KundiveState = {
  phase: KundivePhase
  step: number
  message?: string
  code?: string
  action?: { kind: KundiveAction; label: string; text?: string }
  approvalId?: string
  expiresAt?: number
  drive?: KundiveDriveState
}
export type KundiveConfig = {
  platform?: 'darwin' | 'win32'
  selection: KundiveSelection
  models: KundiveModel[]
  catalogUnavailable?: true
  revision: number
  language: string
  speech: { system: boolean; languages?: AppLocale[]; ready: boolean; recipient: string }
  canOperate: boolean
  state: KundiveState
}
export type KundiveLauncherState = { phase: KundivePhase; visible: boolean }
export type KundiveLauncherApi = {
  open(): Promise<void>
  onState(listener: (state: KundiveLauncherState) => void): () => void
  onSettings(listener: (section: 'providers' | 'speechToText') => void): () => void
  onSelection(listener: (selection: KundiveSelection) => void): () => void
}
/** Only the isolated local panel receives this bridge. No general Runtime or settings IPC. */
export type KundivePanelApi = {
  setLayout?(layout: KundiveLayout): Promise<void>
  config(): Promise<KundiveConfig>
  select(selection: KundiveSelection): Promise<KundiveConfig>
  permissions(request?: keyof KundivePermissions | 'setup' | 'setup-input'): Promise<KundivePermissions>
  windows(): Promise<KundiveWindow[]>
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
