import { setTimeout as delayRequestRetry } from 'node:timers/promises'
import { homedir } from 'node:os'
import { isLoopbackHost } from '../server/loopback-host.js'
import { defaultKunControlDir, type ManagerDiscoveryRecord } from './manager-discovery.js'

import {
  isManagerPersistenceRejection,
  managerErrorCode,
  ServiceManagerHttpError,
  ServiceManagerTransportError
} from './usage-errors.js'
import { UnadmittedTurnWrite, resumeUnadmittedTurnWrite, waitForManagerPersistence } from './manager-persistence-retry.js'
import type { ServiceManagerConnection } from './manager-client.js'
import { openManagerRequestSignal } from './manager-client-lifetime.js'
import { fetchManagerData } from './in-process-manager-transport.js'

export type ManagerRequestOptions = {
  method?: string
  body?: unknown
  fetch?: typeof fetch
  timeoutMs?: number
  signal?: AbortSignal
  /** Explicitly read-only RPCs may retry after an ambiguous socket failure. */
  retrySafe?: boolean
  /** Only for RPCs that reject with manager_persistence_degraded before execution. */
  retryRejectedMutation?: boolean | 'fenced-turn'
  /** Bounded transport attempts, only useful for reads or deduplicated writes. */
  maxAttempts?: number
}

export async function requestManagerJson(
  manager: ServiceManagerConnection,
  path: string,
  options: ManagerRequestOptions
): Promise<unknown> {
  // The desktop can rebind its shared connection object after replacement.
  // A parked write must never follow that object to a different endpoint.
  if (options.retryRejectedMutation === 'fenced-turn') manager = { discovery: manager.discovery }
  const deadline = Date.now() + 5 * 60_000
  for (let rejection = 0; ; rejection++) {
    try {
      return await performManagerRequest(manager, path, options, requireManagerJson, true)
    } catch (error) {
      if (!(error instanceof UnadmittedTurnWrite)) throw error
      const wait = openManagerRequestSignal(options.signal, Math.max(1, deadline - Date.now()))
      try {
        const body = await resumeUnadmittedTurnWrite(error, manager.discovery, rejection, deadline,
          options.timeoutMs ?? 5_000, wait.signal, options.fetch ?? fetch)
        options = { ...options, body }
      } finally {
        wait.dispose()
      }
    }
  }
}

export async function requestManagerResponse(
  manager: ServiceManagerConnection,
  path: string,
  options: ManagerRequestOptions
): Promise<Response> {
  // The caller still reads this body, so its signal stays linked until the
  // request timeout instead of being released when the headers arrive.
  return performManagerRequest(manager, path, options, async (response) => response, false)
}

