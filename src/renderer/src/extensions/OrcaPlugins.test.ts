// @vitest-environment jsdom
import type { OrcaInstalled, OrcaListing, OrcaRequest, OrcaResult } from '@shared/orca'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ExtensionManagementCenter } from './ExtensionManagementCenter'
import OrcaSidePanel from './OrcaSidePanel'

const i18n = vi.hoisted(() => ({ language: 'en' }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ i18n }) }))
vi.mock('../components/sidebar/SidebarPrimitives', () => ({ SidebarTitlebarToggleButton: () => null }))
vi.mock('./ExtensionAccountManagement', () => ({ ExtensionAccountManagement: () => null }))
vi.mock('./contribution-registry', () => ({ extensionHostIconUrl: vi.fn() }))
vi.mock('./extension-workbench-client', () => ({
  extensionWorkbenchClient: { listExtensions: async () => [], listDiagnostics: async () => [] }
}))

const candidate: OrcaListing = {
  id: 'community:sample',
  name: 'Sample',
  version: '1.0',
  tier: 'community',
  description: 'A notes plugin',
  execution: 'trusted-worker',
  kinds: ['editor'],
  blocked: false,
  issues: ['Uses experimental APIs']
}
const plugin: OrcaInstalled = {
  ...candidate,
  enabled: false,
  capabilities: ['notes.read'],
  panels: [{ id: 'panel.id', title: 'My panel' }],
  commands: [{ id: 'command.id', title: 'My command' }]
}
const orcaPlugins = vi.fn<(request: OrcaRequest) => Promise<OrcaResult>>()
let root: Root
let host: HTMLDivElement

beforeEach(() => {
  i18n.language = 'en'
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('kunGui', { orcaPlugins: orcaPlugins.mockReset().mockResolvedValue({ installed: [] }) })
  host = document.createElement('div')
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  vi.unstubAllGlobals()
})

function button(label: string, scope: Element = host): HTMLButtonElement {
  const match = [...scope.querySelectorAll('button')].find((node) => node.textContent === label)
  if (!match) throw new Error(`Button not found: ${label}`)
  return match
}

async function click(label: string, scope?: Element): Promise<void> {
  await act(async () => button(label, scope).click())
}

async function openTab(): Promise<void> {
  await act(async () =>
    root.render(
      createElement(ExtensionManagementCenter, {
        leftSidebarCollapsed: false,
        workspaceRoot: '',
        onToggleLeftSidebar: vi.fn(),
        onOpenIntegrations: vi.fn(),
        onOpenView: vi.fn()
      })
    )
  )
  expect(orcaPlugins).not.toHaveBeenCalled()
  await click('Orca')
  expect(button('Orca').getAttribute('aria-pressed')).toBe('true')
  expect(host.textContent).not.toContain('.kunx')
}

async function enter(): Promise<void> {
  await openTab()
  expect(orcaPlugins.mock.calls).toEqual([[{ op: 'list' }]])
}

async function filter(selector: string, value: string): Promise<void> {
  const element = host.querySelector<HTMLInputElement | HTMLSelectElement>(selector)!
  await act(async () => {
    const input = element instanceof HTMLInputElement
    const prototype = input ? HTMLInputElement.prototype : HTMLSelectElement.prototype
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(element, value)
    element.dispatchEvent(new Event(input ? 'input' : 'change', { bubbles: true }))
  })
}

it('imports once from the right panel and surfaces skipped and failed plugins alongside the new actions', async () => {
  await act(async () => root.render(createElement(OrcaSidePanel, { active: true })))
  orcaPlugins.mockResolvedValueOnce({
    installed: [plugin],
    importSummary: { imported: 1, existing: 2, failed: 1 },
    warnings: ['demo.bad: invalid']
  })
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Import from Orca"]')!.click())
  expect(orcaPlugins.mock.calls).toEqual([[{ op: 'list' }], [{ op: 'importOrca' }]])
  expect(host.textContent).toContain('Imported: 1. Already installed: 2. Failed: 1.')
  expect(host.textContent).toContain('demo.bad: invalid')
  expect(host.querySelector('[aria-label="Open panel: My panel"]')).toBeNull()
  orcaPlugins.mockResolvedValue({ installed: [{ ...plugin, enabled: true }] })
  await click('Review')
  expect(host.textContent).toContain('Only enable trusted code')
  expect(button('Open panel: My panel').disabled).toBe(true)
  expect(orcaPlugins).toHaveBeenCalledTimes(2)
  await click('Enable')
  await click('Open')
  expect(orcaPlugins).toHaveBeenLastCalledWith({ op: 'panel', id: plugin.id, action: 'panel.id' })
})

