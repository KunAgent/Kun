import { describe, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { RegisterExtensionIpcHandlersOptions } from '../ipc/extension-ipc-handler-options'
import { NativeDialogCoordinator } from '../native-dialog-coordinator'
import { createOrcaService } from './desktop'
import { createExtensionWorkbenchEnvironment } from '../extensions/extension-workbench-environment'
import { orcaApproval, orcaImportApproval } from './approval'
import { parseOrcaManifest } from './manifest'

const host = vi.hoisted(() => ({ show: vi.fn(), open: vi.fn(), getPath: vi.fn() }))
vi.mock('../protected-room-dialog', () => ({ showProtectedRoomDialog: host.show }))
vi.mock('electron', () => ({ app: { getPath: host.getPath }, dialog: { showOpenDialog: host.open } }))

const env = (locale: string, systemDark = false) => createExtensionWorkbenchEnvironment({
  themePreference: 'system', systemDark, locale, reducedMotion: false, highContrast: false, zoomFactor: 1
})
const presets = [{ path: 'a.json' }, { path: 'b.json' }]
const theme = (base: string, background: string) =>
  Buffer.from(JSON.stringify({ base, tokens: { '--background': background }, terminal: { background } }))
const files = new Map([
  ['orca-plugin.json', Buffer.from(JSON.stringify({
    manifestVersion: 2, engines: { orca: '>=1.4.240' }, name: '黑客帝国主题', id: 'matrix-theme',
    publisher: '993695620', version: '1.3.2', execution: 'data',
    contributes: { themes: presets, terminalThemes: presets }
  }))],
  ['a.json', theme('dark', '#222222')], ['b.json', theme('light', '#fafafa')]
])
const { listing } = parseOrcaManifest(files, 'community')
const hash = 'a'.repeat(64)

describe('Orca protected approval presentation', () => {
  it('localizes the installed-disabled state, groups theme caveats and keeps identifiers intact', () => {
    const commit = 'b'.repeat(40)
    const content = orcaApproval(env('zh-CN'), 'install', listing, hash, { commit })
    expect(content).toMatchObject({
      title: '安装「黑客帝国主题」？', bodyLabel: '黑客帝国主题', kind: 'package', variant: 'confirmation',
      dark: false, language: 'zh', confirmLabel: '安装', cancelLabel: '取消', body: ''
    })
    expect(content.subtitle).toBe('Orca 社区 · 主题 · v1.3.2')
    expect(content.footnote).toContain('默认停用')
    expect(content.facts?.map(({ value }) => value)).toEqual([
      '993695620.matrix-theme', '仅加载主题数据，不运行代码', '无', '界面主题、终端主题仅应用第一个预设。'
    ])
    expect(content.details).toBe(`SHA-256: ${hash}\n来源提交: ${commit}`)
    expect(JSON.stringify(content)).not.toMatch(/Install disabled|first preset|Execution:|Permissions:/)
    const en = orcaApproval(env('en', true), 'install', listing, hash, { directory: '/test/\u202Etheme' })
    expect(en).toMatchObject({ dark: true, language: 'en', confirmLabel: 'Install', workspace: '/test/theme' })
    expect(en.facts?.at(-1)?.value).toContain('first preset')
    expect(en.facts?.at(-1)?.value).not.toContain('预设')
  })

  it('shows only actual grants on enable and keeps unrestricted Node access and future scope visible', () => {
    const content = orcaApproval(env('en'), 'enable', {
      ...listing, execution: 'trusted-worker', capabilities: ['agent:read', 'storage:own'], grants: ['agent:read']
    }, hash)
    expect(content).toMatchObject({ kind: 'permissions', accent: true })
    expect(content.description).toMatch(/read and write files.*network.*run commands.*regardless/)
    expect(content.footnote).toContain('future workspaces')
    expect(content.grants).toEqual({ label: 'Host grants', items: [{ name: 'Read session status', id: 'agent:read', added: false }] })
    expect(JSON.stringify(content)).not.toContain('storage:own')
  })

  it.each(['update', 'rollback'] as const)('surfaces version and grant changes on %s', op => {
    const content = orcaApproval(env('zh'), op, listing, hash, { previousVersion: '1.3.0', added: ['workspace:read'] })
    expect(content.facts).toContainEqual({ label: '版本变更', value: '1.3.0 → 1.3.2' })
    expect(content.grants?.items).toContainEqual({ id: 'workspace:read', name: '读取工作区信息', added: true })
    expect(content.footnote).toContain('保持停用')
  })

  it('routes folder installs through the shared queue and rejects a confirmation from a replaced frame', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kun-orca-dialog-'))
    const source = join(dir, 'theme')
    const webContents = { mainFrame: { detached: false }, send: vi.fn(), isDestroyed: () => false }
    const parent = { webContents, isDestroyed: () => false }
    const nativeDialogs = new NativeDialogCoordinator()
    host.getPath.mockReturnValue(dir)
    host.open.mockResolvedValue({ filePaths: [source] })
    host.show.mockImplementationOnce(async () => {
      expect(nativeDialogs.deferUntilIdle(webContents)).toBeDefined()
      webContents.mainFrame = { detached: false }
      return true
    }).mockResolvedValueOnce(true)
    const service = createOrcaService({
      nativeDialogs, getMainWindow: () => parent, getWorkbenchEnvironment: async () => env('zh', true)
    } as unknown as RegisterExtensionIpcHandlersOptions)
    try {
      await mkdir(source)
      for (const [name, bytes] of files) await writeFile(join(source, name), bytes)
      await expect(service.handle({ op: 'import' })).resolves.toMatchObject({ cancelled: true, installed: [] })
      expect(host.show).toHaveBeenCalledWith(parent, expect.objectContaining({
        variant: 'confirmation', dark: true, workspace: source, confirmLabel: '安装'
      }), expect.any(Function))
      await expect(service.handle({ op: 'import' })).resolves.toMatchObject({ installed: [{ id: listing.id, enabled: false }] })
      expect(nativeDialogs.deferUntilIdle(webContents)).toBeUndefined()
    } finally {
      await service.dispose()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('explains what survives uninstall', () => {
    expect(orcaApproval(env('zh'), 'uninstall', listing, hash).footnote).toContain('保留插件设置和数据')
  })

  it('counts high-risk workers even outside a long import preview, without copying grants', () => {
    const items = Array.from({ length: 12 }, (_, i) => ({
      ...listing, id: `pkg.${i}`, hash, execution: i > 8 ? 'trusted-worker' as const : 'data' as const
    }))
    const content = orcaImportApproval(env('zh'), '/Orca/plugins', items, [{ id: 'demo.foo', status: 'existing' }])
    expect(content).toMatchObject({ accent: true, details: 'demo.foo · 已安装', workspace: '/Orca/plugins' })
    expect(content.subtitle).toContain('不导入设置或授权')
    expect(content.description).toContain('3 个高风险 Worker')
    expect(content.facts?.at(-1)?.value).toBe('+4')
  })
})
