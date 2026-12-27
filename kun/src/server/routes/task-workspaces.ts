import { readFile } from 'node:fs/promises'
import { isAbsolute, relative, resolve } from 'node:path'
import { jsonResponse, type JsonResponse } from '../response.js'
import { ERRORS } from './runtime-error.js'
import type { AttributionLedger } from '../../ade/attribution-ledger.js'
import type { ChangeRequestService } from '../../ade/change-request-service.js'
import type { FileTeamStore } from '../../ade/team-store.js'
import {
  CreateChangeRequestSchema,
  CreateTaskWorkspaceRequestSchema,
  DiscardTaskWorkspaceRequestSchema,
  IntegrateTaskWorkspaceRequestSchema,
  KeepTaskWorkspaceRequestSchema,
  ReclaimTaskWorkspaceRequestSchema,
  StorageReclaimRequestSchema
} from '../../contracts/task-workspace.js'
import { TaskWorkspaceError, type TaskWorkspaceService } from '../../workspace-tasks/task-workspace-service.js'
import {
  isHistoricalTaskWorkspaceDiff,
  taskWorkspaceDiffFile,
  taskWorkspaceDiffList
} from '../../workspace-tasks/task-workspace-diff.js'
import {
  TaskWorkspaceConflictError,
  TaskWorkspaceDiscardPending
} from '../../workspace-tasks/task-workspace-integration.js'
import { captureReviewRevision } from '../../workspace-tasks/review-revision.js'
import type { ServerRuntime } from './server-runtime.js'
import { wakeChiefAfterTopicBriefAnswers } from './topic-brief.js'

/** Task-workspace HTTP handlers. */

function serviceError(error: unknown): JsonResponse {
  if (error instanceof TaskWorkspaceDiscardPending) {
    return jsonResponse(
      { error: error.message, preview: error.preview },
      409
    )
  }
  if (error instanceof TaskWorkspaceError) {
    return error.code === 'not_found'
      ? ERRORS.notFound(error.message)
      : ERRORS.conflict(error.message)
  }
  if (error instanceof TaskWorkspaceConflictError) {
    return error.message === 'task workspace not found'
      ? ERRORS.notFound(error.message)
      : ERRORS.conflict(error.message)
  }
  return ERRORS.validation('invalid task workspace request')
}

/** POST /v1/task-workspaces — create returns the `creating` record at once. */
export async function createTaskWorkspaceResponse(
  service: TaskWorkspaceService,
  request: Request
): Promise<JsonResponse> {
  const body = await request.json().catch(() => undefined)
  const parsed = CreateTaskWorkspaceRequestSchema.safeParse(body)
  if (!parsed.success) {
    return ERRORS.validation('invalid task workspace create request', parsed.error.issues)
  }
  try {
    return jsonResponse({ record: service.create(parsed.data, request.signal) }, 201)
  } catch (error) {
    return serviceError(error)
  }
}

/** GET /v1/task-workspaces?ownerThreadId=…|boundThreadId=… */
export function listTaskWorkspacesResponse(
  service: TaskWorkspaceService,
  request: Request
): JsonResponse {
  const params = new URL(request.url).searchParams
  const ownerThreadId = params.get('ownerThreadId') ?? undefined
  const boundThreadId = params.get('boundThreadId') ?? undefined
  return jsonResponse({
    records: service.list(
      ownerThreadId || boundThreadId ? { ownerThreadId, boundThreadId } : undefined
    )
  })
}

export function getTaskWorkspaceResponse(
  service: TaskWorkspaceService,
  workspaceId: string
): JsonResponse {
  const record = service.get(workspaceId)
  if (!record) return ERRORS.notFound('task workspace not found')
  return jsonResponse({ record })
}

export function retryTaskWorkspaceResponse(
  service: TaskWorkspaceService,
  workspaceId: string
): JsonResponse {
  try {
    return jsonResponse({ record: service.retry(workspaceId) })
  } catch (error) {
    return serviceError(error)
  }
}

export function markReadyTaskWorkspaceResponse(
  service: TaskWorkspaceService,
  workspaceId: string
): JsonResponse {
  try {
    return jsonResponse({ record: service.markReady(workspaceId) })
  } catch (error) {
    return serviceError(error)
  }
}

