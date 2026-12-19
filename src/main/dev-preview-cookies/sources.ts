import { lstatSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { basename, dirname } from 'node:path'
import {
  listChromiumCookieDatabaseCandidates,
  readChromiumCookiesForDomainsWithDiagnosis,
  type ChromiumCookieDatabaseCandidate
} from '../../../kun/src/services/chromium-browser-cookies'
import type { CookieSite, SiteCookie } from './site'

export type BrowserProfile = { label: string; candidate: ChromiumCookieDatabaseCandidate }

// Listing only looks at directory entries. Do not probe which sites are
// signed in, and never try another profile after the user makes a choice.
export function browserProfiles(): BrowserProfile[] {
  if (process.platform !== 'darwin') return []
  const profiles = new Map<string, BrowserProfile>()
  for (const candidate of listChromiumCookieDatabaseCandidates()) {
    const { databasePath, browser } = candidate
    const parent = dirname(databasePath)
    const folder = basename(parent) === 'Network' ? dirname(parent) : parent
    const name = basename(folder)
    if (!/^(Default|Profile \d+|user-[\w-]+)$/.test(name) || profiles.has(folder)) continue
    try {
      if (!lstatSync(databasePath).isFile() || !lstatSync(parent).isDirectory() ||
          !lstatSync(folder).isDirectory()) continue
      profiles.set(folder, { label: browser.displayName + '  ·  ' + name, candidate })
    } catch {
      // Missing or inaccessible profile.
    }
  }
  return [...profiles.values()]
}

export async function readSelectedProfile(
  profile: BrowserProfile, site: CookieSite
): Promise<SiteCookie[] | 'locked'> {
  const { cookies, diagnosis } = await readChromiumCookiesForDomainsWithDiagnosis({
    candidates: [profile.candidate],
    siteHostKeys: site.hostKeys
  })
  if (diagnosis.kind === 'decrypt_failed') return 'locked'
  return cookies.flatMap(({ name, value, hostKey, attributes }) =>
    attributes ? [{ name, value, domain: hostKey, ...attributes }] : [])
}

const MAX_FILE_BYTES = 2 * 1024 * 1024

export async function readCookieFile(path: string): Promise<SiteCookie[]> {
  const file = await open(path, 'r')
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.size > MAX_FILE_BYTES) throw new Error('Invalid cookie file')
    const data = Buffer.alloc(stat.size)
    const { bytesRead } = await file.read(data)
    if (bytesRead !== stat.size) throw new Error('Incomplete cookie file')
    return parseCookieFile(data.toString('utf8'))
  } finally {
    await file.close()
  }
}

function jsonCookie(raw: unknown): SiteCookie[] {
  if (!raw || typeof raw !== 'object') return []
  const row = raw as Record<string, unknown>
  if (row.partitionKey != null || row.partitioned || row.partitionKeyOpaque ||
      typeof row.name !== 'string' || typeof row.value !== 'string' ||
      typeof row.domain !== 'string' || typeof row.path !== 'string' ||
      typeof row.httpOnly !== 'boolean' || typeof row.secure !== 'boolean') return []
  const domain = row.domain.toLowerCase()
  const hostOnly = row.hostOnly ?? !domain.startsWith('.')
  if (typeof hostOnly !== 'boolean') return []
  const expires = row.expirationDate ?? row.expires
  if (expires != null && typeof expires !== 'number') return []
  const sameSite = String(row.sameSite ?? 'unspecified').toLowerCase()
  if (!['lax', 'strict', 'none', 'no_restriction', 'unspecified'].includes(sameSite)) return []
  return [{
    name: row.name, value: row.value, path: row.path,
    domain: (hostOnly ? '' : '.') + domain.replace(/^\./, ''),
    secure: row.secure, httpOnly: row.httpOnly,
    sameSite: sameSite === 'none' ? 'no_restriction' : sameSite as SiteCookie['sameSite'],
    ...(typeof expires === 'number' && expires !== -1 && row.session !== true
      ? { expirationDate: expires } : {})
  }]
}

function netscapeCookie(line: string): SiteCookie[] {
  const httpOnly = line.startsWith('#HttpOnly_')
  if (!line || (line.startsWith('#') && !httpOnly)) return []
  const fields = line.replace(/^#HttpOnly_/, '').split('\t')
  const [domain, includeSubdomains, path, secure, expiry, name, value] = fields
  if (fields.length !== 7 || !/^(TRUE|FALSE)$/.test(includeSubdomains) ||
      !/^(TRUE|FALSE)$/.test(secure) || !/^\d+$/.test(expiry)) return []
  return jsonCookie({
    name, value, domain, path, hostOnly: includeSubdomains === 'FALSE',
    httpOnly, secure: secure === 'TRUE', expires: Number(expiry) || -1
  })
}

export function parseCookieFile(input: string): SiteCookie[] {
  const text = input.trimStart()
  let cookies: SiteCookie[]
  if (text.startsWith('[') || text.startsWith('{')) {
    const parsed = JSON.parse(text)
    const rows = Array.isArray(parsed) ? parsed : parsed?.cookies
    if (!Array.isArray(rows)) throw new Error('Invalid cookie format')
    cookies = rows.flatMap(jsonCookie)
  } else {
    cookies = text.split(/\r?\n/).flatMap(netscapeCookie)
  }
  if (!cookies.length) throw new Error('Invalid cookie format')
  return cookies
}
