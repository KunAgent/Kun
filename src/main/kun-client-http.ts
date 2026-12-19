import { app, net } from 'electron'
import { desktopClientHeaders } from '../../kun/src/shared/client-headers'

export function kunClientHeaders(url: string): Record<string, string> {
  return desktopClientHeaders(url, () => app.getVersion())
}

/** Injection point shared by the account, sync, remote and asset clients.
 * Keep Electron's proxy handling. Never patch global fetch or the browser session. */
export const electronFetch: typeof fetch = (input, init) => net.fetch(input instanceof URL ? input.href : input, init)

export function kunTransport(fetcher: typeof fetch): typeof fetch {
  return (input, init) => {
    const request = input instanceof URL ? input.href : input
    const metadata = kunClientHeaders(typeof request === 'string' ? request : request.url)
    if (!metadata['X-Kun-Version']) return fetcher(request, init)
    const headers = new Headers(init?.headers ?? (typeof request === 'string' ? undefined : request.headers))
    for (const [key, value] of Object.entries(metadata)) headers.set(key, value)
    return fetcher(request, { ...init, headers, redirect: init?.redirect === 'manual' ? 'manual' : 'error' })
  }
}

export const kunFetch = kunTransport(electronFetch)