export function cancelTaskWorkspaceResponse(
  service: TaskWorkspaceService,
  workspaceId: string
): JsonResponse {
  try {
    return jsonResponse({ record: service.cancel(workspaceId) })
  } catch (error) {
    return serviceError(error)
  }
}

/** GET /v1/task-workspaces/:id/setup-log — read the stored setup artifact. */
export async function taskWorkspaceSetupLogResponse(
  service: TaskWorkspaceService,
  artifacts: { get(id: string): Promise<string | null> },
  workspaceId: string
): Promise<JsonResponse> {
  const record = service.get(workspaceId)
  if (!record) return ERRORS.notFound('task workspace not found')
  const logArtifactId = record.setup.logArtifactId
  if (!logArtifactId) {
    return jsonResponse({ log: '', status: record.setup.status })
  }
  const content = await artifacts.get(logArtifactId).catch(() => null)
  if (content === null) return ERRORS.notFound('setup log artifact not found')
  return jsonResponse({ log: content, status: record.setup.status })
}

/** GET /v1/task-workspaces/:id/diff — capture, then per-file stats. */
export async function taskWorkspaceDiffResponse(
  service: TaskWorkspaceService,
  artifacts: { get(id: string): Promise<string | null> },
  workspaceId: string
): Promise<JsonResponse> {
  try {
    const current = service.get(workspaceId)
    if (!current) return ERRORS.notFound('task workspace not found')
    if (isHistoricalTaskWorkspaceDiff(current)) {
      return jsonResponse(await taskWorkspaceDiffList(current, artifacts))
    }
    return await service.withReclaimUse(workspaceId, async () => {
      const record = await service.capture(workspaceId)
      const revision = await captureReviewRevision(workspaceId, record.path)
      return jsonResponse(await taskWorkspaceDiffList(record, artifacts, revision))
    })
  } catch (error) {
    console.warn('[kun] task workspace diff capture failed', {
      workspaceId,
      message: error instanceof Error ? error.message.slice(0, 2_048) : 'Unknown capture failure'
    })
    return serviceError(error)
  }
}

/** GET /v1/task-workspaces/:id/diff/file?path= — one file's patch + texts. */
export async function taskWorkspaceDiffFileResponse(
  service: TaskWorkspaceService,
  artifacts: { get(id: string): Promise<string | null> },
  request: Request,
  workspaceId: string
): Promise<JsonResponse> {
  const path = new URL(request.url).searchParams.get('path')
  if (!path) return ERRORS.validation('missing path query parameter')
  try {
    const current = service.get(workspaceId)
    if (!current) return ERRORS.notFound('task workspace not found')
    const file = isHistoricalTaskWorkspaceDiff(current)
      ? await taskWorkspaceDiffFile(current, artifacts, path)
      : await service.withReclaimUse(workspaceId, async () =>
        taskWorkspaceDiffFile(await service.capture(workspaceId), artifacts, path))
    if (!file) return ERRORS.notFound('file not present in workspace diff')
    return jsonResponse(file)
  } catch (error) {
    return serviceError(error)
  }
}

const ATTRIBUTION_CONTENT_LIMIT = 4 * 1024 * 1024

/**
 * GET /v1/task-workspaces/:id/attribution?path= — per-line authorship for
 * the file's current workspace content. Lines without a ledger
 * match are human-or-unknown; `label` enriches worker ids for the hover.
 */
export async function taskWorkspaceAttributionResponse(
  service: TaskWorkspaceService,
  ledger: AttributionLedger,
  teams: Pick<FileTeamStore, 'list'> | undefined,
  request: Request,
  workspaceId: string
): Promise<JsonResponse> {
  const record = service.get(workspaceId)
  if (!record) return ERRORS.notFound('task workspace not found')
  const rawPath = new URL(request.url).searchParams.get('path')
  if (!rawPath) return ERRORS.validation('missing path query parameter')
  const rel = relative(record.path, resolve(record.path, rawPath))
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
    return ERRORS.validation('path escapes the task workspace')
  }
  const key = rel.split(/[\\/]+/).join('/')
  let content: string
  try {
    const buffer = await service.withReclaimUse(workspaceId, () => readFile(resolve(record.path, rel)))
    if (buffer.byteLength > ATTRIBUTION_CONTENT_LIMIT) {
      return jsonResponse({ workspaceId, path: key, lines: [], tooLarge: true })
    }
    content = buffer.toString('utf8')
  } catch {
    return ERRORS.notFound('file not found in task workspace')
  }
  const lines = await ledger.attribute(workspaceId, key, content)
  const labels = new Map<string, string>()
  if (teams && lines.length) {
    for (const team of await teams.list().catch(() => [])) {
      for (const worker of team.workers) labels.set(worker.workerId, worker.label)
    }
  }
  return jsonResponse({
    workspaceId,
    path: key,
    lines: lines.map((line) => ({
      ...line,
      label: line.unitId ? labels.get(line.unitId) : undefined
    }))
  })
}

