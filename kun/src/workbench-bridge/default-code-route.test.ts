import { describe, expect, it } from 'vitest'
import { AgentWorkbenchPolicySchema, resolveWorkbenchPolicy } from '../contracts/workbench-policy.js'

describe('AgentWorkbenchPolicy defaultCodeRoute', () => {
  it('validates and preserves defaultCodeRoute for Kun agents', () => {
    const policy = AgentWorkbenchPolicySchema.parse({
      code: 'auto',
      work: 'read',
      maxActiveTasks: 3,
      defaultCodeRoute: {
        harnessId: 'claude-code',
        model: 'claude-sonnet-4-6',
        credentialMode: 'native-login'
      }
    })
    expect(resolveWorkbenchPolicy(policy, 'kun').defaultCodeRoute).toEqual({
      harnessId: 'claude-code',
      model: 'claude-sonnet-4-6',
      credentialMode: 'native-login'
    })
  })

  it('strips defaultCodeRoute when resolving policy for external executor agents', () => {
    const resolved = resolveWorkbenchPolicy({
      code: 'confirm',
      work: 'read',
      maxActiveTasks: 2,
      defaultCodeRoute: {
        harnessId: 'codex',
        model: 'gpt-5-codex'
      }
    }, 'external')
    expect(resolved.defaultCodeRoute).toBeUndefined()
    expect(resolved.work).toBe('read')
  })
})
