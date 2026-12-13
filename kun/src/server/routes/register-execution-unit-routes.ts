import type { Router } from '../router.js'
import type { ServerRuntime } from './server-runtime.js'
import { authorize } from './route-auth.js'
import { ERRORS } from './runtime-error.js'
import {
  executionUnitCreateResponse,
  executionUnitValidateLaunchResponse,
  executionUnitExitResponse,
  executionUnitInterruptHintResponse
} from './execution-units.js'

/**
 * Host-launched execution units. Called by the owning client
 * (desktop main process) with the ordinary runtime token — never by the
 * spawned harness itself.
 */
export function registerExecutionUnitRoutes(router: Router, runtime: ServerRuntime): void {
  const deps = () => {
    const registry = runtime.ade?.terminalAgents
    const tokens = runtime.harnessTokens
    const catalog = runtime.harnesses?.catalog
    if (!registry || !tokens || !catalog) return null
    return {
      registry,
      taskWorkspaces: runtime.taskWorkspaces,
      tokens,
      catalog,
      readiness: runtime.harnesses?.readiness,
      endpoint: () => runtime.harnesses?.gatewayEndpoint?.baseUrl,
      hookWriter: runtime.ade?.hookWriter
    }
  }
  router.add('POST', '/v1/execution-units', async (request) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    const resolved = deps()
    if (!resolved) return ERRORS.unavailable('execution units are unavailable')
    return executionUnitCreateResponse(resolved, request)
  })
  router.add('POST', '/v1/execution-units/:unitId/validate-launch', async (request, context) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    if (!runtime.ade?.terminalAgents) return ERRORS.unavailable('execution units are unavailable')
    return executionUnitValidateLaunchResponse({ registry: runtime.ade.terminalAgents }, request, context.params.unitId!)
  })
  router.add('POST', '/v1/execution-units/:unitId/exit', async (request, ctx) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    if (!runtime.ade?.terminalAgents) return ERRORS.unavailable('execution units are unavailable')
    return executionUnitExitResponse(
      { registry: runtime.ade.terminalAgents }, request, ctx.params.unitId
    )
  })
  router.add('POST', '/v1/execution-units/:unitId/interrupt-hint', async (_request, ctx) => {
    if (!authorize(_request, runtime)) return ERRORS.unauthorized()
    if (!runtime.ade?.terminalAgents) return ERRORS.unavailable('execution units are unavailable')
    return executionUnitInterruptHintResponse(
      { registry: runtime.ade.terminalAgents }, ctx.params.unitId
    )
  })
}
