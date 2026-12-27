import { tmpdir } from 'node:os'
import { MessageChannelMain } from 'electron'
import { z } from 'zod'
import type { WorkspaceProtection } from '../../shared/workspace-cleanup'
import { normalizeLocalKunHost } from '../kun-base-url'
import { hasAuxiliaryWorkbenchWindow } from '../renderer-trust-policy'
import type { WorkspaceCleanupHost } from '../services/storage-cleanup/workspaces'
import type { RegisterAppIpcHandlersOptions } from './app-ipc-handler-options'
import { trustedWorkbenchSenderIsCurrent } from './app-ipc-handler-utils'

const ids = z.array(z.string().min(1).max(512)).max(10_000)
const protectionSchema = z.object({
  threadIds: ids, workspaceIds: ids, paths: z.array(z.string().min(1).max(32_768)).max(10_000)
}).strict()

/** The Runtime can't see unsaved text, open tabs or desktop terminals. A one-shot port
 * ties each answer to this frame and this check, including after a navigation. */
async function desktopProtection(options: RegisterAppIpcHandlersOptions): Promise<WorkspaceProtection | null> {
  const window = options.getMainWindow()
  if (!window || window.isDestroyed()) return null
  const sender = window.webContents
  const senderFrame = sender.mainFrame
  const current = () => options.workspaceCleanupIdle?.() && !hasAuxiliaryWorkbenchWindow() &&
    trustedWorkbenchSenderIsCurrent({ sender, senderFrame }, options.getMainWindow())
  if (!current()) return null
  const { port1, port2 } = new MessageChannelMain()
  try {
    const snapshot = await new Promise<unknown>((resolve) => {
      const timer = setTimeout(() => resolve(null), 5_000)
      port1.once('message', event => { clearTimeout(timer); resolve(event.data) })
      port1.start()
      senderFrame.postMessage('storage-cleanup:workspace-probe', null, [port2])
    })
    const parsed = protectionSchema.safeParse(snapshot)
    return parsed.success && current() ? parsed.data : null
  } finally {
    port1.close()
  }
}

export function workspaceCleanupHost(options: RegisterAppIpcHandlersOptions): WorkspaceCleanupHost {
  return {
    outputTemp: tmpdir(),
    protection: () => desktopProtection(options),
    connect: async () => {
      options.assertRendererRuntimeReady()
      const lease = await options.acquireRuntimeRequestLease()
      if (!lease.baseUrl) throw new Error('Local runtime is not available')
      normalizeLocalKunHost(new URL(lease.baseUrl).hostname)
      return async (path, body) => {
        options.assertRendererRuntimeReady()
        const response = await (body ? lease.request(path, 'POST', JSON.stringify(body)) : lease.request(path, 'GET'))
        if (!response.ok) throw new Error(`Workspace check failed (HTTP ${response.status}).`)
        return JSON.parse(response.body) as unknown
      }
    }
  }
}
