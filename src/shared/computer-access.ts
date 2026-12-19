import type { MobileLinkStatus } from './mobile-link'
import type { ComputerViewerBridge as RuntimeBridge, ComputerViewerConfiguration as RuntimeConfiguration } from '@kun/control-runtime/viewer'
export type { ComputerViewerEvent, DesktopIceConfiguration } from '@kun/control-runtime/viewer'

// The installed runtime declarations may predate this optional shell capability.
export type ComputerViewerConfiguration = RuntimeConfiguration & { startMini?: boolean }
export type ComputerViewerBridge = Omit<RuntimeBridge, 'configuration' | 'mini'> & {
  configuration(): Promise<ComputerViewerConfiguration | { mode: 'probe' }>
  mini?(active: boolean): Promise<boolean>
}
export type ComputerOpenOptions = { startMini?: boolean }
export type SystemLoginProtocol = 'vnc' | 'rdp'
export function systemLoginProtocol(platform?: string): SystemLoginProtocol | undefined {
  if (platform === 'macos') return 'vnc'
  if (platform === 'windows') return 'rdp'
}

export type ComputerDevice = { id: string; installationId: string; name: string; platform: string; readiness?: 'permission' | 'ready' | 'game'; enabled: boolean; supported: boolean; online: boolean | null; grantId: string | null }
export type ComputerAccessStatus = {
  supported: boolean; online: boolean; devices: ComputerDevice[]; error?: string
  active?: { hostId: string; name: string; phase: 'opening' | 'connected' | 'closing' | 'unconfirmed' }
}
export type ComputerAccessApi = {
  status(): Promise<ComputerAccessStatus>
  refresh(): Promise<ComputerAccessStatus>
  pair(hostId: string): Promise<ComputerAccessStatus>
  open(hostId: string, options?: ComputerOpenOptions): Promise<ComputerAccessStatus>
  systemLogin(hostId: string, address: string): Promise<void>
  close(): Promise<ComputerAccessStatus>
  confirmClosed(): Promise<ComputerAccessStatus>
  enableHost(enabled: boolean): Promise<MobileLinkStatus>
}
export const COMPUTER_ACCESS_CHANNELS = {
  status: 'computer-access:status', refresh: 'computer-access:refresh', pair: 'computer-access:pair',
  open: 'computer-access:open', close: 'computer-access:close', confirmClosed: 'computer-access:confirm-closed', host: 'computer-access:host',
  systemLogin: 'computer-access:system-login'
} as const
