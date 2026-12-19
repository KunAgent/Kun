import type { KundiveAction, KundiveMode, KundivePermissions, KundiveWindow } from '../../shared/kundive'

export type KundiveControl = {
  ref: number
  role: string
  label: string
  enabled: boolean
  actions: KundiveAction[]
}
export type Observation = { token: string; controls: KundiveControl[]; image?: string }
export type NativeCommands = {
  ping: [undefined, { version: 2 }]
  permissions: [undefined, KundivePermissions]
  request: [{ kind: keyof KundivePermissions }, KundivePermissions]
  windows: [undefined, KundiveWindow[]]
  observe: [{ mode: KundiveMode; windowId: number; image: boolean; controls: boolean }, Observation]
  mark: [{ token: string; ref: number } | { token: string; rect: [number, number, number, number] }, unknown]
  clear: [undefined, unknown]
  arm: [{ token: string }, unknown]
  execute: [{ token: string; ref: number; action: KundiveAction; text?: string }, { verified: boolean }]
  disarm: [undefined, unknown]
}
export type NativeEvent = 'takeover' | 'stop' | 'lost'
export interface KundiveNative {
  request<K extends keyof NativeCommands>(op: K, data?: NativeCommands[K][0]): Promise<NativeCommands[K][1]>
  /** Immediately invalidate outstanding requests, stop collection and terminate only our own child. */
  stop(): void
}
