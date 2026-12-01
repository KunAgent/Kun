import { describe, expect, it } from 'vitest'
import { buildCloudView, classifyCloudError, cloudErrorCode, formatSyncTime, localSaveLabel,
  type CompactCloudInput, type CompactCloudStatus } from './cloud-status'

const enabled: CompactCloudStatus = {
  identity: 'synthetic:test:account', signedIn: true, bound: true, enabled: true,
  pending: 0, conflicts: [], recovery: 0, omitted: 0, pause: null, lastSync: 1700000000000
}
const disabled = { ...enabled, enabled: false }
const conflict = { opId: 'one', local: 'synthetic local', cloud: 'synthetic cloud', keep: true }
const all = { configure: true, retry: true, privacy: true, recovery: true }
const kinds = (input: CompactCloudInput, capabilities = all) =>
  buildCloudView(input, capabilities).actions.map(action => action.kind)

describe('cloud error classification', () => {
  it.each(['', ' \n\t', new Error(''), { message: '  ' }, null, undefined])('ignores empty errors: %s', error => {
    expect(classifyCloudError(error)).toBeNull()
    expect(buildCloudView({ status: enabled, error }).phase).toBe('synced')
  })

  it('parses plain and Electron-wrapped machine codes', () => {
    expect(cloudErrorCode('Error: vip_expired')).toBe('vip_expired')
    expect(cloudErrorCode(new Error("Error invoking remote method 'daily-notes:cloud-configure': Error: todo_service_not_ready\nstack")))
      .toBe('todo_service_not_ready')
    expect(cloudErrorCode('unrecognized text with a path')).toBeNull()
  })

  it.each([
    ['todo_service_not_ready', 'permission-unconfirmed'], ['entitlements_unavailable', 'permission-unconfirmed'],
    ['vip_todo_cloud_sync_required', 'membership-required'], ['vip_expired', 'expired'],
    ['todo_client_not_allowed', 'client-blocked'], ['todo_sync_paused', 'paused'],
    ['ACCOUNT_CHANGED', 'account-changed'], ['LOGIN_REQUIRED', 'login-required'],
    ['todo_unavailable', 'service-unavailable'], ['fetch failed with details', 'service-unavailable']
  ])('maps %s as %s', (code, phase) => {
    expect(classifyCloudError(code)).toBe(phase)
  })

  it.each(['SENSITIVE_UNKNOWN_CODE', 'private payload text: /synthetic/home'])('does not echo unknown text %s', error => {
    for (const input of [{ status: enabled, error }, { status: { ...enabled, pause: error } }]) {
      const view = buildCloudView(input, all)
      expect(view.phase).toBe('unknown')
      expect(JSON.stringify(view)).not.toContain(error)
    }
  })
})

