import type { SimulatorFrame, SimulatorInput } from '@kun/remote-protocol'

// First boot may migrate an entire OS image. Allow extra time for SDK discovery and first frame.
export const LOCAL_SIMULATOR_BOOT_MS = 300_000
export const LOCAL_SIMULATOR_START_MS = LOCAL_SIMULATOR_BOOT_MS + 45_000

export type LocalSimulatorPlatform = 'ios' | 'android'
export type LocalSimulatorDevice = {
  id: string
  name: string
  runtime: string
  booted: boolean
  kind?: 'physical'
  state?: 'ready' | 'unauthorized' | 'offline' | 'setup'
}
export type LocalSimulatorInventory = {
  devices: LocalSimulatorDevice[]
  issue?: 'unsupported' | 'xcode' | 'axe' | 'sdk' | 'adb'
}
export type MobileNode = {
  label: string; identifier: string; role: string; enabled: boolean; row?: number
  x: number; y: number; width: number; height: number
}
export type LocalSimulatorFrame = Omit<SimulatorFrame, 'sessionId'>
export type LocalSimulatorInput = Exclude<SimulatorInput, { kind: 'button' }> |
  { kind: 'button'; button: 'home' | 'lock' | 'back' | 'recents' }

// The UI creates a fresh UUID before each attempt, so even a pending boot can be detached.
export type LocalSimulatorApi = {
  inspect?(viewId: string, source: 'tree' | 'ocr'): Promise<MobileNode[]>
  onStep?(listener: (viewId: string, message: string) => void): () => void
  tools?(request: { viewId: string; action: 'enable' | 'disable' | 'detect' | 'logs' | 'run' | 'locate'; value?: string }): Promise<string>
  list(platform: LocalSimulatorPlatform): Promise<LocalSimulatorInventory>
  start(request: { viewId: string; platform: LocalSimulatorPlatform; deviceId: string; launchWda?: boolean }): Promise<void | { unicode: boolean }>
  frame(viewId: string): Promise<LocalSimulatorFrame>
  input(request: { viewId: string; sequence: number; input: LocalSimulatorInput }): Promise<void>
  stop(viewId: string): Promise<void>
}
