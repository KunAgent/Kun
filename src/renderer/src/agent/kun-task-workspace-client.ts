import type {
  ChangeRequestStatus,
  CreateChangeRequestRequest,
  CreateTaskWorkspaceRequest,
  PreservedBranchesResponse,
  TaskWorkspaceAttribution,
  TaskWorkspaceDiffFileResponse,
  TaskWorkspaceDiffListResponse,
  TaskWorkspaceDiscardPreview,
  TaskWorkspaceIntegrateMode,
  TaskWorkspaceIntegratePreviewResponse,
  TaskWorkspaceIntegrateResponse,
  TaskWorkspaceListResponse,
  TaskWorkspaceRecordResponse,
  TaskWorkspaceReclaimPreviewResponse
} from '@shared/task-workspace'
import { KUN_TASK_WORKSPACES_PATH, kunTaskWorkspacePath } from '@shared/kun-endpoints'
import { runtimeErrorToError } from '@shared/runtime-error'
import { buildQuery } from './kun-query'
import { rendererRuntimeClient } from './runtime-client'
import { readRuntimeError, readRuntimeJson } from './kun-runtime-services'

/**
 * /v1/task-workspaces client surface: bound
 * workspace lookup plus the review diff endpoints consumed by the review
 * panel. Standalone client the provider delegates to for the file gate.
 */
