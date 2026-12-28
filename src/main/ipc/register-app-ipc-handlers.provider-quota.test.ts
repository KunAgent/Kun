import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  handlers, registerOptions, resetAppIpcHandlerTestState, trustedWorkbenchFixture
} from './register-app-ipc-handlers.test-support'
import { registerAppRuntimeIpcHandlers } from './register-app-runtime-ipc-handlers'
import { observeProviderQuotasForReminders } from '../services/provider-quota-reminder-service'

vi.mock('../main-window', () => ({ trustedWorkbenchRendererUrl: () => 'http://127.0.0.1:5173/index.html' }))
vi.mock('../services/provider-quota-reminder-service', () => ({ observeProviderQuotasForReminders: vi.fn() }))

function fixture() {
  const { getMainWindow, trustedEvent } = trustedWorkbenchFixture()
  const snapshot = { entries: [], refreshedAt: '2026-10-11T00:00:00.000Z' }
  const runtimeRequest = vi.fn(async () => ({ ok: true, status: 200, body: JSON.stringify(snapshot) }))
  registerAppRuntimeIpcHandlers(registerOptions({ getMainWindow, runtimeRequest }))
  return { invoke: (payload?: unknown) => handlers.get('provider:quota:list')!(trustedEvent, payload), runtimeRequest, snapshot }
}

describe('provider:quota:list IPC', () => {
  beforeEach(() => {
    resetAppIpcHandlerTestState()
    vi.mocked(observeProviderQuotasForReminders).mockClear()
  })

  it('forwards one encoded ID and refresh flag without replacing the reminder snapshot', async () => {
    const { invoke, runtimeRequest, snapshot } = fixture()
    await expect(invoke({ providerId: 'Work+A&region/日本', forceRefresh: true })).resolves.toEqual(snapshot)
    expect(runtimeRequest).toHaveBeenCalledWith('/v1/provider-quotas?refresh=1&providerId=Work%2BA%26region%2F%E6%97%A5%E6%9C%AC', 'GET')
    expect(observeProviderQuotasForReminders).not.toHaveBeenCalled()
  })

  it('requests a cache-only preview without changing reminder scheduling', async () => {
    const { invoke, runtimeRequest, snapshot } = fixture()
    await expect(invoke({ cachedOnly: true })).resolves.toEqual(snapshot)
    expect(runtimeRequest).toHaveBeenCalledWith('/v1/provider-quotas?cachedOnly=1', 'GET')
    expect(observeProviderQuotasForReminders).not.toHaveBeenCalled()
    await expect(invoke({ cachedOnly: true, forceRefresh: true })).rejects.toThrow('provider:quota:list')
    await expect(invoke({ cachedOnly: true, providerId: 'other' })).rejects.toThrow('provider:quota:list')
    expect(runtimeRequest).toHaveBeenCalledTimes(1)
  })

  it('still forwards full snapshots to reminder scheduling', async () => {
    const { invoke, runtimeRequest, snapshot } = fixture()
    await expect(invoke()).resolves.toEqual(snapshot)
    expect(runtimeRequest).toHaveBeenCalledWith('/v1/provider-quotas', 'GET')
    expect(observeProviderQuotasForReminders).toHaveBeenCalledWith(snapshot)
  })

  it.each([null, { providerId: '' }, { providerId: ' x' }, { providerId: 42 }, { providerId: 'x', extra: true }])(
    'rejects invalid payload %j before calling Runtime', async (payload) => {
      const { invoke, runtimeRequest } = fixture()
      await expect(invoke(payload)).rejects.toThrow('provider:quota:list')
      expect(runtimeRequest).not.toHaveBeenCalled()
    }
  )
})
