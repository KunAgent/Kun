// @vitest-environment jsdom
import { act, createElement, Fragment } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AccountEntitlements } from '@kun/remote-protocol'
import type { ControlPackageStatus } from '@shared/control-package'
import type { GuiUpdateState } from '@shared/gui-update'
import type { KunAccountState } from '@shared/kun-account'
import i18n from '../../i18n'
import { SidebarControlPackageUpdate } from './SidebarControlPackageUpdate'
import { SidebarGuiUpdate } from './SidebarGuiUpdate'

const user = { id: '11111111-1111-1111-1111-111111111111', name: 'Owner', email: 'owner@example.test', avatarUrl: null }
const guest: KunAccountState = { status: 'anonymous', user: null, error: null }
const signedIn: KunAccountState = { status: 'authenticated', user, error: null }
const ready: ControlPackageStatus = { phase: 'ready', version: '0.3.0' }
const available: ControlPackageStatus = { phase: 'available', version: '0.3.0', candidateVersion: '0.3.1' }
const appUpdate: GuiUpdateState = { status: 'available', info: {
  ok: true, currentVersion: '0.3.8', latestVersion: '0.3.9', hasUpdate: true,
  releaseUrl: 'https://example.test/releases/0.3.9', channel: 'stable'
} }

function snapshot(tier: 'free' | 'plus', userId = user.id): AccountEntitlements {
  return { version: 1, userId, tier, effectiveTier: tier, status: tier === 'plus' ? 'active' : 'free',
    revision: 1, checkedAt: new Date().toISOString(), expiresAt: null,
    features: { mobileRemote: tier === 'plus', personalAssistant: false } }
}

let root: Root, container: HTMLDivElement
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await i18n.changeLanguage('en')
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function fixture(initialAccount = signedIn, initialStatus = available) {
  let account = initialAccount, status = initialStatus
  let onAccount: (state: KunAccountState) => void = () => {}
  const listeners = new Set<() => void>()
  const setStatus = (value: ControlPackageStatus) => { status = value; listeners.forEach(notify => notify()) }
  const controlPackage = {
    status: vi.fn(async () => status),
    onStatusChanged: vi.fn((listener: () => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }),
    check: vi.fn(),
    install: vi.fn(async () => {
      const installed = { phase: 'ready', version: '0.3.1' }
      setStatus({ ...available, phase: 'downloading' })
      setStatus(installed)
      return installed
    }),
    apply: vi.fn()
  }
  const entitlements = vi.fn(async () => snapshot('plus'))
  const downloadApp = vi.fn()
  vi.stubGlobal('kunGui', {
    kunAccount: {
      getState: async () => account,
      onState: (listener: typeof onAccount) => { onAccount = listener; return () => {} }
    },
    mobileLink: { entitlements, controlPackage },
    getGuiUpdateState: async () => appUpdate,
    onGuiUpdateState: () => () => {},
    downloadGuiUpdate: downloadApp
  })
  return { controlPackage, entitlements, downloadApp, listeners, setStatus,
    setAccount(value: KunAccountState) { account = value; onAccount(value) } }
}
const remoteChip = () => container.querySelector<HTMLButtonElement>('button[aria-label^="Remote update"]')
const appChip = () => container.querySelector<HTMLButtonElement>('button[aria-label*="Kun 0.3.9 is available"]')
const dialog = () => container.querySelector('[role="dialog"]')
const button = (label: string) => [...container.querySelectorAll('button')].find(value => value.textContent === label)
const render = (app = false) => act(async () => root.render(createElement(Fragment, null,
  app ? createElement(SidebarGuiUpdate) : null, createElement(SidebarControlPackageUpdate))))

it('does not read or subscribe to package updates while signed out or on Free', async () => {
  const f = fixture(guest)
  await render()
  expect(f.entitlements).not.toHaveBeenCalled()
  expect(remoteChip()).toBeNull()
  f.entitlements.mockResolvedValue(snapshot('free'))
  await act(async () => f.setAccount(signedIn))
  expect(f.entitlements).toHaveBeenCalledOnce()
  expect(f.controlPackage.status).not.toHaveBeenCalled()
  expect(f.controlPackage.onStatusChanged).not.toHaveBeenCalled()
  expect(remoteChip()).toBeNull()
})

it('shows a separate update when status changes and only downloads the package after confirmation', async () => {
  const f = fixture(signedIn, ready)
  await render(true)
  expect(appChip()).not.toBeNull()
  expect(remoteChip()).toBeNull()
  await act(async () => f.setStatus(available))
  expect(remoteChip()?.getAttribute('aria-label')).toContain('v0.3.1')
  expect(f.controlPackage.check).not.toHaveBeenCalled()
  expect(f.controlPackage.install).not.toHaveBeenCalled()
  await act(async () => remoteChip()!.click())
  expect(dialog()?.textContent).toContain('v0.3.0')
  expect(dialog()?.textContent).toContain('v0.3.1')
  expect(f.controlPackage.install).not.toHaveBeenCalled()
  await act(async () => button('Download and update')!.click())
  expect(f.controlPackage.install).toHaveBeenCalledOnce()
  expect(f.downloadApp).not.toHaveBeenCalled()
  expect(dialog()?.textContent).toContain('v0.3.1 is active')
  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!.click())
  expect(dialog()).toBeNull()
  expect(remoteChip()).toBeNull()
  expect(appChip()).not.toBeNull()
})

it('hides the entry and closes its card after a switch to a different account', async () => {
  const f = fixture()
  await render()
  await act(async () => remoteChip()!.click())
  expect(dialog()).not.toBeNull()
  const other = { ...user, id: '22222222-2222-2222-2222-222222222222' }
  f.entitlements.mockResolvedValue(snapshot('free', other.id))
  await act(async () => f.setAccount({ ...signedIn, user: other }))
  expect(remoteChip()).toBeNull()
  expect(dialog()).toBeNull()
  expect(f.listeners.size).toBe(0)
  const reads = f.controlPackage.status.mock.calls.length
  await act(async () => f.setStatus({ ...available, candidateVersion: '0.3.2' }))
  expect(f.controlPackage.status).toHaveBeenCalledTimes(reads)
})

it('removes an already-visible update when the next entitlement check returns Free', async () => {
  vi.useFakeTimers()
  const f = fixture()
  await render()
  expect(remoteChip()).not.toBeNull()
  f.entitlements.mockResolvedValue(snapshot('free'))
  await act(async () => vi.advanceTimersByTimeAsync(60000))
  expect(remoteChip()).toBeNull()
  expect(f.listeners.size).toBe(0)
  expect(f.controlPackage.check).not.toHaveBeenCalled()
})