// Only report static routes. Never include query strings, document keys or IDs
// in a timeout that may be persisted to the conversation.
function managerOperation(method: string, path: string): string {
  const route = path.split(/[?#]/u, 1)[0]
  const lease = /^\/v1\/leases\/threads\/[^/]+(\/(?:acquire|renew|release))?$/u.exec(route)
  if (lease) return `${method} /v1/leases/threads/:id${lease[1] ?? ''}`
  if (route.startsWith('/v1/documents/')) return `${method} /v1/documents/:key`
  if (/^\/v1\/(?:manager\/[a-z-]+|data\/(?:thread|session|graph|memory|artifact|attachment)\/[a-zA-Z-]+)$/u.test(route)) {
    return `${method} ${route}`
  }
  if (route.startsWith('/v1/runtimes/')) return `${method} /v1/runtimes/:flavor`
  return `${method} /v1/:other`
}

async function performManagerRequest<T>(
  manager: ServiceManagerConnection,
  path: string,
  options: ManagerRequestOptions,
  consume: (response: Response) => Promise<T>,
  releaseOnSuccess: boolean
): Promise<T> {
  const method = (options.method ?? 'GET').toUpperCase()
  const retrySafe = options.retrySafe === true || method === 'GET' || method === 'HEAD'
  // All attempts share the original budget. A cancelled request never retries.
  let attempts = 0
  const request = openManagerRequestSignal(options.signal, options.timeoutMs ?? 5_000, {
    operation: managerOperation(method, path), attempt: () => attempts
  })
  try {
    const result = await performManagerAttempts(manager, path, method, retrySafe, options, consume, request.signal, (url, init) => {
      attempts += 1
      if (!options.fetch && path.startsWith('/v1/leases/threads/')) {
        return fetchManagerData(url, init, manager.discovery.managerToken)
      }
      return (options.fetch ?? fetch)(url, init)
    })
    if (releaseOnSuccess) request.dispose()
    return result
  } catch (error) {
    request.dispose()
    throw error
  }
}

async function performManagerAttempts<T>(
  manager: ServiceManagerConnection,
  path: string,
  method: string,
  retrySafe: boolean,
  options: ManagerRequestOptions,
  consume: (response: Response) => Promise<T>,
  signal: AbortSignal,
  fetchImpl: (url: string, init: RequestInit) => Promise<Response>
): Promise<T> {
  const body = options.body === undefined ? undefined : JSON.stringify(options.body)
  const maxAttempts = Math.min(5, Math.max(1, Math.floor(options.maxAttempts ?? 3)))
  const deadline = Date.now() + (options.timeoutMs ?? 5_000)
  let rejected = 0
  let attempt = 0
  for (;;) {
    signal.throwIfAborted()
    let receivedResponse = false
    try {
      const response = await fetchImpl(`${manager.discovery.baseUrl}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${manager.discovery.managerToken}`,
          ...(body === undefined ? {} : { 'content-type': 'application/json' })
        },
        ...(body === undefined ? {} : { body }),
        signal
      })
      receivedResponse = true
      return await consume(response)
    } catch (error) {
      if (options.retryRejectedMutation && isManagerPersistenceRejection(error)) {
        // Never extend the replay window after even one ambiguous transport
        // attempt. Its original request could still be executing on the server.
        if (options.retryRejectedMutation === 'fenced-turn' && attempt === 0 && body) {
          signal.throwIfAborted()
          throw new UnadmittedTurnWrite(error, body)
        }
        await waitForManagerPersistence(error, rejected++, deadline, signal)
        continue
      }
      const failure = classifyManagerTransportError(error)
      if (signal.aborted || attempt + 1 >= maxAttempts || !(failure instanceof ServiceManagerTransportError) ||
        (!retrySafe && (receivedResponse || failure.kind !== 'connection_refused'))) throw failure
      // Stay on the authenticated Manager instance. A new Manager requires
      // ownership/lease recovery, never a blind data-plane endpoint swap.
      await delayRequestRetry(100 * (2 ** attempt), undefined, { signal })
      attempt += 1
    }
  }
}

export async function requireManagerJson(response: Response): Promise<unknown> {
  if (!response.ok) {
    const body = await response.text().catch(() => '')
    const detail = body.slice(0, 1_024)
    throw new ServiceManagerHttpError(
      response.status,
      managerErrorCode(body),
      `Kun Service Manager request failed with HTTP ${response.status}: ${detail}`,
      detail
    )
  }
  return response.json()
}

function classifyManagerTransportError(error: unknown): Error {
  if (!(error instanceof Error)) return new Error(String(error))
  const causeCode = (error.cause as NodeJS.ErrnoException | undefined)?.code
  const code = String((error as NodeJS.ErrnoException).code ?? causeCode ?? '')
  if (code === 'ECONNREFUSED') {
    return managerTransportError('connection_refused', code, error)
  }
  if (error.name === 'TimeoutError' || error.name === 'AbortError' || code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT' || code === 'UND_ERR_HEADERS_TIMEOUT' || code === 'UND_ERR_BODY_TIMEOUT') {
    return managerTransportError('timeout', code, error)
  }
  if (code === 'ECONNRESET' || code === 'EPIPE' || code === 'UND_ERR_SOCKET') {
    return managerTransportError('socket_closed', code, error)
  }
  return error
}

function managerTransportError(
  kind: import('./usage-errors.js').ServiceManagerTransportKind,
  code: string,
  cause: Error
): ServiceManagerTransportError {
  return new ServiceManagerTransportError(kind,
    `Kun Service Manager connection failed (${kind}${code ? `; ${code}` : ''}).`, { cause })
}

export function safeManagerUrl(record: ManagerDiscoveryRecord): boolean {
  try {
    const url = new URL(record.baseUrl)
    return url.protocol === 'http:' &&
      isLoopbackHost(url.hostname) &&
      isLoopbackHost(record.host) &&
      Number(url.port || '80') === record.port &&
      (url.pathname === '/' || url.pathname === '') &&
      url.username === '' &&
      url.password === ''
  } catch {
    return false
  }
}

export function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return String((error as { code?: unknown })?.code ?? '') === 'EPERM'
  }
}

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export function defaultManagerControlDirForTests(home = homedir()): string {
  return defaultKunControlDir(home)
}
