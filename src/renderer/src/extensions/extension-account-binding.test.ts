import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ExtensionAccountManagement } from './ExtensionAccountManagement'
import { AccountFeedback, bindingReady } from './ExtensionAccountFeedback'
import { extensionWorkbenchClient as client, type ExtensionManagementVersion, type ExtensionProviderCatalogEntry } from './extension-workbench-client'

const chat = vi.hoisted(() => ({ getState: vi.fn() }))
vi.mock('../store/chat-store', () => ({ useChatStore: chat }))
const copy = (zh: string): string => zh
const account = { id: 'a', label: '个人', status: 'connected', authenticationType: 'api-key' }
const binding = { accountId: 'a', modelId: 'm', valid: true, acknowledgedAt: '2026-01-01' }
const entry = {
  extensionId: 'demo.ext', extensionVersion: '1.0.0', localProviderId: 'demo', providerId: 'demo.ext:demo',
  selectable: true, binding, accounts: [account], models: [{ id: 'm', displayName: '模型' }]
} as unknown as ExtensionProviderCatalogEntry

function props() {
  const auth = { id: 'key', type: 'api-key' as const, displayName: '认证', secretLabel: '访问令牌', helpText: '请使用控制台生成的令牌。' }
  const version: ExtensionManagementVersion = {
    id: entry.extensionId, version: entry.extensionVersion, source: { type: 'archive' }, requestedPermissions: [],
    grantedPermissions: ['accounts.read', 'accounts.manage:demo', 'providers.register', 'accounts.use:demo'],
    apiVersion: '1.0.0', manifestVersion: 1, stateSchemaVersion: 1, mutable: false,
    modelProviders: [{ id: 'demo', displayName: '演示', authenticationProviderId: 'key', credentialHosts: [], adapterApiVersion: '1.0.0', models: [] }],
    authentication: [auth]
  }
  return { version, extensionId: entry.extensionId, workspaceRoot: '/workspace', disabled: false, copy,
    onChanged: vi.fn(), onProviderReadyChange: vi.fn(), onRegistrationError: vi.fn() }
}

let view: ReactTestRenderer | undefined
async function mount(input: ReturnType<typeof props>) {
  vi.spyOn(client, 'listAccounts').mockResolvedValue({ accounts: entry.accounts, protection: { degraded: false, available: true, mode: 'system' } })
  await act(async () => { view = create(createElement(ExtensionAccountManagement, input)) })
  return view!
}

afterEach(async () => {
  await act(async () => { view?.unmount() })
  view = undefined
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  chat.getState.mockReset()
})

