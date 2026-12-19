// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { RECOMMENDED_ITEMS } from '../plugin-marketplace-catalog'
import type { MarketCatalogsState } from '../use-market-catalogs'
import { usePluginMcpActions } from './use-plugin-mcp-actions'
import type { PluginMcpState } from './use-plugin-mcp'

it('configures the curated X header before enabling the fixed read-only endpoint', async () => {
  const item = RECOMMENDED_ITEMS.find((entry) => entry.id === 'x-api')!
  const url = 'https://api.x.com/mcp?read_only=true'
  const existing = { playwright: { disabled: true, command: 'npx' } }
  const mcp: Pick<PluginMcpState, 'configText' | 'current' | 'write' | 'refreshOverlay'> = {
    configText: JSON.stringify({ servers: existing }),
    current: async () => mcp.configText,
    write: vi.fn(async (text: string) => { mcp.configText = text; return { path: '/test/mcp.json' } }),
    refreshOverlay: vi.fn()
  }
  const market: Pick<MarketCatalogsState, 'mcpOriginInfo'> & {
    hub: { account: { epoch: number }; currentEpoch: (epoch: number) => boolean }
  } = {
    hub: { account: { epoch: 0 }, currentEpoch: (epoch) => epoch === 0 },
    mcpOriginInfo: () => undefined
  }
  let actions!: ReturnType<typeof usePluginMcpActions>
  function Harness() {
    actions = usePluginMcpActions({
      t: (key) => key, workspaceRoot: '/test', mcp: mcp as PluginMcpState, market: market as MarketCatalogsState, rows: [],
      notify: vi.fn(), inspectGithub: vi.fn()
    })
    return null
  }

  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const root = createRoot(document.createElement('div'))
  try {
    await act(async () => { root.render(createElement(Harness)) })
    await act(async () => actions.startInstall(item, 'kun:mcp:x-api'))
    expect(mcp.write).not.toHaveBeenCalled()
    expect(actions.sheet).toMatchObject({ mode: 'install', fixedRemoteUrl: url, requiredHeaders: ['Authorization'] })
    await act(async () => actions.saveSheet(actions.sheet!.form))
    expect(JSON.parse(mcp.configText).servers).toMatchObject({
      ...existing, 'x-api': { enabled: false, url, headers: { Authorization: '' } }
    })

    await act(async () => actions.openEdit('x-api'))
    await act(async () => actions.saveSheet({
      ...actions.sheet!.form, enabled: true, url: 'https://example.com/mcp',
      headers: [{ key: 'Authorization', value: 'Bearer test-token' }]
    }))
    expect(JSON.parse(mcp.configText).servers).toMatchObject({
      ...existing, 'x-api': { enabled: true, transport: 'streamable-http', url, headers: { Authorization: 'Bearer test-token' } }
    })
  } finally {
    await act(async () => { root.unmount() })
    vi.unstubAllGlobals()
  }
})

it('installs curated OAuth MCP servers with oauth enabled and runs interactive authorization', async () => {
  const item = RECOMMENDED_ITEMS.find((entry) => entry.id === 'tripo')!
  const mcp: Pick<PluginMcpState, 'configText' | 'current' | 'write' | 'refreshOverlay'> = {
    configText: JSON.stringify({ servers: {} }),
    current: async () => mcp.configText,
    write: vi.fn(async (text: string) => { mcp.configText = text; return { path: '/test/mcp.json' } }),
    refreshOverlay: vi.fn(async () => null)
  }
  const market: Pick<MarketCatalogsState, 'mcpOriginInfo'> & {
    hub: { account: { epoch: number }; currentEpoch: (epoch: number) => boolean }
  } = {
    hub: { account: { epoch: 0 }, currentEpoch: (epoch) => epoch === 0 },
    mcpOriginInfo: () => undefined
  }
  const notify = vi.fn()
  const authorizeMcpOAuth = vi.fn(async () => ({ serverId: 'tripo', status: 'authorized' as const, authorized: true }))
  let actions!: ReturnType<typeof usePluginMcpActions>
  function Harness() {
    actions = usePluginMcpActions({
      t: (key) => key,
      workspaceRoot: '/test',
      mcp: mcp as PluginMcpState,
      market: market as MarketCatalogsState,
      rows: [],
      notify,
      inspectGithub: vi.fn(),
      authorizeMcpOAuth
    })
    return null
  }

  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const root = createRoot(document.createElement('div'))
  try {
    await act(async () => { root.render(createElement(Harness)) })
    await act(async () => actions.startInstall(item, 'kun:mcp:tripo'))
    expect(actions.oauthItem?.id).toBe('tripo')
    expect(mcp.write).not.toHaveBeenCalled()

    await act(async () => actions.confirmOauth(item))
    expect(JSON.parse(mcp.configText).servers).toMatchObject({
      tripo: {
        enabled: true,
        transport: 'streamable-http',
        url: 'https://msapi.tripo3d.ai/mcp',
        oauth: { enabled: true },
        trustScope: 'user'
      }
    })
    const addedToast = notify.mock.calls.at(-1)?.[0]
    expect(addedToast).toMatchObject({ tone: 'info', message: 'pluginsToastMcpOAuthAdded' })
    expect(addedToast.action?.label).toBe('pluginsActionAuthorize')

    await act(async () => {
      addedToast.action.run()
    })
    expect(authorizeMcpOAuth).toHaveBeenCalledWith('tripo')
    expect(notify).toHaveBeenLastCalledWith({ tone: 'success', message: 'pluginsToastOAuthAuthorized' })
  } finally {
    await act(async () => { root.unmount() })
    vi.unstubAllGlobals()
  }
})