describe('Orca in the extension center', () => {
  it('downloads only on request, filters all candidates before paging, installs by catalog ID and refreshes', async () => {
    const catalog = Array.from({ length: 1200 }, (_, n) => ({
      ...candidate,
      id: `row-${n}`,
      name: `Row ${n}`,
      tier: 'official' as const,
      execution: 'data' as const
    }))
    await enter()
    orcaPlugins.mockResolvedValueOnce({ installed: [], catalog: [...catalog, candidate], warnings: ['Partial index'] })
    await click('Marketplace')
    expect(orcaPlugins).toHaveBeenLastCalledWith({ op: 'catalog' })
    expect(host.querySelectorAll('article')).toHaveLength(40)
    expect(host.textContent).toContain('1–40 / 1201')
    await click('Next')
    expect(host.textContent).toContain('41–80 / 1201')
    await filter('input', '  SaMPlE  ')
    expect(host.querySelectorAll('article')).toHaveLength(1)
    await filter('select[aria-label="Source"]', 'official')
    expect(host.textContent).toContain('No matches')
    await filter('select[aria-label="Source"]', '')
    await filter('input', '')
    await filter('select[aria-label="Execution"]', 'trusted-worker')
    expect(host.querySelectorAll('article')).toHaveLength(1)
    expect(host.textContent).toContain('High-risk Worker')
    await act(async () => host.querySelector<HTMLButtonElement>('.om-meta')!.click())
    expect(host.textContent).toContain('Uses experimental APIs')
    await click('‹ Back to market')
    orcaPlugins.mockResolvedValueOnce({ installed: [plugin] })
    await click('Install', host.querySelector('article')!)
    expect(orcaPlugins).toHaveBeenLastCalledWith({ op: 'install', id: candidate.id })
    expect(button('Installed', host.querySelector('article')!).disabled).toBe(true)
    expect(host.textContent).toContain('Partial index')
    orcaPlugins.mockResolvedValueOnce({
      installed: [plugin],
      catalog: [{ ...candidate, id: 'blocked', blocked: true }]
    })
    await click('Refresh catalog')
    expect(orcaPlugins).toHaveBeenLastCalledWith({ op: 'catalog' })
    expect(host.textContent).not.toContain('Partial index')
    expect(host.textContent).toContain('No matches')
    await filter('select[aria-label="Preflight"]', 'blocked')
    expect(host.textContent).toContain('Blocked')
    expect(button('Install', host.querySelector('article')!).disabled).toBe(true)
  })

  it('filters preflight findings without treating a candidate as verified', async () => {
    await enter()
    orcaPlugins.mockResolvedValueOnce({
      installed: [],
      catalog: [
        candidate,
        {
          ...candidate,
          id: 'demo.denied',
          capabilities: ['terminal:send'],
          minimumOrca: '9.0.0',
          license: 'MIT',
          blocked: true
        }
      ]
    })
    await click('Marketplace')
    await filter('select[aria-label="Preflight"]', 'blocked')
    expect(host.querySelectorAll('article')).toHaveLength(1)
    await act(async () => host.querySelector<HTMLButtonElement>('.om-meta')!.click())
    const denied = host.querySelector('article')!
    expect(denied.textContent).toContain('terminal:send')
    expect(denied.textContent).toContain('Orca ≥ 9.0.0')
    expect(denied.textContent).toContain('MIT')
    expect(button('Install', denied).disabled).toBe(true)
    await click('‹ Back to market')
    await filter('select[aria-label="Preflight"]', 'candidate')
    await act(async () => host.querySelector<HTMLButtonElement>('.om-meta')!.click())
    expect(host.querySelectorAll('article')).toHaveLength(1)
    expect(host.querySelector('article')?.textContent).toContain(candidate.id)
    expect(button('Install', host.querySelector('article')!).disabled).toBe(false)
  })

  it('imports by native picker, uses installed snapshots, and sends action IDs rather than titles', async () => {
    await enter()
    orcaPlugins.mockResolvedValueOnce({ installed: [plugin] })
    await click('Import local folder')
    expect(host.textContent).toContain('Disabled')
    expect(host.textContent).toContain('notes.read')
    expect(button('Open panel: My panel').disabled).toBe(true)
    expect(button('Run command: My command').disabled).toBe(true)
    orcaPlugins.mockResolvedValue({ installed: [{ ...plugin, enabled: true }] })
    await click('Enable')
    await click('Open panel: My panel')
    await click('Run command: My command')
    orcaPlugins.mockResolvedValueOnce({ installed: [plugin] }).mockResolvedValueOnce({ installed: [] })
    await click('Disable')
    await click('Uninstall')
    const { id } = plugin
    expect(orcaPlugins.mock.calls.map(([request]) => request)).toEqual([
      { op: 'list' },
      { op: 'import' },
      { op: 'enable', id },
      { op: 'panel', id, action: 'panel.id' },
      { op: 'command', id, action: 'command.id' },
      { op: 'disable', id },
      { op: 'uninstall', id }
    ])
    expect(host.textContent).toContain('No Orca plugins installed')
  })

  it('shows localized risks, warnings and errors and disallows unsafe operations without preventing removal', async () => {
    i18n.language = 'zh-CN'
    orcaPlugins.mockResolvedValueOnce({
      installed: [
        { ...plugin, enabled: true, error: 'startup failed' },
        { ...plugin, id: 'blocked', blocked: true }
      ],
      warnings: ['read warning']
    })
    await enter()
    const [failed, blocked] = host.querySelectorAll('article')
    expect(host.textContent).toContain('候选插件')
    expect(host.textContent).toContain('警告：read warning')
    expect(failed.textContent).toContain('高风险 Worker')
    expect(failed.textContent).toContain('错误：startup failed')
    expect(button('运行命令：My command', failed).disabled).toBe(true)
    expect(button('禁用', failed).disabled).toBe(false)
    expect(button('启用', blocked).disabled).toBe(true)
    expect(button('卸载', blocked).disabled).toBe(false)
  })

  it('retains the last snapshot on rejection, retries, and treats native cancellation as non-failure', async () => {
    orcaPlugins.mockRejectedValueOnce(new Error('list unavailable'))
    await enter()
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('list unavailable')
    expect(host.textContent).not.toContain('No Orca plugins installed')
    orcaPlugins.mockResolvedValueOnce({ installed: [plugin] })
    await click('Refresh installed')
    orcaPlugins.mockRejectedValueOnce(new Error('network down'))
    await click('Marketplace')
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('network down')
    expect(button('Enable').disabled).toBe(false)
    orcaPlugins.mockResolvedValueOnce({ installed: [plugin], cancelled: true })
    await click('Enable')
    expect(host.querySelector('[role="alert"]')).toBeNull()
    expect(host.textContent).toContain('Operation cancelled')
    expect(button('Enable').disabled).toBe(false)
  })

  it('reports a missing bridge and lets the user retry', async () => {
    vi.stubGlobal('kunGui', {})
    await openTab()
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Orca plugins are unavailable')
    vi.stubGlobal('kunGui', { orcaPlugins })
    await click('Refresh installed')
    expect(orcaPlugins).toHaveBeenCalledWith({ op: 'list' })
    expect(host.querySelector('[role="alert"]')).toBeNull()
  })

  it('preserves catalog data and warnings after a failed refresh or cancelled install', async () => {
    await enter()
    orcaPlugins.mockResolvedValueOnce({ installed: [], catalog: [candidate], warnings: ['partial'] })
    await click('Marketplace')
    orcaPlugins.mockRejectedValueOnce(new Error('offline'))
    await click('Refresh catalog')
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('offline')
    orcaPlugins.mockResolvedValueOnce({ installed: [], cancelled: true })
    await click('Install', host.querySelector('article')!)
    expect(host.textContent).toContain('Operation cancelled')
    expect(host.textContent).toContain('partial')
    expect(button('Install', host.querySelector('article')!).disabled).toBe(false)
    await click('Installed (0)')
    expect(host.textContent).toContain('No Orca plugins installed')
    await click('Marketplace (1)')
    expect(host.querySelector('article')?.textContent).toContain('Sample')
    expect(orcaPlugins).toHaveBeenCalledTimes(4)
  })

  it('serializes same-tick clicks and tab re-entry during a pending native prompt', async () => {
    await enter()
    let resolve!: (value: OrcaResult) => void
    orcaPlugins.mockReturnValueOnce(
      new Promise((done) => {
        resolve = done
      })
    )
    await act(async () => {
      button('Import local folder').click()
      button('Import local folder').click()
    })
    expect(button('Marketplace').disabled).toBe(true)
    await click('Diagnostics & logs')
    await click('Orca')
    expect(orcaPlugins).toHaveBeenCalledTimes(2)
    await act(async () => resolve({ installed: [plugin] }))
    expect(button('Enable').disabled).toBe(false)
    await click('Diagnostics & logs')
    await click('Orca')
    expect(orcaPlugins).toHaveBeenCalledTimes(3)
    expect(orcaPlugins).toHaveBeenLastCalledWith({ op: 'list' })
  })
})

