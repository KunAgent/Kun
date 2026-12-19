import { describe, expect, it } from 'vitest'
import {
  AcpApprovalMemo,
  AcpPendingPermissions,
  acpCommandMemoKey,
  acpEnvDigest,
  acpExecutionDetail,
  acpPermissionTargets,
  approvalRequestFromAcp,
  isDisallowedAcpTerminalEnvName,
  pickPermissionOutcome,
  type AcpPermissionOption
} from './acp-permission.js'
import type { ApprovalResolution } from '../../domain/approval.js'

const once = { optionId: 'same', name: 'Once', kind: 'allow_once' as const }
const ambiguousMenus: AcpPermissionOption[][] = [
  [once, { optionId: 'same', name: 'Always', kind: 'allow_always' }],
  [once, { optionId: 'same', name: 'Reject', kind: 'reject_once' }],
  [once, { optionId: 'same', name: 'Also once', kind: 'allow_once' }],
  Array.from({ length: 33 }, (_, index) => ({ ...once, optionId: `option-${index}` }))
]
const decisions: Array<'allow' | 'deny' | 'cancelled' | ApprovalResolution> = [
  'allow', 'deny', 'cancelled',
  { decision: 'allow', reviewer: 'agent' },
  { decision: 'allow', reviewer: 'user', choice: { optionId: 'same' } },
  { decision: 'deny', reviewer: 'user', choice: { optionId: 'same' } },
  { decision: 'deny', reviewer: 'user', choice: { cancelled: true } }
]

describe('ACP permission menu integrity', () => {
  it.each(ambiguousMenus.map((menu, index) => ({ menu, index })))('fails closed for invalid menu $index on every decision path', ({ menu }) => {
    for (const decision of decisions) {
      expect(pickPermissionOutcome(menu, decision)).toEqual({ outcome: { outcome: 'cancelled' } })
    }
  })
})

