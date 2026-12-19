import { DAILY_NOTES_CHANNELS as channels } from '../../../shared/daily-notes'
import {
  didaCompleteOAuthManualRequestSchema,
  didaConnectApiTokenRequestSchema,
  didaGetStatusRequestSchema,
  didaResolveConflictRequestSchema,
  didaStartOAuthRequestSchema,
  didaUpdateConfigRequestSchema
} from '../../../shared/daily-notes-dida365'
import type { DailyNotesIpcRegistrar } from '../organization-ipc'
import type { DidaSyncService } from './service'

export type DidaSyncIpcSurface = {
  requireSurface(event: unknown): void
  service: DidaSyncService
}

export function registerDailyNotesDidaSyncIpc(
  registrar: DailyNotesIpcRegistrar,
  surface: DidaSyncIpcSurface
): void {
  const { requireSurface, service } = surface

  registrar.handle(channels.didaStatus, async (event, scope) => {
    requireSurface(event)
    const parsed = didaGetStatusRequestSchema.safeParse({ scope })
    if (!parsed.success) throw new Error('Invalid Dida sync request')
    return service.getStatus(parsed.data.scope)
  })

  registrar.handle(channels.didaConnectToken, async (event, input) => {
    requireSurface(event)
    const parsed = didaConnectApiTokenRequestSchema.safeParse(input)
    if (!parsed.success) throw new Error('Invalid Dida API token request')
    return service.connectApiToken(parsed.data)
  })

  registrar.handle(channels.didaStartOAuth, async (event, input) => {
    requireSurface(event)
    const parsed = didaStartOAuthRequestSchema.safeParse(input)
    if (!parsed.success) throw new Error('Invalid Dida OAuth request')
    return service.startOAuth(parsed.data)
  })

  registrar.handle(channels.didaCompleteOAuthManual, async (event, input) => {
    requireSurface(event)
    const parsed = didaCompleteOAuthManualRequestSchema.safeParse(input)
    if (!parsed.success) throw new Error('Invalid Dida OAuth manual completion request')
    return service.completeOAuthManual(parsed.data)
  })

  registrar.handle(channels.didaCancelOAuth, async (event, scope) => {
    requireSurface(event)
    const parsed = didaGetStatusRequestSchema.safeParse({ scope })
    if (!parsed.success) throw new Error('Invalid Dida cancel OAuth request')
    return service.cancelOAuth(parsed.data.scope)
  })

  registrar.handle(channels.didaUpdateConfig, async (event, input) => {
    requireSurface(event)
    const parsed = didaUpdateConfigRequestSchema.safeParse(input)
    if (!parsed.success) throw new Error('Invalid Dida config update request')
    return service.updateConfig(parsed.data)
  })

  registrar.handle(channels.didaRefreshProjects, async (event, scope) => {
    requireSurface(event)
    const parsed = didaGetStatusRequestSchema.safeParse({ scope })
    if (!parsed.success) throw new Error('Invalid Dida refresh projects request')
    return service.refreshProjects(parsed.data.scope)
  })

  registrar.handle(channels.didaSyncNow, async (event, scope) => {
    requireSurface(event)
    const parsed = didaGetStatusRequestSchema.safeParse({ scope })
    if (!parsed.success) throw new Error('Invalid Dida sync now request')
    return service.syncNow(parsed.data.scope)
  })

  registrar.handle(channels.didaResolveConflict, async (event, input) => {
    requireSurface(event)
    const parsed = didaResolveConflictRequestSchema.safeParse(input)
    if (!parsed.success) throw new Error('Invalid Dida conflict resolution request')
    return service.resolveConflict(parsed.data)
  })

  registrar.handle(channels.didaDisconnect, async (event, scope) => {
    requireSurface(event)
    const parsed = didaGetStatusRequestSchema.safeParse({ scope })
    if (!parsed.success) throw new Error('Invalid Dida disconnect request')
    return service.disconnect(parsed.data.scope)
  })
}