/**
 * GET /v1/task-workspaces/:id/change-request — forge availability plus the
 * persisted PR snapshot, refreshed live through `gh` when available.
 */
export async function taskWorkspaceChangeRequestStatusResponse(
  service: TaskWorkspaceService,
  changeRequests: ChangeRequestService,
  workspaceId: string
): Promise<JsonResponse> {
  if (!service.get(workspaceId)) return ERRORS.notFound('task workspace not found')
  try {
    return jsonResponse(await service.withReclaimUse(workspaceId, () => changeRequests.status(workspaceId)))
  } catch (error) {
    return serviceError(error)
  }
}

/**
 * POST /v1/task-workspaces/:id/change-request — push the workspace branch
 * and open a PR through `gh` (GitHub only; other forges report unsupported).
 */
export async function taskWorkspaceChangeRequestCreateResponse(
  service: TaskWorkspaceService,
  changeRequests: ChangeRequestService,
  request: Request,
  workspaceId: string
): Promise<JsonResponse> {
  if (!service.get(workspaceId)) return ERRORS.notFound('task workspace not found')
  const body = await request.json().catch(() => undefined)
  const parsed = CreateChangeRequestSchema.safeParse(body ?? {})
  if (!parsed.success) {
    return ERRORS.validation('invalid change-request create request', parsed.error.issues)
  }
  try {
    const result = await service.withReclaimUse(workspaceId, () => changeRequests.create(workspaceId, parsed.data))
    if (!result.ok) {
      return jsonResponse({ error: result.userReport, reason: result.reason }, 409)
    }
    return jsonResponse({ request: result.request }, 201)
  } catch (error) {
    return serviceError(error)
  }
}

/** POST /v1/task-workspaces/:id/capture — snapshot worktree changes. */
export async function captureTaskWorkspaceResponse(
  service: TaskWorkspaceService,
  workspaceId: string
): Promise<JsonResponse> {
  try {
    return jsonResponse({ record: await service.capture(workspaceId) })
  } catch (error) {
    return serviceError(error)
  }
}

/** GET /v1/task-workspaces/:id/integrate-preview — read-only availability. */
export async function taskWorkspaceIntegratePreviewResponse(
  service: TaskWorkspaceService,
  workspaceId: string
): Promise<JsonResponse> {
  if (!service.get(workspaceId)) return ERRORS.notFound('task workspace not found')
  try {
    return jsonResponse({ preview: await service.integratePreview(workspaceId) })
  } catch (error) {
    return serviceError(error)
  }
}

/** POST /v1/task-workspaces/:id/integrate — apply-patch or merge-branch. */
export async function integrateTaskWorkspaceResponse(
  service: TaskWorkspaceService,
  request: Request,
  workspaceId: string,
  runtime?: ServerRuntime
): Promise<JsonResponse> {
  const body = await request.json().catch(() => undefined)
  const parsed = IntegrateTaskWorkspaceRequestSchema.safeParse(body ?? {})
  if (!parsed.success) {
    return ERRORS.validation('invalid task workspace integrate request', parsed.error.issues)
  }
  try {
    const result = await service.integrate(workspaceId, parsed.data.mode, parsed.data.previewToken)
    if (
      runtime?.topicBriefService &&
      (result.outcome === 'applied' || result.outcome === 'merged' || result.record.state === 'integrated')
    ) {
      const ownerThreadId = result.record.ownerThreadId
      const resolved = await runtime.topicBriefService.resolveWaitingForWorkspace(
        ownerThreadId,
        result.record,
        `Integrated ${result.record.label ?? result.record.workspaceId}`
      ).catch(() => null)
      if (resolved && resolved.resolvedItems.length > 0) {
        await wakeChiefAfterTopicBriefAnswers(
          runtime,
          ownerThreadId,
          resolved.brief,
          resolved.resolvedItems
        )
      }
    }
    return jsonResponse({
      record: result.record,
      outcome: result.outcome,
      ...(result.previewTokenValidated ? { previewTokenValidated: true } : {}),
      ...(result.reason ? { reason: result.reason } : {}),
      ...(result.recovery ? { recovery: result.recovery } : {})
    })
  } catch (error) {
    return serviceError(error)
  }
}

