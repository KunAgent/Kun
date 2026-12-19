import { describe, expect, it, vi } from 'vitest'
import type { Cookie, CookiesSetDetails } from 'electron'
import { cookieSite, matchesSite, updateSiteCookies, type SiteCookie } from './site'
import { parseCookieFile } from './sources'

const site = cookieSite('https://docs.example.co.uk/page?private=query')!
const sample: SiteCookie = {
  name: 'preference', value: 'new', domain: site.hostname, path: '/',
  httpOnly: true, secure: true, sameSite: 'strict'
}

function store(rows: Cookie[] = []) {
  return {
    get: vi.fn(async () => rows),
    set: vi.fn(async (_details: CookiesSetDetails) => {}),
    flushStore: vi.fn(async () => {})
  }
}

describe('sidebar cookie scope', () => {
  it('allows exact hosts and inherited domain cookies up to the private or public suffix', () => {
    expect(site.hostKeys).toEqual(['docs.example.co.uk', '.docs.example.co.uk', '.example.co.uk'])
    expect(cookieSite('https://theme.team.github.io')?.hostKeys).toEqual([
      'theme.team.github.io', '.theme.team.github.io', '.team.github.io'
    ])
    expect(cookieSite('https://app.example.test:8443')?.origin).toBe('https://app.example.test:8443')
    for (const domain of ['example.co.uk', 'notdocs.example.co.uk', 'old.docs.example.co.uk', '.co.uk', '.uk']) {
      expect(matchesSite(site, { ...sample, domain })).toBe(false)
    }
  })

  it.each([
    'http://example.test', 'file:///example', 'https://metadata.google.internal', 'https://localhost',
    'https://127.0.0.1', 'https://[::1]', 'https://github.io', 'https://co.uk',
    'https://username@example.test', 'https://example.test.'
  ])('rejects unauthorized target %s', url => expect(cookieSite(url)).toBeUndefined())

  it('reads domain-bound browser JSON and Netscape files, skipping partitioned cookies', () => {
    const parsed = parseCookieFile(JSON.stringify({ cookies: [
      { ...sample, domain: 'example.co.uk', hostOnly: false, expires: -1, sameSite: 'None' },
      { ...sample, partitionKey: { topLevelSite: 'https://other.test' } },
      { ...sample, partitioned: true }, { ...sample, domain: undefined }
    ] }))
    expect(parsed).toEqual([{ ...sample, domain: '.example.co.uk', sameSite: 'no_restriction' }])
    expect(parseCookieFile('# Netscape HTTP Cookie File\r\n#HttpOnly_.example.co.uk\tTRUE\t/docs\tTRUE\t0\tpreference\tnew'))
      .toEqual([{ ...sample, domain: '.example.co.uk', path: '/docs', sameSite: 'unspecified' }])
    expect(() => parseCookieFile('Cookie: a=b')).toThrow()
    expect(() => parseCookieFile('[]')).toThrow()
  })

  it('keeps the security attributes and host-only distinction, never echoing data', async () => {
    const jar = store()
    const expirationDate = Math.floor(Date.now() / 1000) + 2000
    const domainCookie = { ...sample, domain: '.example.co.uk', path: '/app', expirationDate }
    const result = await updateSiteCookies(jar, site, [
      sample, domainCookie,
      { ...sample, expirationDate: 123 },
      { ...sample, domain: 'sibling.example.co.uk' },
      { ...sample, path: 'bad' },
      { ...sample, name: 'bad\nname' },
      { ...sample, name: '__Host-id', domain: '.example.co.uk' },
      { ...sample, name: '__Secure-id', secure: false },
      { ...sample, sameSite: 'no_restriction', secure: false }
    ], () => true)
    expect(result).toEqual({ status: 'imported', count: 2 })
    expect(jar.get).toHaveBeenCalledWith({ domain: 'docs.example.co.uk' })
    expect(jar.set.mock.calls[0][0]).toEqual({
      name: 'preference', value: 'new', path: '/', url: site.origin + '/',
      httpOnly: true, secure: true, sameSite: 'strict'
    })
    expect(jar.set.mock.calls[1][0]).toEqual({ ...domainCookie, url: site.origin + '/' })
    expect(jar.flushStore).toHaveBeenCalledOnce()
  })

  it('clears only matching tuples, including multiple paths but excluding sibling and parent host-only cookies', async () => {
    const jar = store([sample, { ...sample, path: '/other' }, { ...sample, domain: '.example.co.uk' },
      { ...sample, domain: 'example.co.uk' }, { ...sample, domain: 'sibling.example.co.uk' }])
    await expect(updateSiteCookies(jar, site, 'clear', () => true)).resolves.toEqual({ status: 'cleared', count: 3 })
    expect(jar.set.mock.calls.map(([x]) => [x.domain, x.path, x.expirationDate])).toEqual([
      [undefined, '/', 1], [undefined, '/other', 1], ['.example.co.uk', '/', 1]
    ])
  })

  it('restores overwritten values and expires only new tuples on failure', async () => {
    const jar = store([{ ...sample, value: 'original' }])
    jar.set.mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('sensitive message'))
    const result = await updateSiteCookies(jar, site, [
      sample, { ...sample, path: '/two' }, { ...sample, path: '/three' }
    ], () => true)
    expect(result).toEqual({ status: 'failed' })
    expect(jar.set.mock.calls[3][0]).toMatchObject({ path: '/two', expirationDate: 1 })
    expect(jar.set.mock.calls[4][0]).toMatchObject({ path: '/', value: 'original' })
  })

  it('aborts when the original page leaves, and reports incomplete rollback', async () => {
    const jar = store()
    let current = true
    jar.set.mockImplementationOnce(async () => { current = false }).mockRejectedValueOnce(new Error())
    await expect(updateSiteCookies(jar, site, [sample, { ...sample, path: '/next' }], () => current))
      .resolves.toEqual({ status: 'partial' })
    expect(jar.set.mock.calls[1][0]).toMatchObject({ path: '/', expirationDate: 1 })
    expect(jar.set).toHaveBeenCalledTimes(2)
  })

  it('makes no changes for an empty scope or ambiguous duplicate entries', async () => {
    const jar = store()
    await expect(updateSiteCookies(jar, site, [], () => true)).resolves.toEqual({ status: 'empty' })
    await expect(updateSiteCookies(jar, site, [sample, sample], () => true)).resolves.toEqual({ status: 'failed' })
    expect(jar.set).not.toHaveBeenCalled()
    expect(jar.flushStore).not.toHaveBeenCalled()
  })
})
