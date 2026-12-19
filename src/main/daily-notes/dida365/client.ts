import type { DidaRegion } from '../../../shared/daily-notes-dida365'
import {
  DIDA_INBOX_PROJECT_ALIAS,
  DIDA_MIN_REQUEST_INTERVAL_MS,
  DIDA_REQUEST_TIMEOUT_MS,
  getDidaRegionEndpoints
} from './config'

export type DidaProject = {
  id: string
  name: string
  color?: string
  sortOrder?: number
  closed?: boolean
  groupId?: string
  viewMode?: string
  permission?: string
  kind?: string
}

export type DidaChecklistItem = {
  id?: string
  title: string
  status: number // 0 = normal, 1 or 2 = completed
  completedTime?: string
  isAllDay?: boolean
  sortOrder?: number
  startDate?: string
  timeZone?: string
}

export type DidaTask = {
  id: string
  projectId: string
  title: string
  isAllDay?: boolean
  completedTime?: string
  content?: string
  desc?: string
  dueDate?: string
  items?: DidaChecklistItem[]
  priority?: number // 0 = none, 1 = low, 3 = medium, 5 = high
  reminders?: string[]
  repeatFlag?: string
  sortOrder?: number
  startDate?: string
  status?: number // 0 = normal, 2 = completed
  timeZone?: string
  tags?: string[]
  kind?: string
  modifiedTime?: string
  etag?: string
  parentId?: string
  [extra: string]: unknown
}

export type DidaProjectData = {
  project?: DidaProject
  tasks: DidaTask[]
  columns?: Array<{ id: string; projectId: string; name: string; sortOrder?: number }>
}

export type DidaTaskMutationPayload = {
  id?: string
  projectId?: string
  title: string
  content?: string
  desc?: string
  isAllDay?: boolean
  startDate?: string | null
  dueDate?: string | null
  timeZone?: string
  reminders?: string[]
  repeatFlag?: string
  priority?: number
  sortOrder?: number
  items?: DidaChecklistItem[]
  tags?: string[]
  status?: number
  kind?: string
}

export type DidaCompletedTasksResult = {
  supported: boolean
  tasks: DidaTask[]
}

export class DidaApiError extends Error {
  constructor(
    readonly code: 'unauthorized' | 'rate_limited' | 'not_found' | 'unsupported' | 'network' | 'http_error',
    readonly status: number,
    message: string,
    readonly retryAfterMs?: number
  ) {
    super(message)
    this.name = 'DidaApiError'
  }
}

export type DidaClientOptions = {
  region: DidaRegion
  getAccessToken: () => Promise<string>
  fetchImpl?: typeof fetch
  minRequestIntervalMs?: number
  timeoutMs?: number
}

function parseRetryAfter(header: string | null): number | undefined {
  if (!header) return undefined
  const seconds = Number(header)
  if (Number.isFinite(seconds) && seconds > 0) return Math.ceil(seconds * 1000)
  const dateMs = Date.parse(header)
  if (Number.isFinite(dateMs) && dateMs > Date.now()) return dateMs - Date.now()
  return undefined
}

function extractTaskArray(payload: unknown): DidaTask[] {
  if (Array.isArray(payload)) return payload as DidaTask[]
  if (payload && typeof payload === 'object') {
    const record = payload as Record<string, unknown>
    if (Array.isArray(record.tasks)) return record.tasks as DidaTask[]
    if (Array.isArray(record.data)) return record.data as DidaTask[]
  }
  return []
}

export class DidaClient {
  private readonly apiOrigin: string
  private readonly fetchImpl: typeof fetch
  private readonly minIntervalMs: number
  private readonly timeoutMs: number
  private queue: Promise<unknown> = Promise.resolve()
  private lastRequestAt = 0

  constructor(private readonly options: DidaClientOptions) {
    this.apiOrigin = getDidaRegionEndpoints(options.region).apiOrigin
    this.fetchImpl = options.fetchImpl ?? fetch
    this.minIntervalMs = options.minRequestIntervalMs ?? DIDA_MIN_REQUEST_INTERVAL_MS
    this.timeoutMs = options.timeoutMs ?? DIDA_REQUEST_TIMEOUT_MS
  }

