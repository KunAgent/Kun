import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import JSZip from 'jszip'
import { expect, it, vi } from 'vitest'
import type { KunAccountState } from '../../../shared/kun-account'
import { KUN_HUB_SOURCE_ID } from '../../../shared/market/market-types'
import type { ArtAccountAccess } from '../../art-assets/account-access'
import { KUN_ACCOUNT_ISSUER } from '../../kun-account/config'
import { hubReleasePath, parseHubMcpPlan } from './kun-hub-catalog'
import { KunHubMarket } from './kun-hub-market'
import type { MarketFetch } from './market-source'

const firstRelease = {
  itemId: 'c25d2d4f-a218-4a45-bfcc-2a1a72106f21',
  versionId: '94d81faa-0cc3-490e-8fd3-6a334699157e'
}
const secondRelease = {
  itemId: '9b118217-fcd8-4bb5-8f23-4fae2e1436f0',
  versionId: '3c179105-e99f-417d-b75a-9787d912b5b1'
}
const approved = { title: 'Community example', status: 'approved', listed: true, description: '', version: '1.2.3', author: 'Test', tags: [] }
const remote = { transport: 'remote', url: 'https://service.example/mcp', headerNames: ['Authorization'] }
const authenticated = (id: string): KunAccountState => ({
  status: 'authenticated', user: { id, name: id, email: '', avatarUrl: null }, error: null
})
const anonymous: KunAccountState = { status: 'anonymous', user: null, error: null }

function fixture(fetcher: MarketFetch, initial = authenticated('first-account')) {
  let state = initial
  let onState: (next: KunAccountState) => void = () => undefined
  let onEnding: () => Promise<void> = async () => undefined
  const account: ArtAccountAccess = {
    getState: async () => state,
    accessToken: async () => state.user ? `test-token-${state.user.id}` : null,
    expire: vi.fn(async () => undefined),
    onState: (listener) => { onState = listener; return () => undefined },
    onSessionEnding: (listener) => {
      onEnding = () => listener({ userId: state.user?.id ?? null, accessToken: null })
      return () => undefined
    }
  }
  const market = new KunHubMarket(account, fetcher)
  return {
    market,
    account,
    ending: () => onEnding(),
    publish(next: KunAccountState) { state = next; onState(next) }
  }
}

it('only fetches for signed-in Kun accounts and accepts an empty catalog', async () => {
  const fetcher = vi.fn<MarketFetch>(async () => Response.json({ items: [] }))
  const f = fixture(fetcher, anonymous)
  expect(await f.market.getCatalog('auto')).toMatchObject({ ok: false })
  expect(fetcher).not.toHaveBeenCalled()
  f.publish(authenticated('first-account'))
  expect(await f.market.getCatalog('auto')).toMatchObject({ ok: true, catalog: { skills: [], mcpServers: [] } })
  expect(fetcher).toHaveBeenCalledWith(`${KUN_ACCOUNT_ISSUER}/api/hub/v1/catalog`, expect.objectContaining({
    headers: { Authorization: 'Bearer test-token-first-account' }, cache: 'no-store', redirect: 'error'
  }))
  expect(await f.market.getCatalog('cache-only')).toMatchObject({ ok: false, code: 'no-cache' })
})

it('drops a late response when the account ends and refreshes under the new session', async () => {
  let finish!: (response: Response) => void
  const oldResponse = new Promise<Response>((resolve) => { finish = resolve })
  const fetcher = vi.fn<MarketFetch>().mockImplementationOnce(() => oldResponse)
    .mockResolvedValueOnce(Response.json({ items: [] }))
  const f = fixture(fetcher)
  const oldRequest = f.market.getCatalog('refresh')
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledOnce())
  await f.ending()
  expect(fetcher.mock.calls[0]?.[1]?.signal?.aborted).toBe(true)
  expect(await f.market.getCatalog('refresh')).toMatchObject({ ok: false })
  f.publish(authenticated('second-account'))
  expect(await f.market.getCatalog('refresh')).toMatchObject({ ok: true, catalog: { mcpServers: [] } })
  finish(Response.json({ items: [{ ...approved, ...firstRelease, kind: 'mcp', mcp: remote }] }))
  expect(await oldRequest).toMatchObject({ ok: false })
  expect(await f.market.planMcp({
    sourceId: KUN_HUB_SOURCE_ID, serverId: `kun-hub-${firstRelease.itemId}`, release: firstRelease
  })).toMatchObject({ ok: false })
})

