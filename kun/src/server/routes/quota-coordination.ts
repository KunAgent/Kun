import { AttentionSnapshotSchema, MergeAttentionCommandSchema, QuotaCommandSchema } from '../../contracts/quota-coordination.js'
import { MergeAttention } from '../../services/merge-attention.js'
import { isRuntimeTokenAuthorized } from '../auth.js'
import { isLoopbackHost } from '../loopback-host.js'
import { readJsonBody } from '../read-json-body.js'
import { jsonResponse } from '../response.js'
import type { Router } from '../router.js'
import { ERRORS } from './runtime-error.js'
import type { ServerRuntime } from './server-runtime.js'

/** Only the local desktop can grant monitoring. No prompt, credentials, or workspace path on the wire. */
export function registerQuotaCoordination(router: Router, runtime: ServerRuntime) {
  function authorize(request: Request) {
    if (!isRuntimeTokenAuthorized(request.headers, runtime.runtimeToken)) return ERRORS.unauthorized()
    if (!isLoopbackHost(request.headers.get('x-kun-remote-address') ?? '')) return ERRORS.forbidden()
  }
  let reminders: MergeAttention | undefined
  const mergeAttention = () => reminders ??= new MergeAttention(runtime.info().dataDir, () => runtime.taskWorkspaces?.list() ?? [])
  router.add('GET', '/v1/attention', async request => {
    const error = authorize(request)
    if (error) return error
    const merges = runtime.taskWorkspaces ? await mergeAttention().list() : []
    return jsonResponse(AttentionSnapshotSchema.parse({
      approvals: runtime.approvalGate.pending().map(a => a.threadId),
      questions: runtime.userInputGate.pending().map(q => q.threadId), merges,
      ...(runtime.quotaCoordinator?.attention() ?? { jobs: [], exhausted: [] })
    }))
  })
  router.add('POST', '/v1/attention/merges', async request => {
    const error = authorize(request)
    if (error) return error
    if (!runtime.taskWorkspaces) return ERRORS.unavailable('Task workspaces are unavailable')
    const body = await readJsonBody(request)
    if (!body.ok) return body.response
    const command = MergeAttentionCommandSchema.safeParse(body.value)
    if (!command.success) return ERRORS.validation('Invalid merge reminder operation')
    try {
      if (!await mergeAttention().change(command.data)) return ERRORS.conflict('Merge reminders changed. Refresh before retrying.')
      return jsonResponse({ ok: true })
    } catch { return ERRORS.unavailable('Could not save merge reminders') }
  })
  router.add('POST', '/v1/quota-coordination', async request => {
    const error = authorize(request)
    if (error) return error
    if (!runtime.quotaCoordinator) return ERRORS.unavailable('Quota coordination is not running')
    const body = await readJsonBody(request, 8192)
    if (!body.ok) return body.response
    const parsed = QuotaCommandSchema.safeParse(body.value)
    if (!parsed.success) return ERRORS.validation('Invalid quota operation')
    try {
      const result = await runtime.quotaCoordinator.command(parsed.data)
      return result ? jsonResponse(result) : ERRORS.conflict('Account or conversation unavailable. Recheck before continuing.')
    } catch { return ERRORS.unavailable('Could not verify quota state') }
  })
}