it('edits the host permission subset only while disabled', async () => {
  orcaPlugins
    .mockResolvedValueOnce({ installed: [plugin] })
    .mockResolvedValueOnce({ installed: [{ ...plugin, grants: [] }] })
    .mockResolvedValueOnce({ installed: [{ ...plugin, grants: [], enabled: true }] })
  await enter()
  const input = () => host.querySelector<HTMLInputElement>('fieldset input[type=checkbox]')!
  expect(input().checked).toBe(true)
  await act(async () => input().click())
  expect(orcaPlugins).toHaveBeenLastCalledWith({ op: 'grants', id: plugin.id, grants: [] })
  expect(input().checked).toBe(false)
  await click('Enable')
  expect(input().matches(':disabled')).toBe(true)
})

it('loads discovery on demand, filters by source, and prevents incompatible installs', async () => {
  await act(async () => root.render(createElement(OrcaSidePanel, { active: true })))
  expect(orcaPlugins).toHaveBeenCalledTimes(1)
  orcaPlugins.mockResolvedValueOnce({
    installed: [],
    catalog: [candidate, { ...candidate, id: 'official.bad', name: 'Invalid', tier: 'official', blocked: true }]
  })
  await click('Marketplace')
  expect(host.querySelectorAll('article')).toHaveLength(1)
  await act(async () => host.querySelector<HTMLInputElement>('input[type=checkbox]')!.click())
  expect(orcaPlugins).toHaveBeenLastCalledWith({ op: 'catalog' })
  await filter('select', 'official')
  expect(button('Install').disabled).toBe(true)
  await filter('input[type=search]', 'Sample')
  expect(host.querySelector('article')).toBeNull()
  await click('Reset filters')
  orcaPlugins.mockResolvedValueOnce({ installed: [plugin] })
  await click('Install')
  expect(orcaPlugins).toHaveBeenLastCalledWith({ op: 'install', id: plugin.id })
  await click('Review and enable')
  expect(host.textContent).toContain('Disabled')
})

