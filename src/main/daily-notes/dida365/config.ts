import {
  DIDA_DEFAULT_REDIRECT_URI,
  type DidaRegion
} from '../../../shared/daily-notes-dida365'

export type DidaRegionEndpoints = {
  region: DidaRegion
  labelZh: string
  labelEn: string
  authOrigin: string
  apiOrigin: string
  authorizeUrl: string
  tokenUrl: string
  developerPortalUrl: string
}

export const DIDA_OAUTH_SCOPES = 'tasks:read tasks:write'
export const DIDA_OAUTH_TIMEOUT_MS = 5 * 60 * 1000
export const DIDA_REQUEST_TIMEOUT_MS = 20_000
export const DIDA_MIN_REQUEST_INTERVAL_MS = 120
export const DIDA_INBOX_PROJECT_ALIAS = 'inbox'

export const DIDA_REGION_ENDPOINTS: Record<DidaRegion, DidaRegionEndpoints> = {
  dida365: {
    region: 'dida365',
    labelZh: '滴答清单（中国版）',
    labelEn: 'Dida365 (China)',
    authOrigin: 'https://dida365.com',
    apiOrigin: 'https://api.dida365.com',
    authorizeUrl: 'https://dida365.com/oauth/authorize',
    tokenUrl: 'https://dida365.com/oauth/token',
    developerPortalUrl: 'https://developer.dida365.com/manage'
  },
  ticktick: {
    region: 'ticktick',
    labelZh: 'TickTick（国际版）',
    labelEn: 'TickTick (Global)',
    authOrigin: 'https://ticktick.com',
    apiOrigin: 'https://api.ticktick.com',
    authorizeUrl: 'https://ticktick.com/oauth/authorize',
    tokenUrl: 'https://ticktick.com/oauth/token',
    developerPortalUrl: 'https://developer.ticktick.com/manage'
  }
}

export function getDidaRegionEndpoints(region: DidaRegion): DidaRegionEndpoints {
  return DIDA_REGION_ENDPOINTS[region]
}

export type ParsedLoopbackRedirect = {
  redirectUri: string
  host: '127.0.0.1'
  hostname: string
  port: number
  pathname: string
}

/**
 * Validates and normalizes a desktop loopback OAuth redirect URI.
 * Only `http://127.0.0.1:<port>/...` or `http://localhost:<port>/...` are accepted
 * so the local callback server never binds externally or accepts arbitrary schemes.
 */
export function parseLoopbackRedirectUri(raw?: string): ParsedLoopbackRedirect {
  const value = (raw?.trim() || DIDA_DEFAULT_REDIRECT_URI)
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    throw new Error('invalid_redirect_uri')
  }
  if (parsed.protocol !== 'http:') throw new Error('invalid_redirect_uri')
  const hostname = parsed.hostname.toLowerCase()
  if (hostname !== '127.0.0.1' && hostname !== 'localhost') {
    throw new Error('invalid_redirect_uri')
  }
  const port = parsed.port ? Number(parsed.port) : 80
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new Error('invalid_redirect_uri')
  }
  const pathname = parsed.pathname || '/'
  return {
    redirectUri: `${parsed.protocol}//${hostname}:${port}${pathname}`,
    host: '127.0.0.1',
    hostname,
    port,
    pathname
  }
}
