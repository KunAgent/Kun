export { DESKTOP_CAPTURE_CHANNELS } from './desktop-capture-channels'
export type DesktopDisplay = { token: string; revision: string; label: string; pixelWidth: number; pixelHeight: number; rotation: number }
export type DesktopAccessStatus = {
  supported: boolean
  enabled: boolean
  ready: boolean
  windowOnly?: boolean
  /** OS permission, independent of sharing enablement and selected displays. */
  screenRecordingReady?: boolean
  inputReady?: boolean
  gameSupported?: boolean
  gameEnabled?: boolean
  systemAudioEnabled?: boolean
  microphoneSupported?: boolean
  microphoneEnabled?: boolean
  phoneMicrophoneEnabled?: boolean
  desktopFilesSupported?: boolean
  desktopFilesEnabled?: boolean
  virtualSupported?: boolean
  virtualEnabled?: boolean
  unlockSupported?: boolean
  unlockEnabled?: boolean
  reason?: string
  lastFailure?: string
  displays: Array<DesktopDisplay & { allowed: boolean }>
  active?: { sessionId: string; peer: string; mode: 'view' | 'control' }
}
export type DesktopConfiguration = {
  enabled: boolean
  displayTokens: string[]
  windowOnly?: boolean
  allowVirtual?: boolean
  allowGame?: boolean
  allowSystemAudio?: boolean
  allowUnlock?: boolean
  allowMicrophone?: boolean
  allowPhoneMicrophone?: boolean
  allowDesktopFiles?: boolean
}
export type CaptureCommand = { id: string; operation: 'start' | 'answer' | 'ice' | 'stop' | 'send' | 'quality' | 'privacy'; params: Record<string, unknown> }
export type CaptureReply = { id: string; value?: unknown; error?: string }
export type CaptureEvent = { event: 'ice' | 'data' | 'closed' | 'ready' | 'health' | 'ui.context'; value?: unknown }
export type NativeCaptureSample = { kind: 'audio' | 'video'; data: Uint8Array; width?: number; height?: number }
export type DesktopCaptureBridge = { onSample?(listener: (sample: NativeCaptureSample) => void): () => void; onCommand(listener: (command: CaptureCommand) => void): () => void; reply(value: CaptureReply): void; event(value: CaptureEvent): void }
