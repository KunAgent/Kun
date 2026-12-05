import { z } from 'zod'
import type { Router } from '../../server/router.js'
import type { ServerRuntime } from '../../server/routes/server-runtime.js'
import { authorize } from '../../server/routes/route-auth.js'
import { readJsonBody } from '../../server/read-json-body.js'
import { jsonResponse } from '../../server/response.js'
import { RemoteId } from '../contracts.js'
import type { RemoteHtmlFileSync } from './html-file-sync.js'

const selection = { root: z.string().min(1).max(4096), path: z.string().min(1).max(4096) }
const payload = z.object({ target: z.object({ accountId: RemoteId, grantId: RemoteId }).strict(),
  command: z.discriminatedUnion('action', [
    z.object({ action: z.literal('prepare'), ...selection }).strict(),
    z.object({ action: z.literal('send'), ...selection, version: z.string().regex(/^[a-f0-9]{64}$/) }).strict(),
    z.object({ action: z.enum(['status', 'cancel']), offerId: RemoteId }).strict()
  ]) }).strict()

/** Desktop Main alone supplies the target identity after validating its current pairing. */
export function registerHtmlFileSyncRoutes(router: Router, runtime: ServerRuntime, files: RemoteHtmlFileSync) {
  router.add('POST', '/v1/remote/html-file-sync/desktop', async request => {
    if (!authorize(request, runtime)) return jsonResponse({ code: 'unauthorized' }, 401)
    const body = await readJsonBody(request, 16384)
    if (!body.ok) return body.response
    const parsed = payload.safeParse(body.value)
    if (!parsed.success) return jsonResponse({ code: 'INVALID_REQUEST' }, 400)
    try { return jsonResponse(await files.desktop(parsed.data.target, parsed.data.command)) }
    catch (error) {
      const code = error instanceof Error && /^[A-Z_]{1,64}$/.test(error.message) ? error.message : 'FILE_NOT_ALLOWED'
      return jsonResponse({ code }, 409)
    }
  })
}