it('requests the exact displayed release again and honors a server-side takedown', async () => {
  const fetcher = vi.fn<MarketFetch>().mockResolvedValueOnce(
    Response.json({ items: [{ ...approved, ...firstRelease, kind: 'mcp', mcp: remote }] })
  ).mockResolvedValueOnce(Response.json(remote)).mockResolvedValueOnce(new Response(null, { status: 404 }))
  const { market, account } = fixture(fetcher)
  expect(await market.getCatalog('auto')).toMatchObject({ ok: true })
  const request = { sourceId: KUN_HUB_SOURCE_ID, serverId: `kun-hub-${firstRelease.itemId}`, release: firstRelease }
  expect(await market.planMcp({ ...request, release: secondRelease })).toMatchObject({ ok: false })
  expect(fetcher).toHaveBeenCalledOnce()
  expect(await market.planMcp(request)).toMatchObject({
    ok: true, plan: { requiredHeaderNames: ['Authorization'] }
  })
  expect(fetcher.mock.calls[1]?.[0]).toBe(`${KUN_ACCOUNT_ISSUER}${hubReleasePath(firstRelease, 'install-plan')}`)
  expect(await market.planMcp(request)).toMatchObject({ ok: false, message: expect.stringContaining('no longer available') })
  expect(account.expire).not.toHaveBeenCalled()
})

it('turns exact package specs into arguments and rejects unpinned input', () => {
  const base = { transport: 'stdio', args: ['--example', ' a value '], envNames: ['API_TOKEN'] }
  expect(parseHubMcpPlan({ ...base, registry: 'npm', packageName: '@owner/example', packageVersion: '1.2.3' }, 'id'))
    .toMatchObject({ command: 'npx', args: ['--yes', '--', '@owner/example@1.2.3', ...base.args] })
  expect(parseHubMcpPlan({ ...base, registry: 'pypi', packageName: 'example', packageVersion: '1.2.3' }, 'id'))
    .toMatchObject({ command: 'uvx', args: ['--', 'example@1.2.3', ...base.args] })
  expect(() => parseHubMcpPlan({ ...base, registry: 'npm', packageName: 'example', packageVersion: 'latest' }, 'id'))
    .toThrow('exact package')
})

it('validates ZIP integrity and associates installed paths with the exact Hub listing', async () => {
  const root = await mkdtemp(join(tmpdir(), 'test-kun-hub-'))
  try {
    const zip = new JSZip()
    zip.file('community-example/SKILL.md', '# Example')
    const archive = await zip.generateAsync({ type: 'nodebuffer' })
    const digest = createHash('sha256').update(archive).digest('hex')
    const item = { ...approved, ...firstRelease, kind: 'skill', skill: { name: 'community-example', sha256: digest } }
    const fetcher = vi.fn<MarketFetch>()
      .mockResolvedValueOnce(Response.json({ items: [item] }))
      .mockResolvedValueOnce(new Response('corrupt'))
      .mockResolvedValueOnce(new Response(new Uint8Array(archive)))
      .mockResolvedValueOnce(Response.json({ items: [{ ...item, ...secondRelease }] }))
    const { market } = fixture(fetcher)
    expect(await market.getCatalog('auto')).toMatchObject({ ok: true })
    const request = { sourceId: KUN_HUB_SOURCE_ID, skillId: item.skill.name, release: firstRelease, rootPath: root }
    expect(await market.installSkill(request)).toMatchObject({ ok: false, message: expect.stringContaining('integrity') })
    expect(await readdir(root)).toEqual([])
    expect(await market.installSkill(request)).toMatchObject({ ok: true, version: item.version })
    const provenance = JSON.parse(await readFile(join(root, 'community-example', '.kun-market.json'), 'utf8'))
    expect(provenance.release).toEqual(firstRelease)
    expect(await market.getCatalog('refresh')).toMatchObject({ ok: true })
    expect(await market.installSkill({ ...request, release: secondRelease, overwrite: true })).toMatchObject({ ok: false, code: 'exists' })
    expect(fetcher).toHaveBeenCalledTimes(4)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