it('keeps usable results when one source fails and retries without losing category', async () => {
  await act(async () => root.render(createElement(OrcaSidePanel, { active: true })))
  const theme = { ...candidate, id: 'stablyai.theme', tier: 'official' as const, kinds: ['themes'], name: 'Moon' }
  orcaPlugins.mockResolvedValueOnce({ installed: [], catalog: [theme], warnings: ['community: timeout'] })
  await click('Marketplace')
  expect(host.textContent).toContain('Community catalog unavailable')
  await click('Themes')
  expect(button('Install').disabled).toBe(false)
  orcaPlugins.mockResolvedValueOnce({ installed: [], catalog: [theme, candidate] })
  await click('Retry')
  expect(host.textContent).not.toContain('timeout')
  expect(host.querySelectorAll('article')).toHaveLength(1)
  await click('All')
  expect(host.querySelectorAll('article')).toHaveLength(2)
  await act(async () => host.querySelectorAll<HTMLButtonElement>('.om-meta')[1].click())
  orcaPlugins.mockResolvedValueOnce({ installed: [plugin] })
  await click('Install')
  expect(orcaPlugins).toHaveBeenLastCalledWith({ op: 'install', id: plugin.id })
  expect(host.textContent).toContain('Disabled')
  orcaPlugins.mockResolvedValueOnce({ installed: [{ ...plugin, enabled: true }] })
  await click('Enable')
  expect(orcaPlugins).toHaveBeenLastCalledWith({ op: 'enable', id: plugin.id })
  expect(button('Disable').disabled).toBe(false)
})