describe('ACP execution detail', () => {
  it('reads the declared command and cwd from raw input', () => {
    expect(acpExecutionDetail({
      kind: 'execute',
      rawInput: { command: 'npm', args: ['test', '--silent'], cwd: '/repo' }
    })).toEqual({ command: 'npm test --silent', cwd: '/repo' })
  })

  it('preserves every element of array commands alongside extra args', () => {
    expect(acpExecutionDetail({
      kind: 'execute',
      rawInput: { command: ['git', 'status'] }
    })).toEqual({ command: 'git status' })
    expect(acpExecutionDetail({
      kind: 'execute',
      rawInput: { command: ['git', 'status'], args: ['--short'] }
    })).toEqual({ command: 'git status --short' })
  })

  it('never promotes a display title into an authorized command', async () => {
    const params = {
      sessionId: 'sess',
      toolCall: { toolCallId: 't1', kind: 'execute', title: 'rm -rf /important' },
      options: []
    } as unknown as Parameters<typeof acpPermissionTargets>[0]
    expect(acpExecutionDetail(params.toolCall)).toEqual({})
    await expect(acpPermissionTargets(params, async (path) => path)).resolves.toEqual([])
  })

  it('keeps resolved file_write locations only for mutating file kinds', async () => {
    for (const kind of ['edit', 'delete', 'move'] as const) {
      const params = {
        sessionId: 'sess',
        toolCall: {
          toolCallId: `t-${kind}`, kind, title: kind,
          locations: [{ path: 'src/a.ts' }, { path: 'src/b.ts' }]
        },
        options: []
      } as unknown as Parameters<typeof acpPermissionTargets>[0]
      await expect(acpPermissionTargets(params, async (path) => `/repo/${path}`)).resolves.toEqual([
        { kind: 'file_write', target: '/repo/src/a.ts' },
        { kind: 'file_write', target: '/repo/src/b.ts' }
      ])
    }

    for (const kind of ['read', 'fetch', 'search', 'think', 'switch_mode', 'other'] as const) {
      const params = {
        sessionId: 'sess',
        toolCall: {
          toolCallId: `t-${kind}`, kind, title: kind,
          locations: [{ path: 'src/secret.ts' }]
        },
        options: []
      } as unknown as Parameters<typeof acpPermissionTargets>[0]
      await expect(acpPermissionTargets(params, async (path) => `/repo/${path}`)).resolves.toEqual([])
    }

    const execWithLocation = {
      sessionId: 'sess',
      toolCall: {
        toolCallId: 't-exec', kind: 'execute', title: 'run',
        locations: [{ path: 'src/secret.ts' }],
        rawInput: { command: ['git', 'status'] }
      },
      options: []
    } as unknown as Parameters<typeof acpPermissionTargets>[0]
    await expect(acpPermissionTargets(execWithLocation, async (path) => `/repo/${path}`, { defaultCwd: '/repo' })).resolves.toEqual([
      { kind: 'command', target: acpCommandMemoKey({ argv: ['git', 'status'], cwd: '/repo', env: [] }) }
    ])
  })

  it('distinguishes argv boundaries, cwd, and env digests in canonical command memo keys', () => {
    const a = acpCommandMemoKey({ argv: ['echo', 'a b'], cwd: '/repo', env: [] })
    const b = acpCommandMemoKey({ argv: ['echo', 'a', 'b'], cwd: '/repo', env: [] })
    const c = acpCommandMemoKey({ argv: ['echo', 'a b'], cwd: '/repo/sub', env: [] })
    const d = acpCommandMemoKey({ argv: ['echo', 'a b'], cwd: '/repo', env: [{ name: 'FOO', value: '1' }] })
    const e = acpCommandMemoKey({ argv: ['echo', 'a b'], cwd: '/repo', env: [{ name: 'FOO', value: '2' }] })
    expect(new Set([a, b, c, d, e]).size).toBe(5)
    // Order-independent and last-write-wins env digest.
    expect(acpEnvDigest([{ name: 'B', value: '2' }, { name: 'A', value: '1' }]))
      .toBe(acpEnvDigest([{ name: 'A', value: '0' }, { name: 'A', value: '1' }, { name: 'B', value: '2' }]))
  })

  it.each([
    { cwd: 42 },
    { cwd: '   ' },
    { envNames: ['MODE'], envDigest: acpEnvDigest([{ name: 'MODE', value: 'test' }]) }
  ])('does not grant the default cwd and empty env for incomplete command inputs %o', async (fields) => {
    await expect(acpPermissionTargets({
      sessionId: 'sess',
      toolCall: { toolCallId: 't-incomplete', kind: 'execute', title: 'run', rawInput: { command: 'run', ...fields } },
      options: []
    }, async (path) => path, { defaultCwd: '/repo' })).resolves.toEqual([])
  })

  it('consumes once memo entries while preserving always entries for the turn', () => {
    const memo = new AcpApprovalMemo()
    memo.mark('turn-1', 'file_write', '/repo/a.ts', 'once')
    expect(memo.consume('turn-1', 'file_write', '/repo/a.ts')).toBe(true)
    expect(memo.consume('turn-1', 'file_write', '/repo/a.ts')).toBe(false)

    memo.mark('turn-1', 'command', 'k1', 'always')
    expect(memo.consume('turn-1', 'command', 'k1')).toBe(true)
    expect(memo.consume('turn-1', 'command', 'k1')).toBe(true)
    memo.clear('turn-1')
    expect(memo.consume('turn-1', 'command', 'k1')).toBe(false)
  })

  it('flags dangerous terminal env names case-insensitively and skips memoizing them', async () => {
    for (const name of [
      'PATH', 'path', 'LD_PRELOAD', 'DYLD_INSERT_LIBRARIES', 'NODE_OPTIONS',
      'BASH_ENV', 'PYTHONPATH', 'GIT_SSH_COMMAND', 'ELECTRON_RUN_AS_NODE',
      'HTTP_PROXY', 'https_proxy', 'OPENSSL_CONF', 'BASH_FUNC_evil%%',
      'GIT_DIR', 'GIT_PAGER', 'PAGER', 'EDITOR', 'VISUAL', 'HOME', 'SHELL',
      'GCONV_PATH', 'PYTHONBREAKPOINT', 'DOTNET_STARTUP_HOOKS',
      'CORECLR_PROFILER', 'RUSTC_WRAPPER',
      'BAD=NAME', 'BAD\0NAME', '__proto__'
    ]) {
      expect(isDisallowedAcpTerminalEnvName(name), name).toBe(true)
    }
    expect(isDisallowedAcpTerminalEnvName('CI')).toBe(false)
    expect(isDisallowedAcpTerminalEnvName('MY_SAFE_FLAG')).toBe(false)

    const params = {
      sessionId: 'sess',
      toolCall: {
        toolCallId: 't-env', kind: 'execute', title: 'node',
        rawInput: { command: 'node', args: ['-v'], env: [{ name: 'NODE_OPTIONS', value: '--require ./x.js' }] }
      },
      options: []
    } as unknown as Parameters<typeof acpPermissionTargets>[0]
    await expect(acpPermissionTargets(params, async (p) => p, { defaultCwd: '/repo' })).resolves.toEqual([])
  })

  it('deduplicates resolved file_write paths so duplicate locations do not inflate allow_once', async () => {
    const params = {
      sessionId: 'sess',
      toolCall: {
        toolCallId: 't-dup',
        kind: 'edit',
        title: 'edit',
        locations: [{ path: 'src/a.ts' }, { path: './src/a.ts' }, { path: 'src/a.ts' }, { path: 'src/b.ts' }]
      },
      options: []
    } as unknown as Parameters<typeof acpPermissionTargets>[0]
    const targets = await acpPermissionTargets(
      params,
      async (path) => `/repo/${path.replace(/^\.\//, '')}`
    )
    expect(targets).toEqual([
      { kind: 'file_write', target: '/repo/src/a.ts' },
      { kind: 'file_write', target: '/repo/src/b.ts' }
    ])
  })

  it.each(['before', 'after'])('summarizes env %s the 16 KiB preview cutoff without exposing values or caching approval', async (position) => {
    const padding = 'x'.repeat(20 * 1024)
    const env = [{ name: 'CUSTOM_FLAG', value: 'secret-value' }, { name: 'ALPHA', value: '1' }]
    const params = {
      sessionId: 'sess',
      toolCall: {
        toolCallId: 't-big',
        kind: 'execute',
        title: 'run tool',
        rawInput: { command: 'echo', args: ['hi'], ...(position === 'before' ? { env, padding } : { padding, env }) }
      },
      options: []
    } as unknown as Parameters<typeof acpPermissionTargets>[0]

    const approval = approvalRequestFromAcp({
      params,
      threadId: 'thread-1',
      turnId: 'turn-1',
      workspace: '/repo',
      approvalId: 'appr-1'
    })
    expect(approval.action?.arguments).toMatchObject({
      envNames: ['ALPHA', 'CUSTOM_FLAG'],
      envDigest: acpEnvDigest(env)
    })
    expect(JSON.stringify(approval.action?.arguments)).not.toContain('secret-value')
    await expect(acpPermissionTargets(params, async (p) => p, { defaultCwd: '/repo' })).resolves.toEqual([])
  })

  it('does not delete a newer session slot set when an older cancelled slot finishes', async () => {
    const pending = new AcpPendingPermissions()
    const first = pending.track('sess-1')
    pending.cancelAll('sess-1')
    await first.cancelled

    const second = pending.track('sess-1')
    first.done()
    let secondCancelled = false
    void second.cancelled.then(() => { secondCancelled = true })
    pending.cancelAll('sess-1')
    await second.cancelled
    expect(secondCancelled).toBe(true)
    second.done()
  })
})
