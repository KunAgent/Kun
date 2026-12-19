import type { Cookie, Cookies, CookiesSetDetails } from 'electron'
import { getDomain } from 'tldts'
import { normalizeDevPreviewUrlInput } from '../../shared/dev-preview-url'
import type { DevPreviewCookieResult } from '../../shared/dev-preview-cookies'

export type CookieSite = {
  origin: string
  hostname: string
  hostKeys: string[]
}

// Host-only cookies match just this hostname. Dotted keys may be inherited
// from a parent up to (and including) the registrable domain.
export function cookieSite(url: string): CookieSite | undefined {
  const normalized = normalizeDevPreviewUrlInput(url)
  if (!normalized || !url.startsWith('https://')) return
  const { origin, hostname } = new URL(normalized)
  if (hostname.endsWith('.')) return
  const domain = getDomain(hostname, { allowPrivateDomains: true, extractHostname: false })
  if (!domain) return
  const hostKeys = [hostname]
  const labels = hostname.split('.')
  const parentCount = labels.length - domain.split('.').length
  for (let index = 0; index <= parentCount; index++) {
    hostKeys.push('.' + labels.slice(index).join('.'))
  }
  return { origin, hostname, hostKeys }
}

export type SiteCookie = Required<Pick<Cookie,
  'name' | 'value' | 'domain' | 'path' | 'secure' | 'httpOnly' | 'sameSite'
>> & Pick<Cookie, 'expirationDate'>

export function matchesSite(site: CookieSite, cookie: SiteCookie): boolean {
  if (!site.hostKeys.includes(cookie.domain)) return false
  if (cookie.expirationDate !== undefined && (
    !Number.isFinite(cookie.expirationDate) || cookie.expirationDate <= Date.now() / 1000
  )) return false
  if (!cookie.name || /[\s=;\p{Cc}]/u.test(cookie.name) ||
      /[;\p{Cc}]/u.test(cookie.value) || !cookie.path.startsWith('/') ||
      /[;\p{Cc}]/u.test(cookie.path) || Buffer.byteLength(cookie.name + cookie.value) > 4096) return false
  if (!cookie.secure && (cookie.sameSite === 'no_restriction' || /^__(Secure|Host|Http)-/i.test(cookie.name))) return false
  if (/^__Host-/i.test(cookie.name) && (cookie.domain !== site.hostname || cookie.path !== '/')) return false
  return !/^__(Host-)?Http-/i.test(cookie.name) || cookie.httpOnly
}

function identity(cookie: SiteCookie): string {
  return JSON.stringify([cookie.domain, cookie.path, cookie.name])
}

function details(site: CookieSite, cookie: SiteCookie, expire = false): CookiesSetDetails {
  return {
    url: site.origin + '/',
    name: cookie.name, value: expire ? '' : cookie.value, path: cookie.path,
    ...(cookie.domain.startsWith('.') ? { domain: cookie.domain } : {}),
    secure: cookie.secure, httpOnly: cookie.httpOnly, sameSite: cookie.sameSite,
    ...(expire ? { expirationDate: 1 } : cookie.expirationDate !== undefined
      ? { expirationDate: cookie.expirationDate } : {})
  }
}

// Applying an expired cookie addresses the exact (domain, path, name) tuple.
// Session.clearData would delete sibling sites too. Removing by URL and name
// alone is ambiguous for multiple cookies with the same name.
export async function updateSiteCookies(
  store: Pick<Cookies, 'get' | 'set' | 'flushStore'>,
  site: CookieSite,
  action: 'clear' | SiteCookie[],
  current: () => boolean
): Promise<DevPreviewCookieResult> {
  const previous = new Map<string, SiteCookie>()
  // Electron matches a hostname against cookie domains, across all paths.
  // Passing the parent here loses the host-only entries of the current page.
  for (const row of await store.get({ domain: site.hostname })) {
    if (!row.domain || !site.hostKeys.includes(row.domain)) continue
    const cookie = {
      ...row, domain: row.domain, path: row.path ?? '/',
      secure: Boolean(row.secure), httpOnly: Boolean(row.httpOnly)
    }
    previous.set(identity(cookie), cookie)
  }
  if (!current()) return { status: 'changed' }
  const cookies = action === 'clear' ? [...previous.values()] : action.filter(cookie => matchesSite(site, cookie))
  if (!cookies.length) return { status: 'empty' }
  if (cookies.length > 180 || new Set(cookies.map(identity)).size !== cookies.length) return { status: 'failed' }

  const undo: CookiesSetDetails[] = []
  try {
    for (const cookie of cookies) {
      if (!current()) throw new Error('Page changed')
      const original = previous.get(identity(cookie))
      await store.set(details(site, cookie, action === 'clear'))
      undo.push(details(site, original ?? cookie, !original))
    }
    await store.flushStore()
    if (!current()) throw new Error('Page changed')
    return { status: action === 'clear' ? 'cleared' : 'imported', count: cookies.length }
  } catch {
    // Never clear the partition or include Electron errors (which may echo
    // cookie contents) in the renderer result.
    let restored = true
    for (const entry of undo.reverse()) {
      try { await store.set(entry) } catch { restored = false }
    }
    if (undo.length) {
      try { await store.flushStore() } catch { restored = false }
    }
    return { status: !restored ? 'partial' : current() ? 'failed' : 'changed' }
  }
}