describe('cloud status and actions', () => {
  it('reads only when status capability exists, otherwise stays local-only', () => {
    expect(buildCloudView({ error: '' }, { retry: true }).phase).toBe('reading')
    const unsupported = buildCloudView({ status: null, error: '' }, { configure: true, privacy: true })
    expect(unsupported.phase).toBe('off')
    expect(unsupported.actions).toEqual([])
  })

  it.each([
    { ...enabled, signedIn: false, recovery: 1, conflicts: [conflict] },
    { ...disabled, identity: undefined, recovery: 1 },
    { ...disabled, identity: ' ', recovery: 1 }
  ])('never exposes actions without a current signed-in identity', status => {
    expect(kinds({ status })).toEqual([])
  })

  it.each(['ACCOUNT_CHANGED', 'LOGIN_REQUIRED'])('does not expose stale actions or conflict data on %s', error => {
    const view = buildCloudView({ status: { ...enabled, conflicts: [conflict], recovery: 1 }, error }, all)
    expect(view.actions.map(action => action.kind)).toEqual(error === 'ACCOUNT_CHANGED' ? ['retry-status'] : [])
    expect(view.privacy).toEqual([])
    expect(view.conflict).toBeUndefined()
    expect(view.lastSyncLabel).toBeUndefined()
  })

  it('keeps initial opt-in distinct from explicit resuming of a bound local copy', () => {
    const first = buildCloudView({ status: { ...disabled, bound: false } }, all)
    const resume = buildCloudView({ status: disabled }, all)
    expect(first.actions[0]).toMatchObject({ kind: 'enable', label: '开启会员同步' })
    expect(first.optInNote).toBeTruthy()
    expect(resume.actions[0]).toMatchObject({ kind: 'enable', label: '恢复本机同步' })
    expect(resume.optInNote).toBeUndefined()
    expect(buildCloudView({ status: { ...disabled, conflicts: [conflict] } }, all).actions)
      .toContainEqual(expect.objectContaining({ kind: 'enable', label: '恢复本机同步' }))
    expect(buildCloudView({ status: disabled, activity: 'enabling' }, all).phase).toBe('enabling')
    expect(kinds({ status: disabled, error: 'vip_expired' })).not.toContain('enable')
  })

  it('offers status refresh and local pause, never fake resume on server pause', () => {
    const input = { status: { ...enabled, pause: 'todo_sync_paused' }, error: '' }
    const view = buildCloudView(input, all)
    expect(view.phase).toBe('paused')
    expect(kinds(input)).toEqual(['retry-status', 'pause', 'privacy'])
    expect(view.actions[0].label).toBe('刷新同步状态')
    expect(view.lastSyncLabel).toMatch(/^上次成功：/)
    expect(kinds(input, { ...all, retry: false })).not.toContain('retry-status')
  })

  it.each(['vip_expired', 'todo_service_not_ready', 'todo_client_not_allowed', 'arbitrary failure text'])
    ('still lets the signed-in owner pause enabled sync on %s', error => {
      const input = { status: enabled, error }
      expect(kinds(input)).toContain('pause')
      expect(kinds(input)).not.toContain('enable')
      expect(kinds(input, { ...all, configure: false })).not.toContain('pause')
      expect(buildCloudView(input, all).phase).not.toBe('synced')
    })

  it('shows conflicts and allowed choices alongside failure and local pause', () => {
    const status = { ...enabled, conflicts: [conflict], pause: 'vip_expired', pending: 1 }
    const view = buildCloudView({ status }, all)
    expect(view.phase).toBe('expired')
    expect(view.conflict).toMatchObject({ local: conflict.local, cloud: conflict.cloud })
    expect(view.actions.filter(action => action.kind === 'resolve-conflict').map(action => action.keepLocal)).toEqual([false, true])
    expect(kinds({ status })).toContain('pause')
    const alternate = buildCloudView({ status: { ...status, pause: null, conflicts: [{ ...conflict, keep: false }] } }, all)
    expect(alternate.phase).toBe('conflict')
    expect(alternate.actions.filter(action => action.kind === 'resolve-conflict').map(action => action.keepLocal)).toEqual([false])
  })

  it('keeps history separate from current activity, omissions and local save', () => {
    const queued = buildCloudView({ status: { ...enabled, pending: 3, omitted: 2 }, error: '  ' }, all)
    expect(queued.phase).toBe('pending')
    expect(queued.lastSyncLabel).toContain('上次成功：')
    expect(queued.omittedNote).toContain('2')
    expect(buildCloudView({ status: enabled, activity: 'syncing' }).phase).toBe('syncing')
    expect(buildCloudView({ status: { ...enabled, lastSync: null } }).phase).toBe('enabled-unsynced')
    expect(localSaveLabel('saved')).toBe('已保存到本机')
    expect(formatSyncTime(enabled.lastSync!, 'invalid_locale')).toBeTruthy()
  })

  it('only offers recovery and privacy when the corresponding configure actions can run', () => {
    const input = { status: { ...enabled, recovery: 1 } }
    expect(kinds(input, { ...all, configure: false })).toEqual([])
    expect(kinds(input, { ...all, recovery: false, privacy: false })).toEqual(['pause'])
    expect(kinds(input)).toEqual(['pause', 'recovery', 'privacy'])
  })
})
