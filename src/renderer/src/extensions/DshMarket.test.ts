// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { it, expect, vi, afterEach } from 'vitest'
import { DshMarket, mergeDshServer } from './DshMarket'
const mcp = {
  kind: 'mcp' as const,
  id: 'dsh-docs',
  path: 'mcp.json',
  server: { command: 'npx' as const, args: ['-y', 'demo@1.2.3'] }
}
afterEach(() => vi.unstubAllGlobals())
it('keeps nested MCP settings, rejects duplicates and does not auto-enable', () => {
  const text = mergeDshServer('{"capabilities":{"mcp":{"servers":{"old":{}}}}}', mcp)
  expect(JSON.parse(text).capabilities.mcp.servers).toMatchObject({ old: {}, 'dsh-docs': { enabled: false } })
  expect(() => mergeDshServer(text, mcp)).toThrow(/Already installed/)
  expect(() => mergeDshServer('{}', { ...mcp, server: { command: 'npx', args: ['demo'] } })).toThrow()
})
it('requires a separate preview and confirmation for each resource', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const item = { name: 'demo', title: 'demo', version: '1.2.3', source: { type: 'npm' } }
  const skill = { kind: 'skill', id: 'review', path: 'SKILL.md', content: 'My skill' }
  const dshMarket = vi
    .fn()
    .mockResolvedValueOnce({ items: [item], total: 1, skipped: 0 })
    .mockResolvedValueOnce({
      report: { issues: [], plugins: [], dependencies: [], requirements: [], resources: [skill, mcp] }
    })
  const saveSkillFile = vi.fn().mockResolvedValue({ ok: true, path: 'saved' }),
    setKunConfigFile = vi.fn()
  vi.stubGlobal('kunGui', {
    dshMarket,
    saveSkillFile,
    setKunConfigFile,
    listSkillRoots: async () => ({ ok: true, roots: [{ path: '/skills', enabled: true }] }),
    getKunConfigFile: async () => ({ content: '{}' })
  })
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const click = async (label: string, n = 0) => {
    await act(async () => [...host.querySelectorAll('button')].filter((x) => x.textContent === label)[n].click())
  }
  try {
    await act(async () => root.render(createElement(DshMarket, { workspaceRoot: '', zh: false })))
    expect(dshMarket).not.toHaveBeenCalled()
    await click('Search')
    await click('Download and inspect')
    await click('Preview import')
    expect(saveSkillFile).not.toHaveBeenCalled()
    const select = host.querySelector('select')!
    await act(async () => {
      select.value = '/skills'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await click('Confirm import')
    expect(saveSkillFile).toHaveBeenCalledWith('/skills', 'review', 'My skill', undefined, true)
    await click('Preview import', 1)
    expect(setKunConfigFile).not.toHaveBeenCalled()
    await click('Confirm import')
    expect(setKunConfigFile).toHaveBeenCalledWith(expect.stringContaining('"enabled": false'), '{}')
  } finally {
    await act(async () => root.unmount())
    host.remove()
  }
})