describe('扩展账号与对话绑定', () => {
  it.each(['extension-disabled', 'workspace-untrusted', 'extension-incompatible', 'permissions-required', 'provider-unavailable', 'account-required', 'unknown_error', 'request timed out'])('只在折叠详情显示 %s', (detail) => {
    const html = renderToStaticMarkup(createElement(AccountFeedback, { detail, copy, fallback: '操作失败' }))
    expect(html.split('<details>')[0]).not.toContain(detail)
    expect(html.split('<details>')[0]).toMatch(/[\u4e00-\u9fff]/)
    expect(html).toContain('<details><summary')
    expect(html).toContain('技术详情')
    expect(html).toContain(`>${detail}</pre>`)
  })

  it('拒绝无效、不可选择、缺少已连接账号或模型的绑定', () => {
    expect(bindingReady(entry)).toBe(true)
    for (const change of [{ binding: null }, { binding: { ...binding, valid: false } }, { selectable: false }, { accounts: [] }, { models: [] }]) {
      expect(bindingReady({ ...entry, ...change })).toBe(false)
    }
  })

  it('供应商目录存在但账号资源未注册时通知详情页', async () => {
    const detail = 'Extension-owned resource was not found'
    vi.spyOn(client, 'listModelProviders').mockResolvedValue([{ ...entry, accounts: [], binding: null, selectable: false }])
    vi.spyOn(client, 'listAccounts').mockRejectedValue(new Error(detail))
    const input = props()
    await act(async () => { view = create(createElement(ExtensionAccountManagement, input)) })
    expect(input.onRegistrationError).toHaveBeenCalledWith(expect.stringContaining(detail))
    expect(input.onProviderReadyChange).not.toHaveBeenCalledWith(true)
  })

  it('旧工作区的目录响应不能覆盖当前工作区的注册错误', async () => {
    let finish!: (entries: ExtensionProviderCatalogEntry[]) => void
    vi.spyOn(client, 'listModelProviders').mockImplementationOnce(() => new Promise((resolve) => { finish = resolve })).mockResolvedValue([])
    const input = props()
    const tree = await mount(input)
    await act(async () => { tree.update(createElement(ExtensionAccountManagement, { ...input, workspaceRoot: '/next' })) })
    await act(async () => { finish([entry]) })
    expect(input.onProviderReadyChange).not.toHaveBeenCalledWith(true)
    expect(input.onRegistrationError).toHaveBeenCalledWith('provider-not-registered: demo')
  })

  it('账号未连接不等于服务未注册；添加和替换使用声明的凭证名称，不提供凭证输入框', async () => {
    vi.spyOn(client, 'listModelProviders').mockResolvedValue([{ ...entry, accounts: [], binding: null, selectable: false, unavailableReason: 'account-required' }])
    const input = props()
    const tree = await mount(input)
    expect(input.onRegistrationError).not.toHaveBeenCalled()
    expect(input.onProviderReadyChange).toHaveBeenLastCalledWith(false)
    expect(tree.root.findAllByType('input').map((node) => node.props['aria-label'])).toEqual(['演示 账号名称'])
    expect(tree.root.findByProps({ 'aria-label': '替换 访问令牌 个人' }).props.title).toContain('请使用控制台生成的令牌。')
    expect(tree.root.findAllByType('button').some((node) => node.children.includes('在受保护窗口添加 访问令牌'))).toBe(true)
  })

  it('保存后通知选择器刷新；仅在用户显式测试时切换已核对的绑定', async () => {
    const events = new EventTarget()
    const refresh = vi.fn()
    events.addEventListener('kun:provider-bindings-changed', refresh)
    const save = vi.fn(async () => ({ ok: true, status: 200, body: '{}' }))
    vi.stubGlobal('window', Object.assign(events, { kunGui: { extensionSetProviderBinding: save } }))
    vi.stubGlobal('CustomEvent', Event)
    vi.spyOn(client, 'listModelProviders').mockResolvedValueOnce([{ ...entry, binding: null }]).mockResolvedValue([entry])
    const input = props()
    const setComposerModel = vi.fn()
    const loadComposerModels = vi.fn(async () => undefined)
    chat.getState.mockReturnValue({ workspaceRoot: input.workspaceRoot, setComposerModel, loadComposerModels,
      composerModelGroups: [{ providerId: entry.providerId, modelIds: ['m'], accountId: 'a', extensionProvider: entry }] })
    const tree = await mount(input)
    const button = (label: string) => tree.root.findAllByType('button').find((node) => node.children.includes(label))!
    await act(async () => { button('审阅并保存绑定').props.onClick() })
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ accountId: 'a', modelId: 'm', providerId: 'demo' }))
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(input.onProviderReadyChange).toHaveBeenLastCalledWith(true)
    expect(input.onChanged).toHaveBeenCalledTimes(1)
    expect(setComposerModel).not.toHaveBeenCalled()
    await act(async () => {
      button('切换到已绑定模型进行测试').props.onClick()
      await vi.dynamicImportSettled()
    })
    expect(loadComposerModels).toHaveBeenCalledTimes(1)
    expect(setComposerModel).toHaveBeenCalledWith('m', entry.providerId)
  })
})