/** POST /v1/task-workspaces/:id/discard — 409 + preview unless confirmed. */
export async function discardTaskWorkspaceResponse(
  service: TaskWorkspaceService,
  request: Request,
  workspaceId: string
): Promise<JsonResponse> {
  const body = await request.json().catch(() => undefined)
  const parsed = DiscardTaskWorkspaceRequestSchema.safeParse(body ?? {})
  if (!parsed.success) {
    return ERRORS.validation('invalid task workspace discard request', parsed.error.issues)
  }
  try {
    return jsonResponse({ record: await service.discard(workspaceId, parsed.data.confirm === true, parsed.data.version) })
  } catch (error) {
    return serviceError(error)
  }
}

export async function taskWorkspaceReclaimPreviewResponse(
  service: TaskWorkspaceService,
  workspaceId: string,
  pressure = false
): Promise<JsonResponse> {
  try {
    if (pressure) return jsonResponse(await service.previewStorage(workspaceId))
    return jsonResponse({ preview: await service.previewReclaim(workspaceId) })
  } catch (error) {
    return serviceError(error)
  }
}

export async function reclaimTaskWorkspaceResponse(
  service: TaskWorkspaceService,
  request: Request,
  workspaceId: string,
  mode: 'manual' | 'legacy' | 'pressure' | 'quarantine' = 'manual'
): Promise<JsonResponse> {
  const parsed = (mode === 'pressure' ? StorageReclaimRequestSchema : ReclaimTaskWorkspaceRequestSchema).safeParse(await request.json().catch(() => undefined))
  if (!parsed.success) return ERRORS.validation('reclaim requires a fresh preview version', parsed.error.issues)
  try {
    if (mode === 'quarantine') {
      return jsonResponse({ workspaceId, quarantined: await service.quarantineResidue(workspaceId, parsed.data.version) })
    }
    if (mode === 'pressure') {
      const removeBranch = 'deleteMergedBranch' in parsed.data && parsed.data.deleteMergedBranch === true
      const record = await service.reclaimPressure(workspaceId, parsed.data.version, removeBranch)
      return jsonResponse({ workspaceId, reclaimed: record.reclamation?.status === 'reclaimed',
        ...(removeBranch ? { branchKept: record.reclamation?.branchKept } : {}) })
    }
    const record = mode === 'legacy'
      ? await service.cleanupIntegrated(workspaceId, parsed.data.version)
      : await service.reclaim(workspaceId, parsed.data.version)
    return jsonResponse({ record })
  } catch (error) {
    return serviceError(error)
  }
}

export async function keepTaskWorkspaceResponse(
  service: TaskWorkspaceService,
  request: Request,
  workspaceId: string
): Promise<JsonResponse> {
  const parsed = KeepTaskWorkspaceRequestSchema.safeParse(await request.json().catch(() => undefined))
  if (!parsed.success) return ERRORS.validation('invalid keep request', parsed.error.issues)
  try {
    return jsonResponse({ record: await service.setReclaimKeep(workspaceId, parsed.data.keep) })
  } catch (error) {
    return serviceError(error)
  }
}

/** GET /v1/task-workspaces/preserved-branches?repo=... */
export async function preservedBranchesResponse(
  service: TaskWorkspaceService,
  request: Request
): Promise<JsonResponse> {
  const repo = new URL(request.url).searchParams.get('repo')
  if (!repo) return ERRORS.validation('missing repo query parameter')
  return jsonResponse({ branches: await service.preservedBranches(repo) })
}
