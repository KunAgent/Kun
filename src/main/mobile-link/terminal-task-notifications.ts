import { createHash } from 'node:crypto'
import type { RemoteApi } from '@kun/remote-protocol'
import { hasKunAccountSession } from '../../shared/kun-account'
import type { ArtAccountAccess } from '../art-assets/account-access'
import { sessionOperation } from './lifecycle'

const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
const reported = new WeakMap<RemoteApi, Set<string>>()

type TaskTarget = {
  api: RemoteApi
  account: ArtAccountAccess
  owner: string
  controllerId: string
  grantId: string
  grant: AbortSignal
  remaining(): number
}

/** Called only by the terminal engine for an observed task, never by the output stream.
 * The original host API and grant survive socket loss but not account or permission changes. */
export function terminalTaskNotifier({ api, account, owner, controllerId, grantId, grant, remaining }: TaskTarget) {
  if (!UUID.test(controllerId) || !UUID.test(grantId)) return undefined
  return (sessionId: string, exitCode: number): void => {
    const ttl = remaining()
    if (grant.aborted || !(ttl > 0) || typeof sessionId !== 'string' ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(sessionId) || !Number.isSafeInteger(exitCode)) return
    // One final status per host session, even across attach or duplicate exit callbacks.
    const eventId = 'terminal_' + createHash('sha256').update(sessionId).digest('hex')
    const seen = reported.get(api) ?? new Set<string>()
    if (seen.has(eventId)) return
    seen.add(eventId)
    if (seen.size > 256) seen.delete(seen.values().next().value!)
    reported.set(api, seen)
    const signal = AbortSignal.any([grant, AbortSignal.timeout(Math.min(15000, Math.floor(ttl)))])
    void sessionOperation(() => account.getState(), signal).then(async state => {
      if (signal.aborted || !(remaining() > 0) || !hasKunAccountSession(state) || state.user?.id !== owner) return
      await api.request('/notifications/events', 'POST', {
        controllerId, grantId, eventId, resourceId: sessionId, resourceKind: 'terminal',
        kind: exitCode === 0 ? 'completed' : 'failed'
      }, false, signal)
    }).catch(() => {
      // Never forward provider errors to the terminal or log request contents.
      seen.delete(eventId)
    })
  }
}
