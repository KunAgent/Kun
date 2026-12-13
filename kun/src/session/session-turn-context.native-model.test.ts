import { describe, expect, it } from 'vitest'
import { modelForHarnessWire, resolveSessionPoolKey } from './session-turn-context.js'

describe('delegated native model boundary', () => {
  it('omits the native default sentinel for Codex and ACP model selection', () => {
    expect(modelForHarnessWire('default', 'native-login')).toBeUndefined()
    expect(modelForHarnessWire('gpt-5.6-sol', 'native-login')).toBe('gpt-5.6-sol')
  })

  it('preserves a real provider or gateway model named default', () => {
    expect(modelForHarnessWire('default', 'provider')).toBe('default')
    expect(modelForHarnessWire('default', 'kun-gateway')).toBe('default')
  })
})

describe('resolveSessionPoolKey', () => {
  const base = {
    harnessId: 'pi',
    credentialIdentity: 'cred-1',
    workspace: '/repo',
    networkFingerprint: 'net-1',
    reuseIdentity: 'reuse-1'
  }

  it('isolates thread-scoped harnesses across concurrent threads in the same workspace', () => {
    const parent = resolveSessionPoolKey({ ...base, poolScope: 'thread', threadId: 'thr_parent' })
    const branch = resolveSessionPoolKey({ ...base, poolScope: 'thread', threadId: 'thr_branch' })
    const parentAgain = resolveSessionPoolKey({ ...base, poolScope: 'thread', threadId: 'thr_parent' })
    const parentOtherWs = resolveSessionPoolKey({
      ...base,
      workspace: '/repo-2',
      poolScope: 'thread',
      threadId: 'thr_parent'
    })

    expect(parent).not.toBe(branch)
    expect(parent).toBe(parentAgain)
    expect(parent).not.toBe(parentOtherWs)
    expect(parent).toBe(`pi:cred-1:net-1:reuse-1:thread:${JSON.stringify(['thr_parent', '/repo'])}`)
  })

  it('preserves workspace and credential pool scopes', () => {
    expect(resolveSessionPoolKey({ ...base, poolScope: 'workspace', threadId: 'thr_a' }))
      .toBe('pi:cred-1:/repo:net-1:reuse-1')
    expect(resolveSessionPoolKey({ ...base, poolScope: 'credential', threadId: 'thr_a' }))
      .toBe('pi:cred-1:net-1:reuse-1')
  })
})
