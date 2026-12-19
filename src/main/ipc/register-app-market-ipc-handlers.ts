import { kunFetch } from '../kun-client-http'
import { app, ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { join } from 'node:path'
import { KUN_HUB_SOURCE_ID } from '../../shared/market/market-types'
import type { ArtAccountAccess } from '../art-assets/account-access'
import { KUN_HUB_SOURCE } from '../services/market/kun-hub-catalog'
import { KunHubMarket } from '../services/market/kun-hub-market'
import { MarketService } from '../services/market/market-service'
import { marketFetch } from '../services/market/market-http'
import { planMarketMcpInstallFromCatalog } from '../services/market/market-mcp-plan'
import { installMarketSkill } from '../services/market/market-skill-installer'
import { youdaoMarketSource } from '../services/market/youdao-market-source'
import {
  marketCatalogPayloadSchema,
  marketInstallSkillPayloadSchema,
  marketMcpInstallPayloadSchema
} from './app-ipc-schemas'
import { assertTrustedWorkbenchSender, parseIpcPayload } from './app-ipc-handler-utils'

/**
 * Remote Skill / MCP markets. Add a market by appending its source here; the
 * catalog cache, install flow and marketplace UI are source-agnostic.
 */
export function registerAppMarketIpcHandlers(
  options: {
    getMainWindow: () => BrowserWindow | null
    service?: MarketService
    account?: ArtAccountAccess
  }
): MarketService {
  const { getMainWindow } = options
  const handleTrusted = <TArgs extends unknown[], TResult>(
    channel: string,
    listener: (event: IpcMainInvokeEvent, ...args: TArgs) => Promise<TResult> | TResult
  ): void => {
    ipcMain.handle(channel, async (event, ...args) => {
      assertTrustedWorkbenchSender(event, getMainWindow)
      return listener(event, ...(args as TArgs))
    })
  }
  const service = options.service ?? new MarketService({
    sources: [youdaoMarketSource],
    cacheDir: join(app.getPath('userData'), 'market-cache'),
    fetcher: marketFetch
  })

  const hub = options.account ? new KunHubMarket(options.account, kunFetch) : undefined
  handleTrusted('market:list-sources', () => [
    ...(hub ? [KUN_HUB_SOURCE] : []),
    ...service.listSources()
  ])

  handleTrusted('market:get-catalog', async (_, payload: unknown) => {
    const request = parseIpcPayload('market:get-catalog', marketCatalogPayloadSchema, payload)
    const mode = request.mode ?? 'auto'
    return hub && request.sourceId === KUN_HUB_SOURCE_ID
      ? hub.getCatalog(mode)
      : service.getCatalog(request.sourceId, mode)
  })

  handleTrusted('market:install-skill', async (_, payload: unknown) => {
    const request = parseIpcPayload('market:install-skill', marketInstallSkillPayloadSchema, payload)
    return hub && request.sourceId === KUN_HUB_SOURCE_ID
      ? hub.installSkill(request)
      : installMarketSkill(request, { service, fetcher: marketFetch })
  })

  handleTrusted('market:plan-mcp-install', async (_, payload: unknown) => {
    const request = parseIpcPayload('market:plan-mcp-install', marketMcpInstallPayloadSchema, payload)
    return hub && request.sourceId === KUN_HUB_SOURCE_ID
      ? hub.planMcp(request)
      : planMarketMcpInstallFromCatalog(request, { service, fetcher: marketFetch })
  })

  return service
}
