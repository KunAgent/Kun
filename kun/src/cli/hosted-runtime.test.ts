import { describe, expect, it } from 'vitest'
import { applyHostedEnv } from './hosted-runtime.js'

describe('applyHostedEnv', () => {
  it('protects Manager stack identity variables and clears omitted Runtime bridge variables', () => {
    const env: Record<string, string | undefined> = {
      KUN_PROCESS_STACK_OWNER_PID: '1001',
      KUN_PROCESS_STACK_OWNER_BIRTH: '133800000000000000',
      KUN_OWNED_PROCESS_GUARD_BIN: '/app/resources/native/owned-process-guard',
      KUN_APP_SESSION_OWNER: '{"ownerPid":1001}',
      KUN_APP_SESSION_RESERVATION: '/data/.app-session',
      KUN_BROWSER_USE_BRIDGE_URL: 'http://127.0.0.1:9999',
      KUN_BROWSER_USE_BRIDGE_TOKEN: 'stale-token',
      KUN_MANAGER_TOKEN: 'manager-secret'
    }

    const restore = applyHostedEnv({
      KUN_PROCESS_STACK_OWNER_PID: '9999',
      KUN_PROCESS_STACK_OWNER_BIRTH: 'stale-birth',
      KUN_OWNED_PROCESS_GUARD_BIN: '/wrong/guard',
      KUN_APP_SESSION_OWNER: '{"ownerPid":9999}',
      KUN_APP_SESSION_RESERVATION: '/wrong/.app-session',
      KUN_RUNTIME_TOKEN: 'runtime-secret',
      KUN_MANAGER_BASE_URL: 'http://127.0.0.1:43000'
    }, env, 'linux')

    expect(env.KUN_PROCESS_STACK_OWNER_PID).toBe('1001')
    expect(env.KUN_PROCESS_STACK_OWNER_BIRTH).toBe('133800000000000000')
    expect(env.KUN_OWNED_PROCESS_GUARD_BIN).toBe('/app/resources/native/owned-process-guard')
    expect(env.KUN_APP_SESSION_OWNER).toBe('{"ownerPid":1001}')
    expect(env.KUN_APP_SESSION_RESERVATION).toBe('/data/.app-session')
    expect(env.KUN_BROWSER_USE_BRIDGE_URL).toBeUndefined()
    expect(env.KUN_BROWSER_USE_BRIDGE_TOKEN).toBeUndefined()
    expect(env.KUN_RUNTIME_TOKEN).toBe('runtime-secret')
    expect(env.KUN_MANAGER_BASE_URL).toBe('http://127.0.0.1:43000')

    restore()
    expect(env.KUN_BROWSER_USE_BRIDGE_URL).toBe('http://127.0.0.1:9999')
    expect(env.KUN_BROWSER_USE_BRIDGE_TOKEN).toBe('stale-token')
    expect(env.KUN_RUNTIME_TOKEN).toBeUndefined()
    expect(env.KUN_MANAGER_BASE_URL).toBeUndefined()
    expect(env.KUN_MANAGER_TOKEN).toBe('manager-secret')
  })

  it('preserves Windows environment key casing across apply and restore', () => {
    const env: Record<string, string | undefined> = {
      Path: 'C:\\Windows\\System32',
      ComSpec: 'C:\\Windows\\System32\\cmd.exe',
      KUN_PROCESS_STACK_OWNER_BIRTH: '133800000000000000'
    }

    const restore = applyHostedEnv({
      PATH: 'C:\\Windows\\System32;C:\\Tools',
      COMSPEC: 'C:\\Windows\\System32\\cmd.exe',
      kun_process_stack_owner_birth: 'overwrite-attempt'
    }, env, 'win32')

    expect(env.Path).toBe('C:\\Windows\\System32;C:\\Tools')
    expect('PATH' in env).toBe(false)
    expect(env.ComSpec).toBe('C:\\Windows\\System32\\cmd.exe')
    expect(env.KUN_PROCESS_STACK_OWNER_BIRTH).toBe('133800000000000000')

    restore()
    expect(env.Path).toBe('C:\\Windows\\System32')
    expect('PATH' in env).toBe(false)
    expect(env.ComSpec).toBe('C:\\Windows\\System32\\cmd.exe')
  })
})
