import { z } from 'zod'
import { withAdeWorkspacePathUse } from '../../ade/workspace-reclaim.js'
import type { TaskWorkspaceService } from '../../workspace-tasks/task-workspace-service.js'
import { jsonResponse, type JsonResponse } from '../response.js'
import { ActivityWorkspaceSchema } from '../../contracts/activity.js'
import { HarnessIdSchema } from '../../contracts/harness.js'
import type { TerminalAgentRegistry } from '../../services/terminal-agent-registry.js'
import type { HarnessTokenService } from '../../harness/harness-token-service.js'
import type { HarnessCatalog } from '../../harness/harness-catalog.js'
import { prepareTerminalLaunch, rememberTerminalLaunch, releaseTerminalLaunch, validateTerminalLaunch } from './terminal-launch-admission.js'

/**
 * Execution-unit lifecycle surface for host-launched tier-0 units.
 * `POST /v1/execution-units` registers a terminal agent and
 * mints the scoped `kgw_` tokens its PTY env carries; `/exit` and
 * `/interrupt-hint` close the loop from the owning client.
 */

export const ExecutionUnitCreateSchema = z
  .object({
    kind: z.literal('terminal-agent'),
    harnessId: HarnessIdSchema,
    /** Task-workspace record id when the unit runs inside one (07). */
    workspaceId: z.string().min(1).max(256).optional(),
    workspace: ActivityWorkspaceSchema,
    title: z.string().min(1).max(200),
    parentThreadId: z.string().min(1).max(256).optional()
  })
  .strict()

export const ExecutionUnitExitSchema = z
  .object({
    exitCode: z.number().int(),
    signal: z.string().max(64).optional()
  })
  .strict()

export type ExecutionUnitRouteDeps = {
  registry: TerminalAgentRegistry
  taskWorkspaces?: TaskWorkspaceService
  tokens: HarnessTokenService
  catalog: HarnessCatalog
  readiness?: import('../../harness/harness-readiness.js').HarnessReadinessService
  /** Loopback base URL filled once the listener binds. */
  endpoint?: () => string | undefined
  /** Managed-hook config writer; absent disables hook injection. */
  hookWriter?: (
    unitId: string,
    hooks: { kind: string; events: string[] }
  ) => Promise<{ args: string[]; env: Record<string, string>; dir: string } | null>
}

export async function executionUnitCreateResponse(
  deps: ExecutionUnitRouteDeps,
  request: Request
): Promise<JsonResponse> {
  const parsed = ExecutionUnitCreateSchema.safeParse(
    await request.json().catch(() => undefined)
  )
  if (!parsed.success) {
    return jsonResponse({ code: 'validation_error', message: 'invalid execution unit body' }, 400)
  }
  const body = parsed.data
  const definition = deps.catalog.get(body.harnessId)
  if (!definition?.terminal) {
    return jsonResponse(
      { code: 'validation_error', message: `harness ${body.harnessId} has no terminal launch` },
      400
    )
  }
  const route = { harnessId: body.harnessId, credentialMode: 'native-login' as const, model: 'default' }
  if (!deps.catalog.isProfileEnabled(route) || !deps.readiness) return jsonResponse({ code: 'harness_unavailable', message: 'Test and enable this Agent profile before launching it' }, 409)
  const signature = deps.readiness.configurationSignature(route)
  try { await deps.readiness.assertReady(route, request.signal) }
  catch { return jsonResponse({ code: 'harness_not_ready', message: 'Agent profile is not ready; test it in settings' }, 409) }
  const admission = await prepareTerminalLaunch(deps.readiness, route, request.signal, signature).catch(() => undefined)
  if (!admission) return jsonResponse({ code: 'harness_not_ready', message: 'Agent launch proof changed; check it in settings' }, 409)
  try {
  const register = () => deps.registry.register({
    harnessId: body.harnessId,
    title: body.title,
    workspace: body.workspace,
    ...(body.workspaceId ? { taskWorkspaceId: body.workspaceId } : {}),
    ...(body.parentThreadId ? { parentThreadId: body.parentThreadId } : {})
  })
  const record = deps.taskWorkspaces
    ? await withAdeWorkspacePathUse(deps.taskWorkspaces, body.workspace.path, register, body.workspaceId)
        .catch(() => undefined)
    : body.workspaceId ? undefined : await register()
  if (!record) {
    deps.readiness.releaseTurn(admission.key, admission.id)
    return jsonResponse({ code: 'workspace_unavailable', message: 'Terminal workspace is unavailable' }, 409)
  }
  const issue = (scopes: readonly ['worker-callback'] | readonly ['hook-ingest']) =>
    deps.tokens.issue({
      threadId: record.unitId,
      harnessId: body.harnessId,
      credentialIdentity: `terminal-agent:${record.unitId}`,
      scopes
    })
  const hooks = definition.terminal.hooks
  const launch = hooks?.events.length && deps.hookWriter
    ? await deps.hookWriter(record.unitId, hooks).catch(() => null)
    : null
  rememberTerminalLaunch(deps.registry, record.unitId, admission)
  return jsonResponse({
    unitId: record.unitId,
    tokens: {
      workerCallback: issue(['worker-callback']),
      hookIngest: issue(['hook-ingest'])
    },
    endpoint: deps.endpoint?.() ?? null,
    /**
     * Launch additions managed hooks inject: extra argv flags or
     * env (config dirs) the PTY spawn merges verbatim.
     */
    launch: { command: admission.command, argv: [...definition.terminal.argv], taskFlag: definition.terminal.taskFlag,
      admissionId: admission.id, args: launch?.args ?? [], env: launch?.env ?? {} }
  })
  } catch (error) {
    deps.readiness.releaseTurn(admission.key, admission.id)
    throw error
  }
}

export async function executionUnitValidateLaunchResponse(deps: Pick<ExecutionUnitRouteDeps, 'registry'>,
  request: Request, unitId: string): Promise<JsonResponse> {
  const parsed = z.object({ admissionId: z.string().uuid() }).strict().safeParse(await request.json().catch(() => undefined))
  if (!parsed.success) return jsonResponse({ code: 'validation_error', message: 'Invalid terminal launch admission' }, 400)
  try { return jsonResponse({ command: await validateTerminalLaunch(deps.registry, unitId, parsed.data.admissionId, request.signal) }) }
  catch (error) { return jsonResponse({ code: 'harness_not_ready', message: error instanceof Error ? error.message : 'Terminal launch is unavailable' }, 409) }
}

export async function executionUnitExitResponse(
  deps: Pick<ExecutionUnitRouteDeps, 'registry'>,
  request: Request,
  unitId: string
): Promise<JsonResponse> {
  const parsed = ExecutionUnitExitSchema.safeParse(
    await request.json().catch(() => undefined)
  )
  if (!parsed.success) {
    return jsonResponse({ code: 'validation_error', message: 'invalid exit body' }, 400)
  }
  const record = await deps.registry.reportExit(unitId, parsed.data)
  releaseTerminalLaunch(deps.registry, unitId)
  if (!record) return jsonResponse({ code: 'not_found', message: 'unknown execution unit' }, 404)
  return jsonResponse({ unitId, closed: true })
}

export async function executionUnitInterruptHintResponse(
  deps: Pick<ExecutionUnitRouteDeps, 'registry'>,
  unitId: string
): Promise<JsonResponse> {
  const found = await deps.registry.interruptHint(unitId)
  if (!found) return jsonResponse({ code: 'not_found', message: 'unknown execution unit' }, 404)
  return jsonResponse({ unitId, inferredInterrupt: true })
}
