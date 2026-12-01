import { describe, expect, it, vi } from 'vitest'
import {
  cloudActionHandler,
  cloudActivity,
  cloudCapabilities,
  compactCloudInput,
  localSaveStatus,
  notebookStatusLabels,
  organizationScope,
  refreshCloudStatus,
  type CloudStatusLike
} from './cloud-input'

const status: CloudStatusLike = {
  identity: 'account-11111111-1111-1111-1111-111111111111',
  scope: 'draft-scope-must-not-be-used',
  signedIn: true,
  enabled: true,
  pending: 0,
  conflicts: [],
  recovery: 0,
  omitted: 0,
  pause: null,
  lastSync: 1_766_000_000_000
}

describe('cloud feed', () => {
  it('uses the notebook identity, never the draft scope', () => {
    expect(organizationScope(status)).toBe(status.identity)
    expect(organizationScope({ ...status, identity: '' })).toBeNull()
    expect(organizationScope(null)).toBeNull()
  })

  it('never infers syncing from queued items', () => {
    expect(cloudActivity(false)).toBe('idle')
    expect(cloudActivity(true)).toBe('enabling')
    const pending = compactCloudInput({ status: { ...status, pending: 12 } })
    expect(pending.activity).toBe('idle')
    expect(pending.status?.pending).toBe(12)
  })

  it('passes an IPC rejection through raw instead of printing it', () => {
    const error = new Error("Error invoking remote method 'daily-notes:cloud-status': vip_expired")
    const view = compactCloudInput({ status: null, error })
    expect(view.error).toBe(error)
    expect(typeof view.error).not.toBe('string')
  })

  it('keeps the local save label independent from cloud state', () => {
    expect(localSaveStatus({ status: 'saving' })).toBe('saving')
    expect(localSaveStatus({ status: 'conflict' })).toBe('conflict')
    expect(localSaveStatus(undefined)).toBe('idle')
    const labels = notebookStatusLabels({ page: { status: 'saved' }, status: { ...status, pending: 3 } })
    expect(labels.local).toBe('saved')
    expect(labels.pending).toBe(3)
    // A saved draft is not a synced notebook.
    expect(labels.cloud.activity).toBe('idle')
  })
})

describe('cloud capabilities and actions', () => {
  it('shows no write actions without the real bridge', () => {
    expect(cloudCapabilities(undefined)).toEqual({
      configure: false,
      privacy: false,
      recovery: false,
      retry: false
    })
    expect(cloudCapabilities({ cloudStatus: async () => status })).toEqual({
      configure: false,
      privacy: false,
      recovery: false,
      retry: true
    })
  })

  it('refreshing reads status only', async () => {
    const cloudStatus = vi.fn(async () => status)
    const configureCloud = vi.fn(async () => undefined)
    await refreshCloudStatus({ cloudStatus, configureCloud })
    expect(cloudStatus).toHaveBeenCalledTimes(1)
    expect(configureCloud).not.toHaveBeenCalled()
    await expect(refreshCloudStatus(null)).resolves.toBeNull()
  })

  it('maps one toolbar action at a time onto the real bridge', async () => {
    const configure = vi.fn(async () => undefined)
    const refresh = vi.fn(async () => undefined)
    const handle = cloudActionHandler({
      capabilities: { configure: true, privacy: true, recovery: true, retry: true },
      configure,
      refresh,
      identity: status.identity
    })

    await handle({ kind: 'retry-status', label: 'Retry', tone: 'quiet' })
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(configure).not.toHaveBeenCalled()

    await handle({ kind: 'enable', label: 'Enable', tone: 'primary' })
    expect(configure).toHaveBeenLastCalledWith('enable', status.identity)

    await handle({ kind: 'resolve-conflict', label: 'Keep', tone: 'secondary', opId: 'op-1', keepLocal: true })
    expect(configure).toHaveBeenLastCalledWith({ opId: 'op-1', keepLocal: true }, status.identity)
  })

  it('drops actions the host cannot perform', async () => {
    const configure = vi.fn(async () => undefined)
    const handle = cloudActionHandler({
      capabilities: { configure: false, retry: false },
      configure,
      identity: status.identity
    })
    await handle({ kind: 'enable', label: 'Enable', tone: 'primary' })
    await handle({ kind: 'retry-status', label: 'Retry', tone: 'quiet' })
    expect(configure).not.toHaveBeenCalled()
  })
})
