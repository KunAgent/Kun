import { describe, expect, it, vi } from 'vitest'
import { probeCursorSdkReadiness } from './cursor-sdk-readiness.js'
import { normalizeCursorModel } from '../runtime/cursor/cursor-sdk-runtime-support.js'

const api = vi.hoisted(() => ({ create: vi.fn(), resume: vi.fn(), store: vi.fn(), installation: vi.fn(async () => '1.0.24') }))
vi.mock('@cursor/sdk', () => ({ Agent: { create: api.create, resume: api.resume }, JsonlLocalAgentStore: api.store }))
vi.mock('./cursor-sdk-installation.js', () => ({ checkCursorSdkInstallation: api.installation }))

describe('Cursor SDK local readiness', () => {
  it('loads the required API without creating an agent, store, or remote request', async () => {
    const result = await probeCursorSdkReadiness(new AbortController().signal)
    expect(result).toMatchObject({ ok: true, supported: false, protocol: 'cursor-sdk-local-api', authentication: 'unverified' })
    expect(result.detail).toContain('no wire handshake')
    expect(api.create).not.toHaveBeenCalled()
    expect(api.resume).not.toHaveBeenCalled()
    expect(api.store).not.toHaveBeenCalled()
  })

  it('rejects an incomplete installed SDK contract', async () => {
    const result = await probeCursorSdkReadiness(new AbortController().signal,
      { loadSdk: async () => ({ Agent: { create: () => undefined } }) })
    expect(result.ok).toBe(false)
  })

  it('cancels a pending import without accepting its later success', async () => {
    const controller = new AbortController()
    const pending = probeCursorSdkReadiness(controller.signal, { loadSdk: () => new Promise(() => {}) })
    controller.abort(new Error('cancelled'))
    await expect(pending).rejects.toThrow('cancelled')
  })

  it('fails closed when SDK import or required native helpers are broken', async () => {
    await expect(probeCursorSdkReadiness(new AbortController().signal, {
      loadSdk: async () => { throw new Error('missing SDK') }
    })).rejects.toThrow('missing SDK')
    await expect(probeCursorSdkReadiness(new AbortController().signal, {
      checkInstallation: async () => { throw new Error('missing native helper') }
    })).rejects.toThrow('missing native helper')
  })

  it('maps the Agent default model to Cursor auto', () => {
    expect(normalizeCursorModel('default')).toBe('auto')
    expect(normalizeCursorModel(undefined)).toBe('auto')
    expect(normalizeCursorModel(' composer-2 ')).toBe('composer-2')
  })
})