  private schedule<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.queue
      .catch(() => undefined)
      .then(async () => {
        if (this.minIntervalMs > 0 && this.lastRequestAt > 0) {
          const wait = this.minIntervalMs - (Date.now() - this.lastRequestAt)
          if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait))
        }
        this.lastRequestAt = Date.now()
        return operation()
      })
    this.queue = run.catch(() => undefined)
    return run
  }

  private async request<T>(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    body?: unknown,
    signal?: AbortSignal
  ): Promise<T> {
    return this.schedule(async () => {
      const token = await this.options.getAccessToken()
      const timeoutSignal = AbortSignal.timeout(this.timeoutMs)
      const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal
      let response: Response
      try {
        response = await this.fetchImpl(`${this.apiOrigin}${path}`, {
          method,
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/json',
            ...(body !== undefined ? { 'Content-Type': 'application/json' } : {})
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
          signal: combinedSignal
        })
      } catch (error) {
        if (signal?.aborted) throw error
        throw new DidaApiError('network', 0, error instanceof Error ? error.message : 'Network error')
      }

      if (response.status === 401 || response.status === 403) {
        throw new DidaApiError('unauthorized', response.status, `Dida API unauthorized (${response.status})`)
      }
      if (response.status === 429) {
        throw new DidaApiError(
          'rate_limited',
          429,
          'Dida API rate limit exceeded',
          parseRetryAfter(response.headers.get('retry-after')) ?? 60_000
        )
      }
      if (response.status === 404) {
        throw new DidaApiError('not_found', 404, `Dida resource not found: ${path}`)
      }
      if (response.status === 405 || response.status === 501) {
        throw new DidaApiError('unsupported', response.status, `Dida endpoint unsupported: ${path}`)
      }
      if (!response.ok) {
        const detail = await response.text().catch(() => '')
        throw new DidaApiError(
          'http_error',
          response.status,
          `Dida API error (${response.status})${detail ? `: ${detail.slice(0, 200)}` : ''}`
        )
      }
      if (response.status === 204) return undefined as T
      const text = await response.text()
      if (!text.trim()) return undefined as T
      return JSON.parse(text) as T
    })
  }

  async listProjects(signal?: AbortSignal): Promise<DidaProject[]> {
    const payload = await this.request<DidaProject[] | undefined>('GET', '/open/v1/project', undefined, signal)
    return Array.isArray(payload) ? payload : []
  }

  async getProjectData(projectId: string, signal?: AbortSignal): Promise<DidaProjectData> {
    const encoded = encodeURIComponent(projectId)
    const payload = await this.request<Partial<DidaProjectData> | undefined>(
      'GET',
      `/open/v1/project/${encoded}/data`,
      undefined,
      signal
    )
    return {
      project: payload?.project,
      tasks: Array.isArray(payload?.tasks) ? payload.tasks : [],
      columns: Array.isArray(payload?.columns) ? payload.columns : undefined
    }
  }

  async getInboxData(signal?: AbortSignal): Promise<DidaProjectData> {
    return this.getProjectData(DIDA_INBOX_PROJECT_ALIAS, signal)
  }

  async createProject(input: { name: string; color?: string; viewMode?: string; kind?: string }, signal?: AbortSignal): Promise<DidaProject> {
    return this.request<DidaProject>('POST', '/open/v1/project', input, signal)
  }

  async updateProject(projectId: string, input: { name?: string; color?: string; viewMode?: string }, signal?: AbortSignal): Promise<DidaProject> {
    return this.request<DidaProject>('POST', `/open/v1/project/${encodeURIComponent(projectId)}`, input, signal)
  }

  async getTask(projectId: string, taskId: string, signal?: AbortSignal): Promise<DidaTask | null> {
    try {
      const payload = await this.request<DidaTask | undefined>(
        'GET',
        `/open/v1/project/${encodeURIComponent(projectId)}/task/${encodeURIComponent(taskId)}`,
        undefined,
        signal
      )
      return payload && typeof payload.id === 'string' ? payload : null
    } catch (error) {
      if (error instanceof DidaApiError && error.code === 'not_found') return null
      throw error
    }
  }

  async createTask(payload: DidaTaskMutationPayload, signal?: AbortSignal): Promise<DidaTask> {
    return this.request<DidaTask>('POST', '/open/v1/task', payload, signal)
  }

  async updateTask(taskId: string, payload: DidaTaskMutationPayload, signal?: AbortSignal): Promise<DidaTask> {
    return this.request<DidaTask>('POST', `/open/v1/task/${encodeURIComponent(taskId)}`, {
      ...payload,
      id: taskId
    }, signal)
  }

  async completeTask(projectId: string, taskId: string, signal?: AbortSignal): Promise<void> {
    await this.request<void>(
      'POST',
      `/open/v1/project/${encodeURIComponent(projectId)}/task/${encodeURIComponent(taskId)}/complete`,
      undefined,
      signal
    )
  }

  async deleteTask(projectId: string, taskId: string, signal?: AbortSignal): Promise<void> {
    await this.request<void>(
      'DELETE',
      `/open/v1/project/${encodeURIComponent(projectId)}/task/${encodeURIComponent(taskId)}`,
      undefined,
      signal
    )
  }

  /**
   * Fetches completed task history across selected projects within `[startDate, endDate]`.
   * Probing strategy handles API v1 variance across Dida365 / TickTick deployments:
   * 1) `POST /open/v1/task/completed` (batch body)
   * 2) Fallback per-project `GET /open/v1/project/{projectId}/task/completed`
   * Returns `{ supported: false, tasks: [] }` gracefully if neither endpoint is enabled.
   */
  async listCompletedTasks(input: {
    projectIds: string[]
    startDate: string
    endDate: string
    signal?: AbortSignal
  }): Promise<DidaCompletedTasksResult> {
    const projectIds = [...new Set(input.projectIds.filter(Boolean))]
    if (projectIds.length === 0) return { supported: true, tasks: [] }

    try {
      const payload = await this.request<unknown>(
        'POST',
        '/open/v1/task/completed',
        {
          projectIds,
          startDate: input.startDate,
          endDate: input.endDate
        },
        input.signal
      )
      return { supported: true, tasks: extractTaskArray(payload) }
    } catch (error) {
      if (!(error instanceof DidaApiError) || (error.code !== 'not_found' && error.code !== 'unsupported')) {
        throw error
      }
    }

    const collected: DidaTask[] = []
    let anySupported = false
    const query = new URLSearchParams({ from: input.startDate, to: input.endDate }).toString()
    for (const projectId of projectIds) {
      try {
        const payload = await this.request<unknown>(
          'GET',
          `/open/v1/project/${encodeURIComponent(projectId)}/task/completed?${query}`,
          undefined,
          input.signal
        )
        anySupported = true
        collected.push(...extractTaskArray(payload))
      } catch (error) {
        if (error instanceof DidaApiError && (error.code === 'not_found' || error.code === 'unsupported')) {
          if (error.code === 'unsupported' || (!anySupported && projectId !== DIDA_INBOX_PROJECT_ALIAS)) {
            break
          }
          continue
        }
        throw error
      }
    }
    return { supported: anySupported, tasks: collected }
  }
}
