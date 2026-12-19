import { randomUUID } from 'node:crypto'
import { RemoteApi, type RemoteClient, type DeviceIdentity } from '@kun/remote-protocol'

/** Rejects cancelled or stalled work even when its transport ignores abort. */
export async function sessionOperation<T>(operation: () => Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) throw new Error('ACCOUNT_CHANGED')
  let timer: ReturnType<typeof setTimeout> | undefined
  let abort = () => {}
  try {
    return await Promise.race([
      Promise.resolve().then(() => {
        if (signal.aborted) throw new Error('ACCOUNT_CHANGED')
        return operation()
      }),
      new Promise<never>((_, reject) => {
        abort = () => reject(new Error('ACCOUNT_CHANGED'))
        signal.addEventListener('abort', abort, { once: true })
        timer = setTimeout(() => reject(new Error('CONNECTION_UNAVAILABLE')), 15000)
      })
    ])
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', abort)
  }
}

export function createHostApi(deps: {
  origin: string
  fetch: typeof fetch
  identity: DeviceIdentity
  signal: AbortSignal
  token(force: boolean): Promise<string | null>
  afterCancelledEnable(authorization: string): void
}) {
  return new RemoteApi({
    origin: deps.origin,
    relayRouting: deps.origin === 'https://api-kun-server.com',
    token: () => deps.token(false),
    refreshToken: () => deps.token(true),
    identity: async () => deps.identity,
    fetch: (input, init) => {
      const signal = init?.signal ? AbortSignal.any([deps.signal, init.signal]) : deps.signal
      return sessionOperation(async () => {
        const response = await deps.fetch(input, { ...init, signal })
        if (signal.aborted) {
          const authorization = new Headers(init?.headers).get('Authorization')
          if (String(input).endsWith('/devices/enabled') &&
              init?.body === JSON.stringify({ enabled: true }) && authorization?.startsWith('Bearer '))
            deps.afterCancelledEnable(authorization.slice(7))
          await response.body?.cancel().catch(() => {})
        }
        return response
      }, signal)
    }
  })
}

/** A bounded cleanup attempt with the ending session's fixed credentials. */
export async function disableHost(deps: {
  origin: string
  fetch: typeof fetch
  identity: DeviceIdentity
  token: string
}): Promise<boolean> {
  const control = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const api = new RemoteApi({
    origin: deps.origin,
    fetch: deps.fetch,
    identity: async () => deps.identity,
    token: async () => deps.token
  })
  try {
    return await Promise.race([
      api.request('/devices/enabled', 'PUT', { enabled: false }, false, control.signal)
        .then(() => true, () => false),
      new Promise<false>((resolve) => {
        timer = setTimeout(() => {
          control.abort()
          resolve(false)
        }, 5000)
      })
    ])
  } finally {
    clearTimeout(timer)
    control.abort()
  }
}

/** A peer can miss a short presence gap. Ask it to rebuild subscriptions after reconnect. */
export function notifyReconnectedPeers(peers: ReadonlySet<string>, client: Pick<RemoteClient, 'online' | 'send'> | undefined,
  diagnostic?: (code: string) => void) {
  for (const peer of [...peers].slice(0, 16)) {
    if (!client?.online) break
    try {
      client.send({ kind: 'resync_required', id: randomUUID(), dst: peer, payload: { reason: 'host_reconnected' } })
    } catch {
      diagnostic?.('PEER_RESYNC_FAILED')
    }
  }
}