export function createKunTaskWorkspaceClient() {
  const get = async <T>(path: string, fallback: string): Promise<T> => {
    const response = await rendererRuntimeClient.runtimeRequest(path, 'GET')
    if (!response.ok) {
      throw runtimeErrorToError(readRuntimeError(response.body, fallback))
    }
    return readRuntimeJson<T>(response.body, 'runtime returned an invalid response')
  }

  const post = async <T>(path: string, body: unknown, fallback: string): Promise<T> => {
    const response = await rendererRuntimeClient.runtimeRequest(path, 'POST', JSON.stringify(body))
    if (!response.ok) {
      throw runtimeErrorToError(readRuntimeError(response.body, fallback))
    }
    return readRuntimeJson<T>(response.body, 'runtime returned an invalid response')
  }

  return {
    /** Workspaces bound to a thread (ownerThreadId or unitId match). */
    listTaskWorkspaces(options: {
      boundThreadId?: string
      ownerThreadId?: string
    } = {}): Promise<TaskWorkspaceListResponse> {
      const query = buildQuery({
        boundThreadId: options.boundThreadId,
        ownerThreadId: options.ownerThreadId
      })
      return get(
        `${KUN_TASK_WORKSPACES_PATH}${query}`,
        'failed to load task workspaces'
      )
    },

    /**
     * New task workspace for a composer-picked isolation. Returns the
     * `creating` record immediately; readiness arrives via `task_workspace`.
     */
    createTaskWorkspace(
      input: CreateTaskWorkspaceRequest
    ): Promise<TaskWorkspaceRecordResponse> {
      return post(
        KUN_TASK_WORKSPACES_PATH,
        input,
        'failed to create task workspace'
      )
    },

    retryTaskWorkspace(workspaceId: string): Promise<TaskWorkspaceRecordResponse> {
      return post(kunTaskWorkspacePath(workspaceId, '/retry'), {}, 'failed to retry task workspace')
    },

    /** Per-file diff stats after a fresh capture. */
    getTaskWorkspaceDiff(workspaceId: string): Promise<TaskWorkspaceDiffListResponse> {
      return get(
        kunTaskWorkspacePath(workspaceId, '/diff'),
        'failed to load task workspace diff'
      )
    },

    /** One file's patch plus old/new texts (stats only when binary/large). */
    getTaskWorkspaceDiffFile(
      workspaceId: string,
      path: string
    ): Promise<TaskWorkspaceDiffFileResponse> {
      const query = buildQuery({ path })
      return get(
        `${kunTaskWorkspacePath(workspaceId, '/diff/file')}${query}`,
        'failed to load task workspace file diff'
      )
    },

    /** Per-line AI authorship for the file's current content. */
    getTaskWorkspaceAttribution(
      workspaceId: string,
      path: string
    ): Promise<TaskWorkspaceAttribution> {
      const query = buildQuery({ path })
      return get(
        `${kunTaskWorkspacePath(workspaceId, '/attribution')}${query}`,
        'failed to load line attribution'
      )
    },

    /** Forge availability + persisted/fresh PR snapshot. */
    getChangeRequest(workspaceId: string): Promise<ChangeRequestStatus> {
      return get(
        kunTaskWorkspacePath(workspaceId, '/change-request'),
        'failed to load the change request'
      )
    },

    /** Push the workspace branch and open a PR (GitHub + `gh` only). */
    createChangeRequest(
      workspaceId: string,
      input: CreateChangeRequestRequest = {}
    ): Promise<{ request: ChangeRequestStatus['request'] }> {
      return post(
        kunTaskWorkspacePath(workspaceId, '/change-request'),
        input,
        'failed to create the change request'
      )
    },

    /** Read-only availability for the review primary action. */
    getTaskWorkspaceIntegratePreview(
      workspaceId: string
    ): Promise<TaskWorkspaceIntegratePreviewResponse> {
      return get(
        kunTaskWorkspacePath(workspaceId, '/integrate-preview'),
        'failed to load integrate preview'
      )
    },

    /** Integrate the worktree back into its source checkout (user action). */
    integrateTaskWorkspace(
      workspaceId: string,
      mode: TaskWorkspaceIntegrateMode,
      previewToken?: string
    ): Promise<TaskWorkspaceIntegrateResponse> {
      return post(
        kunTaskWorkspacePath(workspaceId, '/integrate'),
        { mode, ...(previewToken ? { previewToken } : {}) },
        'failed to integrate task workspace'
      )
    },

    getTaskWorkspace(workspaceId: string): Promise<TaskWorkspaceRecordResponse> {
      return get(kunTaskWorkspacePath(workspaceId), 'failed to load task workspace')
    },

    previewTaskWorkspaceReclaim(workspaceId: string): Promise<TaskWorkspaceReclaimPreviewResponse> {
      return get(kunTaskWorkspacePath(workspaceId, '/reclaim-preview'), 'failed to check task workspace reclamation')
    },

    reclaimTaskWorkspace(workspaceId: string, version: string): Promise<TaskWorkspaceRecordResponse> {
      return post(kunTaskWorkspacePath(workspaceId, '/reclaim'), { version }, 'failed to reclaim task workspace')
    },

    keepTaskWorkspace(workspaceId: string, keep: boolean): Promise<TaskWorkspaceRecordResponse> {
      return post(kunTaskWorkspacePath(workspaceId, '/reclaim-keep'), { keep }, 'failed to update workspace retention')
    },

    /**
     * Damage preview for the discard confirmation dialog: POSTs without
     * `confirm`, reading the 409 `{ uncommittedFiles, unpushedCommits }`.
     */
    async previewTaskWorkspaceDiscard(
      workspaceId: string
    ): Promise<TaskWorkspaceDiscardPreview> {
      const response = await rendererRuntimeClient.runtimeRequest(
        kunTaskWorkspacePath(workspaceId, '/discard'), 'POST', '{}'
      )
      if (response.status === 409) {
        const body = readRuntimeJson<{ preview: TaskWorkspaceDiscardPreview }>(
          response.body, 'runtime returned an invalid discard preview'
        )
        const preview = body?.preview
        if (preview && typeof preview.version === 'string' && preview.version.trim() &&
            Number.isSafeInteger(preview.uncommittedFiles) && preview.uncommittedFiles >= 0 &&
            Number.isSafeInteger(preview.unpushedCommits) && preview.unpushedCommits >= 0) return preview
      }
      throw runtimeErrorToError(readRuntimeError(response.body, 'failed to preview discard'))
    },

    /** Force-remove the worktree + branch only for an explicitly reviewed version. */
    async discardTaskWorkspace(workspaceId: string, version?: string): Promise<TaskWorkspaceRecordResponse> {
      if (typeof version !== 'string' || !version.trim()) throw new Error('Discard preview version is required')
      return post(
        kunTaskWorkspacePath(workspaceId, '/discard'),
        { confirm: true, version },
        'failed to discard task workspace'
      )
    },

    /** Non-force worktree removal after a successful integrate. */
    cleanupTaskWorkspace(workspaceId: string): Promise<TaskWorkspaceRecordResponse> {
      return post(
        kunTaskWorkspacePath(workspaceId, '/cleanup'),
        {},
        'failed to clean up task workspace'
      )
    },

    /** Branches cleanup declined to delete; users review them. */
    listPreservedBranches(repoRoot: string): Promise<PreservedBranchesResponse> {
      return get(
        `${KUN_TASK_WORKSPACES_PATH}/preserved-branches${buildQuery({ repo: repoRoot })}`,
        'failed to load preserved branches'
      )
    }
  }
}

