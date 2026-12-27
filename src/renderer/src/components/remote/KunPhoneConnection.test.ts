// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { DirectLinkStatus } from '@shared/direct-link'
import type { MobileLinkStatus } from '@shared/mobile-link'
import { DIRECT_MOBILE_DEFAULT_SCOPES } from '@shared/mobile-link-scopes'
import i18n from '../../i18n'
import { PhoneImContext } from '../chat/PhoneImContext'
import { KunPhoneConnection } from './KunPhoneConnection'

let root: Root, host: HTMLDivElement, local: DirectLinkStatus, relay: MobileLinkStatus
const openIm = vi.fn()
const direct = {
  status: vi.fn(async () => local), configure: vi.fn(),
  pair: vi.fn(async () => ({ link: 'mock:one-time', expiresAt: Date.now() + 4000 })),
  revoke: vi.fn(async () => (local = { ...local, grants: [] }))
}
const api = { direct, status: vi.fn(async () => relay), enable: vi.fn(), confirm: vi.fn(),
  entitlements: vi.fn(async () => ({ userId: 'owner', checkedAt: new Date().toISOString(), features: { mobileRemote: true } })),
  revoke: vi.fn(async () => (relay = { ...relay, grants: [] })) }
const button = (label: string) => [...document.querySelectorAll('button')].find(b => b.textContent?.includes(label))!
const click = async (label: string) => act(async () => button(label).click())
const mount = async () => act(async () => root.render(createElement(PhoneImContext.Provider, { value: openIm }, createElement(KunPhoneConnection))))
const tick = async () => act(async () => { await vi.advanceTimersByTimeAsync(5000) })
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  await i18n.changeLanguage('zh')
  vi.useFakeTimers()
  local = { ready: true, enabled: true, running: true, bind: 'lan', port: 0, addresses: [], localAddresses: [], hasIceServers: false, grants: [] }
  relay = { enabled: true, online: true, pairings: [], grants: [{ id: 'desktop', controllerId: 'pc', purpose: 'desktop' }] }
  vi.stubGlobal('kunGui', { mobileLink: api, kunAccount: { onState: () => () => {}, getState: async () => ({ status: 'authenticated', user: { id: 'owner' } }) } })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount()); host.remove()
  vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.clearAllMocks()
})
it('mounts passively, separates IM, pairs only after scope selection, expires and refreshes grants', async () => {
  await mount()
  expect(host.textContent).toContain('未配对')
  expect(api.status).toHaveBeenCalledWith(true)
  await click('飞书'); expect(openIm).toHaveBeenCalledOnce()
  const trigger = button('连接手机'); trigger.focus()
  await click('连接手机'); await click('手机配对')
  expect(direct.pair).not.toHaveBeenCalled()
  direct.pair.mockRejectedValueOnce(new Error('mock'))
  await click('生成一次性配对码'); expect(document.querySelector('[role=alert]')).toBeTruthy()
  await click('生成一次性配对码'); expect(direct.pair).toHaveBeenCalledWith(DIRECT_MOBILE_DEFAULT_SCOPES)
  expect(document.body.textContent).toContain('等待手机扫码')
  expect(host.textContent).not.toContain('mock:one-time')
  await tick(); expect(document.body.textContent).toContain('配对码已过期')
  await click('生成一次性配对码')
  local = { ...local, grants: [{ id: 'a', name: 'Test phone', online: true, scopes: [], expiresAt: Date.now() + 60000 }] }
  await tick(); expect(host.textContent).toContain('Test phone'); expect(host.textContent).toContain('已配对 · 在线')
  expect(document.body.textContent).not.toContain('配对码已过期')
  const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValue(true)
  await click(i18n.t('remoteCompact.revoke')); expect(direct.revoke).not.toHaveBeenCalled()
  await click(i18n.t('remoteCompact.revoke')); expect(confirm).toHaveBeenCalledTimes(2); expect(direct.revoke).toHaveBeenCalledWith('a')
  await act(async () => document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) && undefined)
  expect(document.activeElement).toBe(trigger)
  expect(api.enable).not.toHaveBeenCalled(); expect(direct.configure).not.toHaveBeenCalled()
})
it.each(['dark', 'light'])('shows existing offline grants in a narrow %s sidebar and preserves revoke confirmation', async theme => {
  host.style.width = '224px'; host.dataset.theme = theme
  const name = '手机'.repeat(80)
  local = { ...local, running: false, grants: [{ id: 'a', name, online: false, scopes: [], expiresAt: Date.now() + 60000 }] }
  relay = { ...relay, grants: [{ id: 'relay', controllerId: 'controller', name: 'iPhone' }] }
  await mount()
  expect(host.querySelector('bdi')?.title).toBe(name)
  expect(host.textContent).toContain('已配对 · 离线'); expect(host.textContent).toContain('电脑端在线')
  expect(button('连接手机')).toBeUndefined()
  await click('管理设备'); await click('手机配对')
  expect(direct.pair).not.toHaveBeenCalled(); expect(api.enable).not.toHaveBeenCalled()
  vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValue(true)
  await click(i18n.t('remoteCompact.revoke')); expect(api.revoke).not.toHaveBeenCalled()
  await click(i18n.t('remoteCompact.revoke')); expect(api.revoke).toHaveBeenCalledWith('relay')
})
it('does not mistake missing device data for an empty directory', async () => {
  api.status.mockRejectedValueOnce(new Error('IPC'))
  await mount(); expect(host.textContent).toContain('状态未知'); expect(host.textContent).not.toContain('未配对')
  await click(i18n.t('remoteCompact.retry')); expect(host.textContent).toContain('未配对')
  expect(direct.pair).not.toHaveBeenCalled(); expect(api.confirm).not.toHaveBeenCalled()
})
it('uses the official route only after explicit selection and clears the previous QR', async () => {
  await mount(); await click('连接手机'); await click('手机配对')
  await click('生成一次性配对码')
  await click('Kun 远程连接')
  expect(document.body.textContent).not.toContain('等待手机扫码')
  await click('生成一次性配对码')
  expect(direct.pair).toHaveBeenLastCalledWith(DIRECT_MOBILE_DEFAULT_SCOPES, true)
})
it('keeps LAN available and only gates Kun pairing behind desktop login', async () => {
  vi.stubGlobal('kunGui', { mobileLink: api, kunAccount: { onState: () => () => {}, getState: async () => ({ status: 'anonymous', user: null }) } })
  await mount(); await click('连接手机'); await click('手机配对')
  expect(button('生成一次性配对码')).toBeDefined()
  await click('Kun 远程连接')
  expect(button('生成一次性配对码')).toBeUndefined()
  expect(button('登录 Kun 以生成远程配对码')).toBeDefined()
})
