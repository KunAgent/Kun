import type { ClientDependencies, RemoteApi, DeviceIdentity, Socket } from '@kun/remote-protocol'
import type { ArtAccountAccess } from '../art-assets/account-access'
import type { ProtectedRuntimeRequestLease } from '../ipc/app-ipc-handler-options'
import type { SharedFileTransfer } from './share-files'
import type { WorkboardCompletionAttention } from '../../shared/workboard-attention'

export type LinkDependencies = {
  createClient?(deps: ClientDependencies): Pick<import('@kun/remote-protocol').RemoteClient, 'online' | 'start' | 'stop' | 'reconnect' | 'resume' | 'send'>
  account: ArtAccountAccess
  requireMembership(owner: string): Promise<void>
  identity(owner: string): Promise<DeviceIdentity>
  origin: string
  name: string
  platform: string
  appVersion?: string
  computerAccess?: boolean
  computerPreferences?: import('./computer-grant-preferences').ComputerGrantPreferences
  fetch: typeof fetch
  sharedFetch?: typeof fetch
  socket(url: string, headers: Record<string, string>): Socket
  lease(): Promise<ProtectedRuntimeRequestLease>
  completionAttention?(): WorkboardCompletionAttention
  queueChanged?(threadId: string): void
  completionRead?(threadId: string, turnId: string): void
  diagnostic?: ClientDependencies['diagnostic']
  desktop?: import('../remote-desktop/session-service').RemoteDesktopService
  terminal?: import('../remote-terminal/session-service').RemoteTerminalService
  simulator?: import('../remote-simulator/service').RemoteSimulatorService
  sharedFiles?: SharedFileTransfer
  desktopSchedules?(method: string, params: unknown, scope: {
    accountId: string; deviceId: string; authorizationId: string; scopes: import('../../shared/mobile-link-scopes').MobileLinkScope[]
  }, lease: ProtectedRuntimeRequestLease): Promise<unknown>
  files?(
    scope: {
      api: RemoteApi
      peer: string
      owner: string
      authorizationId: string
      current(): boolean
      lease(): Promise<ProtectedRuntimeRequestLease>
  completionAttention?(): WorkboardCompletionAttention
    },
    call: any
  ): Promise<unknown>
}
