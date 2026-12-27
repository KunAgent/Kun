import { createElement } from 'react'
import { act, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  defaultKunRuntimeSettings, defaultModelProviderSettings,
  mergeModelProviderSettings, type AppSettingsPatch
} from '@shared/app-settings'
import { baseCtx, clickProviderTab, findButton, renderProviders } from './settings-section-agents.test-support'
import { ProvidersSettingsSection } from './settings-section-providers'
import zhSettings from '../locales/zh/settings'
import {
  enqueueSharedModelMutation, resetSharedProviderMutationCoordinatorForTests
} from './shared-provider-mutation-coordinator'

describe('provider delete action', () => {
  let renderer: ReactTestRenderer | undefined
  const confirmDialog = vi.fn()
  const runtimeRequest = vi.fn()
  const update = vi.fn<(patch: AppSettingsPatch) => void>()
  let provider = defaultModelProviderSettings()
  let selectedId = 'deepseek'
  let registry: ReturnType<typeof snapshot>

  function snapshot() {
    return {
      schemaVersion: 1, proxyRoutingVersion: 1, revision: 1,
      providers: provider.providers.map((item) => ({
        id: item.id, accountId: `account:${item.id}`, name: item.name,
        kind: 'http', authType: 'api-key', configured: true,
        endpointFormat: item.endpointFormat, useProxy: false,
        baseUrl: item.baseUrl, models: item.models
      }))
    }
  }

  function context() {
    return {
      ...baseCtx(), provider, saveStatus: 'saving', update,
      kun: { ...defaultKunRuntimeSettings(), providerId: selectedId },
      form: { locale: 'en' }
    }
  }

  async function settle() {
    await act(async () => { await enqueueSharedModelMutation(async () => undefined) })
  }

  function deleteButton() {
    return renderer!.root.findByProps({ 'data-testid': 'provider-delete' })
  }

  beforeEach(() => {
    provider = defaultModelProviderSettings()
    selectedId = 'deepseek'
    registry = snapshot()
    confirmDialog.mockReset().mockResolvedValue(true)
    update.mockReset()
    runtimeRequest.mockReset().mockImplementation(async (path: string, method: string) => {
      if (path.includes('/events?')) return new Promise<never>(() => undefined)
      if (method === 'DELETE') {
        const id = decodeURIComponent(path.split('/').pop()!.split('?')[0])
        registry = { ...registry, revision: registry.revision + 1,
          providers: registry.providers.filter((item) => item.id !== id) }
      }
      return { ok: true, status: 200, body: JSON.stringify(registry) }
    })
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('window', {
      kunGui: { confirmDialog, runtimeRequest }, setTimeout, clearTimeout,
      addEventListener: vi.fn(), removeEventListener: vi.fn()
    })
    vi.stubGlobal('document', { body: { style: { overflow: '' } }, activeElement: null })
  })

  afterEach(async () => {
    if (renderer) await act(async () => renderer?.unmount())
    renderer = undefined
    resetSharedProviderMutationCoordinatorForTests()
    vi.unstubAllGlobals()
  })

  it.each(['deepseek'])('deletes %s directly from the connection tab', async (id) => {
    selectedId = id
    renderer = await renderProviders(context())
    await settle()
    update.mockClear()
    await act(async () => deleteButton().props.onClick())
    await settle()
    expect(confirmDialog).toHaveBeenCalledTimes(1)
    expect(runtimeRequest.mock.calls.some(([path, method]) =>
      method === 'DELETE' && path.startsWith(`/v1/model-connections/${id}?`)
    )).toBe(true)
    const patch = update.mock.calls.find(([patch]) => patch.provider?.excludedBuiltinProviderIds?.includes(id))?.[0]
    expect(patch).toBeDefined()
    expect(patch!.provider!.providers!.some((item) => item.id === id)).toBe(false)
    provider = mergeModelProviderSettings(provider, patch!.provider)
    expect(provider.providers.some((item) => item.id === id)).toBe(false)
  })

  it('exposes exactly one delete action in every provider detail tab', async () => {
    renderer = await renderProviders(context())
    for (const tab of ['Connection', 'Models', 'Capabilities', 'Advanced']) {
      await clickProviderTab(renderer, tab)
      expect(renderer.root.findAllByProps({ 'data-testid': 'provider-delete' })).toHaveLength(1)
    }
  })

  it('does not mutate settings or the registry when confirmation is cancelled', async () => {
    confirmDialog.mockResolvedValue(false)
    renderer = await renderProviders(context())
    await settle()
    update.mockClear()
    await act(async () => deleteButton().props.onClick())
    expect(update).not.toHaveBeenCalled()
    expect(runtimeRequest.mock.calls.some(([, method]) => method === 'DELETE')).toBe(false)
    expect(deleteButton().props.disabled).toBe(false)
  })

  function videoContext() {
    const ctx = context()
    ctx.kun.videoGeneration = { ...ctx.kun.videoGeneration, enabled: true, providerId: selectedId, model: 'video-1' }
    ctx.kun.musicGeneration = { ...ctx.kun.musicGeneration, enabled: true, providerId: 'other', model: 'music-1' }
    return {
      ...ctx,
      t: (key: string, params: Record<string, string> = {}) => {
        const label = zhSettings[key as keyof typeof zhSettings]
        return typeof label === 'string' ? label.replace(/{{(\w+)}}/g, (_, name) => params[name] ?? '') : key
      },
      flushPendingSave: vi.fn(async () => true),
      openProviderReference: vi.fn()
    }
  }

  it('lists video, saves only its unlink, then removes the active connection in a reviewed transaction', async () => {
    const ctx = videoContext()
    const configuration = {
      schemaVersion: 2, revision: 1, connections: registry.providers, defaultProviderId: selectedId,
      configuration: { gatewayPolicies: {} }, failover: [], routePools: []
    }
    const response = (body: unknown) => ({ ok: true, status: 200, body: JSON.stringify(body) })
    let release!: (saved: boolean) => void
    ctx.flushPendingSave.mockImplementation(() => new Promise<boolean>((resolve) => { release = resolve }))
    runtimeRequest.mockImplementation(async (path: string) => {
      if (path.includes('/events?')) return new Promise<never>(() => undefined)
      if (path.startsWith('/v1/provider-config?')) return response(configuration)
      if (path.endsWith('/transactions/preview')) return response({ previewId: 'reviewed', expectedRevision: 1 })
      if (path.endsWith('/transactions/commit')) {
        return response({ applied: true, snapshot: { ...configuration, revision: 2, defaultProviderId: undefined,
          connections: configuration.connections.filter((item) => item.id !== selectedId) } })
      }
      return response(registry)
    })
    renderer = await renderProviders(ctx)
    await settle()
    update.mockClear()
    await act(async () => { deleteButton().props.onClick() })
    expect(confirmDialog).toHaveBeenCalledWith(expect.objectContaining({
      detail: expect.stringContaining('将关闭视频生成并解除绑定'), confirmLabel: '解绑并删除'
    }))
    expect(update.mock.calls).toEqual([[{ agents: { kun: { videoGeneration: { enabled: false, providerId: '', model: '' } } } }]])
    expect(ctx.flushPendingSave).toHaveBeenCalledTimes(1)
    expect(runtimeRequest.mock.calls.some(([, method]) => method === 'POST' || method === 'DELETE')).toBe(false)
    await act(async () => { release(true) })
    await settle()
    const writes = runtimeRequest.mock.calls.filter(([, method]) => method === 'POST')
    expect(writes.map(([path]) => path)).toEqual(['/v1/provider-config/transactions/preview', '/v1/provider-config/transactions/commit'])
    expect(JSON.parse(writes[0][2])).toEqual({ expectedRevision: 1, operations: [
      { kind: 'set-default-selection' }, { kind: 'remove-connection', connectionId: selectedId }
    ] })
    expect(JSON.parse(writes[1][2]).previewId).toBe('reviewed')
    expect(update.mock.calls.at(-1)?.[0].provider?.excludedBuiltinProviderIds).toContain(selectedId)
  })

  it('does not unlink video when the user cancels', async () => {
    const ctx = videoContext()
    confirmDialog.mockResolvedValue(false)
    renderer = await renderProviders(ctx)
    await settle()
    update.mockClear()
    await act(async () => { deleteButton().props.onClick() })
    await settle()
    expect(confirmDialog).toHaveBeenCalledOnce()
    expect(update).not.toHaveBeenCalled()
    expect(ctx.flushPendingSave).not.toHaveBeenCalled()
    expect(runtimeRequest.mock.calls.some(([, method]) => method !== 'GET')).toBe(false)
  })

  it('keeps the provider when the unlink cannot be saved', async () => {
    const ctx = videoContext()
    ctx.flushPendingSave.mockResolvedValue(false)
    renderer = await renderProviders(ctx)
    await settle()
    update.mockClear()
    await act(async () => { deleteButton().props.onClick() })
    await settle()
    expect(ctx.flushPendingSave).toHaveBeenCalledOnce()
    expect(runtimeRequest.mock.calls.some(([, method]) => method !== 'GET')).toBe(false)
    expect(update.mock.calls.some(([patch]) => patch.provider)).toBe(false)
    expect(JSON.stringify(renderer.toJSON())).toContain('未能保存设置')
    expect(deleteButton().props.disabled).toBe(false)
  })

  it('offers to open the named task instead of partially unlinking a provider used by a schedule', async () => {
    const ctx = videoContext()
    renderer = await renderProviders({ ...ctx, form: { ...ctx.form,
      schedule: { tasks: [{ providerId: selectedId, title: '每周报告' }] } } })
    await settle()
    update.mockClear()
    await act(async () => { deleteButton().props.onClick() })
    await settle()
    expect(confirmDialog).toHaveBeenCalledWith(expect.objectContaining({
      detail: expect.stringContaining('每周报告'), confirmLabel: '前往任务'
    }))
    expect(ctx.openProviderReference).toHaveBeenCalledWith('schedule')
    expect(update).not.toHaveBeenCalled()
    expect(ctx.flushPendingSave).not.toHaveBeenCalled()
    expect(runtimeRequest.mock.calls.some(([, method]) => method !== 'GET')).toBe(false)
  })

  it('stops before unlinking if a scheduled task starts using the provider during confirmation', async () => {
    const ctx = videoContext()
    let accept!: (value: boolean) => void
    confirmDialog.mockImplementationOnce(() => new Promise<boolean>((resolve) => { accept = resolve }))
    renderer = await renderProviders(ctx)
    await settle()
    update.mockClear()
    await act(async () => { deleteButton().props.onClick() })
    expect(confirmDialog).toHaveBeenCalledOnce()
    const schedule = { tasks: [{ providerId: selectedId, title: '新增任务' }] }
    await act(async () => renderer!.update(createElement(ProvidersSettingsSection, {
      ctx: { ...ctx, form: { ...ctx.form, schedule } }
    })))
    await act(async () => { accept(true) })
    await settle()
    expect(confirmDialog).toHaveBeenLastCalledWith(expect.objectContaining({
      detail: expect.stringContaining('新增任务'), confirmLabel: '前往任务'
    }))
    expect(ctx.openProviderReference).toHaveBeenCalledWith('schedule')
    expect(ctx.flushPendingSave).not.toHaveBeenCalled()
    expect(update).not.toHaveBeenCalled()
    expect(runtimeRequest.mock.calls.some(([, method]) => method !== 'GET')).toBe(false)
    expect(deleteButton().props.disabled).toBe(false)
  })

  it('explains an already saved unlink and offers navigation if Main detects a new binding', async () => {
    const ctx = videoContext()
    renderer = await renderProviders(ctx)
    await settle()
    update.mockClear()
    runtimeRequest.mockImplementation(async (_path: string, method: string) => {
      if (method === 'DELETE') {
        throw new Error("Error invoking remote method 'runtime:request': Provider deepseek is used by schedule: Video project. Replace those bindings before deleting it.")
      }
      return { ok: true, status: 200, body: JSON.stringify(registry) }
    })
    await act(async () => { deleteButton().props.onClick() })
    await settle()
    expect(confirmDialog).toHaveBeenCalledTimes(2)
    const dialog = confirmDialog.mock.calls[1][0]
    expect(dialog.confirmLabel).toBe('前往任务')
    expect(dialog.detail).toContain('已保存解绑设置')
    expect(JSON.stringify(dialog)).not.toMatch(/runtime:request|Video project|Replace those bindings/)
    expect(ctx.openProviderReference).toHaveBeenCalledWith('schedule')
    expect(update).toHaveBeenCalledOnce()
    expect(update.mock.calls[0][0].provider).toBeUndefined()
    expect(deleteButton().props.disabled).toBe(false)
  })

  it('blocks duplicate clicks and restores the action after a failed deletion', async () => {
    let rejectDeletion!: (error: Error) => void
    const pending = new Promise<never>((_resolve, reject) => { rejectDeletion = reject })
    renderer = await renderProviders(context())
    await settle()
    update.mockClear()
    runtimeRequest.mockImplementation(async (_path: string, method: string) =>
      method === 'DELETE' ? pending : { ok: true, status: 200, body: JSON.stringify(registry) }
    )
    const onClick = deleteButton().props.onClick
    await act(async () => { onClick(); onClick() })
    expect(confirmDialog).toHaveBeenCalledTimes(1)
    expect(deleteButton().props.disabled).toBe(true)
    expect(deleteButton().props['aria-busy']).toBe(true)
    await act(async () => { rejectDeletion(new Error('Registry unavailable')) })
    await settle()
    expect(deleteButton().props.disabled).toBe(false)
    expect(JSON.stringify(renderer.toJSON())).toContain('Registry unavailable')
    expect(update).not.toHaveBeenCalled()
  })

  it('renders an add-provider empty state after deleting the last provider', async () => {
    provider = { ...provider, providers: [provider.providers[0]] }
    registry = snapshot()
    renderer = await renderProviders(context())
    await settle()
    update.mockClear()
    await act(async () => deleteButton().props.onClick())
    await settle()
    const patch = update.mock.calls.find(([patch]) => patch.provider?.providers?.length === 0)?.[0]
    expect(patch?.agents?.kun).toMatchObject({ providerId: '', apiKey: '', baseUrl: '' })
    provider = mergeModelProviderSettings(provider, patch?.provider)
    await act(async () => { renderer!.update(createElement(ProvidersSettingsSection, { ctx: context() })) })
    expect(renderer.root.findAllByProps({ 'data-testid': 'provider-delete' })).toHaveLength(0)
    expect(JSON.stringify(renderer.toJSON())).toContain('modelProviderEmpty')
    expect(JSON.stringify(renderer.toJSON())).toContain('Add provider')
    const add = renderer.root.findAllByType('button').find((button) =>
      button.props['aria-haspopup'] === 'dialog'
    )!
    await act(async () => add.props.onClick())
    await act(async () => renderer!.root.findByProps({ 'data-testid': 'provider-add-deepseek' }).props.onClick())
    expect(renderer.root.findAllByProps({ 'data-testid': 'provider-delete' })).toHaveLength(0)
    expect(JSON.stringify(renderer.toJSON())).toContain('Unsaved')
    update.mockClear()
    await act(async () => findButton(renderer!, 'Add').props.onClick())
    const restored = update.mock.calls.find(([patch]) =>
      patch.provider?.providers?.some((item) => item.id === 'deepseek')
    )?.[0]
    expect(restored?.provider?.excludedBuiltinProviderIds).toEqual([])
    expect(mergeModelProviderSettings(provider, restored?.provider).providers.map((item) => item.id))
      .toEqual(['deepseek'])
  })
})
