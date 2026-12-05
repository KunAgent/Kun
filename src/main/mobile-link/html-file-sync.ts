import { ipcMain } from 'electron'
import { isAbsolute } from 'node:path'
import { z } from 'zod'
import { HTML_SYNC_CHANNELS, type HtmlSyncTarget } from '../../shared/html-file-sync'
import { assertTrustedWorkbenchSender } from '../ipc/app-ipc-handler-utils'
import type { RegisterAppIpcHandlersOptions } from '../ipc/app-ipc-handler-options'
import type { DirectHost } from './direct-host'
import type { MobileLinkService } from './service'

const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/)
const target = z.object({ transport: z.enum(['relay', 'direct']), grantId: id, name: z.string().max(256) }).strict()
const path = z.string().min(1).max(4096).refine(value => isAbsolute(value) && !value.includes('\0'))
const selection = { root: path, path }
const payload = z.object({ target, command: z.discriminatedUnion('action', [
  z.object({ action: z.literal('prepare'), ...selection }).strict(),
  z.object({ action: z.literal('send'), ...selection, version: z.string().regex(/^[a-f0-9]{64}$/) }).strict(),
  z.object({ action: z.enum(['status', 'cancel']), offerId: id }).strict()
]) }).strict()

export function registerDesktopHtmlFileSync(options: RegisterAppIpcHandlersOptions, relay: MobileLinkService, direct: DirectHost) {
  ipcMain.handle(HTML_SYNC_CHANNELS.targets, async event => {
    assertTrustedWorkbenchSender(event, options.getMainWindow)
    const cloud = await relay.status(true)
    const targets: HtmlSyncTarget[] = []
    for (const grant of cloud.grants) if (relay.htmlSyncTarget(grant.id))
      targets.push({ transport: 'relay', grantId: grant.id, name: grant.name || grant.controllerId })
    for (const grant of direct.status().grants) if (direct.htmlSyncTarget(grant.id))
      targets.push({ transport: 'direct', grantId: grant.id, name: grant.name })
    return targets
  })
  ipcMain.handle(HTML_SYNC_CHANNELS.command, async (event, value: unknown) => {
    assertTrustedWorkbenchSender(event, options.getMainWindow)
    const result = payload.safeParse(value)
    if (!result.success) throw Error('INVALID_REQUEST')
    const { target, command } = result.data
    const host = target.transport === 'direct' ? direct : relay
    const start = host.htmlSyncTarget(target.grantId)
    if (!start) throw Error('AUTHORIZATION_REQUIRED')
    const current = () => {
      const live = host.htmlSyncTarget(target.grantId)
      if (!live || live.accountId !== start.accountId || live.authority !== start.authority) throw Error('AUTHORIZATION_CHANGED')
    }
    const lease = await options.acquireRuntimeRequestLease()
    current()
    const response = await lease.request('/v1/remote/html-file-sync/desktop', 'POST', JSON.stringify({
      target: { accountId: start.accountId, grantId: start.grantId }, command
    }))
    current()
    if (response.status === 404) throw Error('UNSUPPORTED_OPERATION')
    const body = JSON.parse(response.body)
    if (!response.ok) throw Error(typeof body?.code === 'string' && /^[A-Z_]{1,64}$/.test(body.code) ? body.code : 'FILE_SYNC_UNAVAILABLE')
    return body
  })
}
