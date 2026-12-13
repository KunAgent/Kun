import type { LocalSimulatorFrame, LocalSimulatorInput, LocalSimulatorInventory } from '../../shared/local-simulator'

/** Revoked when the pane detaches, the owning document changes, or the stream times out. */
export type Current = () => boolean
export type MobileTarget = {
  platform: 'ios' | 'android'; id: string; physical: boolean
  adbPath?: string; wdaUrl?: string; transport?: string
}
export interface LocalSimulatorConnection {
  target?: MobileTarget
  unicode?: boolean
  frame(): Promise<LocalSimulatorFrame>
  input(input: LocalSimulatorInput): Promise<void>
  stop(): Promise<void>
}
export interface LocalSimulatorBackend {
  list(current: Current): Promise<LocalSimulatorInventory>
  connect(deviceId: string, current: Current, options?: { wdaProject?: string }): Promise<LocalSimulatorConnection>
}
