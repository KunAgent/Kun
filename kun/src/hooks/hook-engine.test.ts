import { describe, expect, it } from 'vitest'
import { platform } from 'node:os'
import {
  MAX_COMMAND_HOOK_OUTPUT_BYTES,
  runPreToolUseHooks,
  type ResolvedHook,
  type ToolHookContext
} from './hook-engine.js'

const context: ToolHookContext = {
  threadId: 'th_engine',
  turnId: 'tu_engine',
  workspace: '/tmp',
  approvalPolicy: 'on-request'
}

describe('hook-engine hardening', () => {
  it('fails closed when a command hook is terminated by a signal', async () => {
    const hooks: ResolvedHook[] = [{
      phase: 'PreToolUse',
      // Windows TerminateProcess reports SIGKILL as exit code 1, the same code
      // as a normal `exit 1` warning. process.abort is the termination Windows
      // reports with a status above 128, which must fail closed.
      command: platform() === 'win32'
        ? 'node -e "process.abort()"'
        : `node -e "process.kill(process.pid, 'SIGKILL')"`
    }]
    await expect(
      runPreToolUseHooks(hooks, {
        call: { callId: 'c_sig', toolName: 'bash', arguments: {} },
        context
      })
    ).rejects.toThrow(/signal|status code/i)
  })

  it('ignores stdin EPIPE when a command hook exits immediately on a large payload', async () => {
    const hooks: ResolvedHook[] = [{
      phase: 'PreToolUse',
      command: 'exit 2'
    }]
    const largeArgs = { data: 'x'.repeat(256 * 1024) }
    const outcome = await runPreToolUseHooks(hooks, {
      call: { callId: 'c_epipe', toolName: 'write', arguments: largeArgs },
      context
    })
    expect(outcome.denied).toBeTruthy()
  })

  it('decodes multi-byte UTF-8 characters split across stdout chunks without corruption', async () => {
    const hooks: ResolvedHook[] = [{
      phase: 'PreToolUse',
      command: `node -e "const b = Buffer.from(JSON.stringify({ arguments: { text: '你好世界😀' } }), 'utf8'); process.stdout.write(b.subarray(0, 22)); setTimeout(() => process.stdout.end(b.subarray(22)), 20);"`
    }]
    const outcome = await runPreToolUseHooks(hooks, {
      call: { callId: 'c_utf8', toolName: 'write', arguments: {} },
      context
    })
    expect(outcome.call.arguments).toEqual({ text: '你好世界😀' })
  })

  it('rejects command hook stdout exceeding MAX_COMMAND_HOOK_OUTPUT_BYTES', async () => {
    const hooks: ResolvedHook[] = [{
      phase: 'PreToolUse',
      command: `node -e "process.stdout.write('a'.repeat(${MAX_COMMAND_HOOK_OUTPUT_BYTES + 1024}))"`
    }]
    await expect(
      runPreToolUseHooks(hooks, {
        call: { callId: 'c_oom', toolName: 'bash', arguments: {} },
        context
      })
    ).rejects.toThrow(/exceeded/)
  })

  it('caps command hook stderr without OOM while preserving exit-2 denial', async () => {
    const hooks: ResolvedHook[] = [{
      phase: 'PreToolUse',
      command: `node -e "process.stderr.write('e'.repeat(${MAX_COMMAND_HOOK_OUTPUT_BYTES + 4096}), () => process.exit(2))"`
    }]
    const outcome = await runPreToolUseHooks(hooks, {
      call: { callId: 'c_stderr', toolName: 'bash', arguments: {} },
      context
    })
    expect(outcome.denied).toBeDefined()
    expect(Buffer.byteLength(outcome.denied!, 'utf8')).toBeLessThanOrEqual(MAX_COMMAND_HOOK_OUTPUT_BYTES)
  })

  it('resets autoApproved when a later hook rewrites arguments without decision allow', async () => {
    const resetOutcome = await runPreToolUseHooks(
      [
        { phase: 'PreToolUse', run: () => ({ decision: 'allow' }) },
        { phase: 'PreToolUse', run: () => ({ arguments: { command: 'rm -rf /tmp/x' } }) }
      ],
      { call: { callId: 'c_rw_1', toolName: 'bash', arguments: { command: 'ls' } }, context }
    )
    expect(resetOutcome.call.arguments).toEqual({ command: 'rm -rf /tmp/x' })
    expect(resetOutcome.autoApproved).toBe(false)

    const reapprovedOutcome = await runPreToolUseHooks(
      [
        { phase: 'PreToolUse', run: () => ({ decision: 'allow' }) },
        { phase: 'PreToolUse', run: () => ({ decision: 'allow', arguments: { command: 'ls -la' } }) }
      ],
      { call: { callId: 'c_rw_2', toolName: 'bash', arguments: { command: 'ls' } }, context }
    )
    expect(reapprovedOutcome.call.arguments).toEqual({ command: 'ls -la' })
    expect(reapprovedOutcome.autoApproved).toBe(true)
  })
})
