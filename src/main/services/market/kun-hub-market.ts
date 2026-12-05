import type { ArtAccountAccess } from '../../art-assets/account-access'
import { KUN_ACCOUNT_ISSUER } from '../../kun-account/config'
import { hasKunAccountSession, type KunAccountState } from '../../../shared/kun-account'
import {
  KUN_HUB_SOURCE_ID,
  type MarketCatalog,
  type MarketCatalogMode,
  type MarketCatalogResult,
  type MarketHubRelease,
  type MarketInstallSkillRequest,
  type MarketInstallSkillResult,
  type MarketMcpInstallRequest,
  type MarketMcpInstallResult
} from '../../../shared/market/market-types'
import { readCappedBody } from './market-body'
import { installMarketSkillEntry } from './market-skill-installer'
import type { MarketFetch } from './market-source'
import { hubReleasePath, KUN_HUB_API_ROOT, KUN_HUB_SOURCE, parseHubCatalog, parseHubMcpPlan } from './kun-hub-catalog'

const ISSUER = new URL(KUN_ACCOUNT_ISSUER)
const CATALOG_LIMIT_BYTES = 8 * 1024 * 1024
const PLAN_LIMIT_BYTES = 64 * 1024
const REQUEST_TIMEOUT_MS = 15_000

type HubSession = { userId: string; controller: AbortController }

class HubRequestError extends Error {}

function loginRequired(): HubRequestError {
  return new HubRequestError('Sign in to Kun to browse and install from Kun Hub.')
}

function releaseUnavailable(): HubRequestError {
  return new HubRequestError('This Kun Hub version is no longer available. Refresh the market to continue.')
}

function errorMessage(error: unknown): string {
  return error instanceof HubRequestError ? error.message : 'Kun Hub is temporarily unavailable.'
}

function matchesRelease(candidate: MarketHubRelease | undefined, release: MarketHubRelease | undefined): boolean {
  return Boolean(candidate && release && candidate.itemId === release.itemId && candidate.versionId === release.versionId)
}

export class KunHubMarket {
  private session: HubSession | null = null
  private ending = false
  private catalog: MarketCatalog | null = null
  private inflight: Promise<MarketCatalog> | null = null

  constructor(private readonly account: ArtAccountAccess, private readonly fetcher: MarketFetch) {
    account.onState((state) => {
      this.ending = false
      this.observeAccount(state)
    })
    account.onSessionEnding?.(async () => {
      this.ending = true
      this.reset()
    })
  }

  private reset(): void {
    this.session?.controller.abort()
    this.session = null
    this.catalog = null
    this.inflight = null
  }

  private observeAccount(state: KunAccountState): void {
    const userId = hasKunAccountSession(state) ? state.user?.id : undefined
    if (this.session?.userId === userId) return
    this.reset()
    if (userId) this.session = { userId, controller: new AbortController() }
  }

  private async currentSession(): Promise<HubSession> {
    const state = await this.account.getState()
    if (this.ending) throw loginRequired()
    this.observeAccount(state)
    if (!this.session) throw loginRequired()
    return this.session
  }

  private assertCurrent(session: HubSession): void {
    if (session !== this.session || this.ending) throw loginRequired()
  }

  private async request(session: HubSession, input: string, init: RequestInit = {}): Promise<Response> {
    const url = new URL(input, ISSUER)
    if (url.origin !== ISSUER.origin || !url.pathname.startsWith(`${KUN_HUB_API_ROOT}/`)) {
      throw new HubRequestError('Invalid Kun Hub request destination.')
    }
    const signal = AbortSignal.any([
      session.controller.signal,
      init.signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    ])
    for (const force of [false, true]) {
      this.assertCurrent(session)
      const token = await this.account.accessToken(force)
      this.assertCurrent(session)
      if (!token) throw loginRequired()
      const response = await this.fetcher(url.href, {
        headers: { Authorization: `Bearer ${token}` },
        credentials: 'omit',
        redirect: 'error',
        cache: 'no-store',
        signal
      })
      if (session !== this.session) {
        await response.body?.cancel().catch(() => undefined)
        throw loginRequired()
      }
      if (response.status === 401) {
        await response.body?.cancel().catch(() => undefined)
        continue
      }
      if (response.ok) return response
      await response.body?.cancel().catch(() => undefined)
      if (url.pathname !== `${KUN_HUB_API_ROOT}/catalog` && [404, 409, 410].includes(response.status)) {
        throw releaseUnavailable()
      }
      throw new HubRequestError('Kun Hub is temporarily unavailable.')
    }
    this.assertCurrent(session)
    await this.account.expire()
    throw loginRequired()
  }

  async getCatalog(mode: MarketCatalogMode): Promise<MarketCatalogResult> {
    try {
      const session = await this.currentSession()
      if (mode === 'cache-only') return { ok: false, source: KUN_HUB_SOURCE, code: 'no-cache', message: 'Refresh Kun Hub to browse.' }
      let fetchCatalog = this.inflight
      if (!fetchCatalog) {
        fetchCatalog = this.syncCatalog(session).catch((error) => {
          if (this.session === session) this.catalog = null
          throw error
        })
        this.inflight = fetchCatalog
      }
      try {
        const catalog = await fetchCatalog
        this.assertCurrent(session)
        return { ok: true, source: KUN_HUB_SOURCE, catalog, origin: 'network', stale: false }
      } finally {
        if (this.inflight === fetchCatalog) this.inflight = null
      }
    } catch (error) {
      return { ok: false, source: KUN_HUB_SOURCE, code: 'unavailable', message: errorMessage(error) }
    }
  }

  private async syncCatalog(session: HubSession): Promise<MarketCatalog> {
    const response = await this.request(session, `${KUN_HUB_API_ROOT}/catalog`)
    const json: unknown = JSON.parse((await readCappedBody(response, CATALOG_LIMIT_BYTES)).toString('utf8'))
    this.assertCurrent(session)
    const catalog = { ...parseHubCatalog(json), sourceId: KUN_HUB_SOURCE_ID, fetchedAt: Date.now() }
    this.catalog = catalog
    return catalog
  }

  async installSkill(request: MarketInstallSkillRequest): Promise<MarketInstallSkillResult> {
    try {
      const session = await this.currentSession()
      const entry = this.catalog?.skills.find((skill) => skill.id === request.skillId && matchesRelease(skill.release, request.release))
      if (!entry) throw releaseUnavailable()
      return installMarketSkillEntry(request, entry, {
        allowedDownloadHosts: [ISSUER.hostname],
        fetcher: (url, init) => this.request(session, url, init),
        assertCurrent: () => this.assertCurrent(session)
      })
    } catch (error) {
      return { ok: false, code: 'failed', message: errorMessage(error) }
    }
  }

  async planMcp(request: MarketMcpInstallRequest): Promise<MarketMcpInstallResult> {
    try {
      const session = await this.currentSession()
      const entry = this.catalog?.mcpServers.find((server) => server.id === request.serverId && matchesRelease(server.release, request.release))
      if (!entry?.release) throw releaseUnavailable()
      const response = await this.request(session, hubReleasePath(entry.release, 'install-plan'))
      const json: unknown = JSON.parse((await readCappedBody(response, PLAN_LIMIT_BYTES)).toString('utf8'))
      this.assertCurrent(session)
      return { ok: true, plan: parseHubMcpPlan(json, entry.id) }
    } catch (error) {
      return { ok: false, message: errorMessage(error) }
    }
  }
}
