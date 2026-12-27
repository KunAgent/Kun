import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { describe, expect, it, vi } from 'vitest'
import type { ToolHostContext } from '../../ports/tool-host.js'
// Initialize the builtin registry first: it eagerly constructs bash tools.
import './local-tool-host.js'
import { createBashLocalTool, stopBashSessionById } from './builtin-bash-tool.js'
import { readBashSessionPayload } from './builtin-bash-session-state.js'
import { createVerifyChangesLocalTool } from './builtin-verify-tool.js'

// Exercise the real queue independently of host pressure during the test run.
vi.mock('../../process/verification-memory.js', () => ({ verificationMemoryPressure: async () => false }))

function context(workspace: string, threadId: string, abortSignal = new AbortController().signal): ToolHostContext {
  return { threadId, workspace, turnId: 'turn', abortSignal, sandboxMode: 'workspace-write',
    approvalPolicy: 'auto', awaitApproval: async () => 'allow' }
}

describe('cross-thread verification admission', () => {
  it.skipIf(process.platform === 'win32')('keeps a real background job admitted past tool return without blocking ordinary commands', async () => {
    const root = await mkdtemp(join(tmpdir(), 'kun-check-queue-'))
    const bg = createBashLocalTool({ backgroundShellDataDir: root, defaultBackgroundTimeoutSeconds: 10 })
    const exec = vi.fn(async () => ({ exitCode: 0 }))
    const other = createBashLocalTool({ operations: { exec } })
    const git = vi.fn()
    const verify = createVerifyChangesLocalTool({ runCommand: async command => {
      git(command.label)
      return { ...command, exitCode: 0, durationMs: 0, output: '' }
    } })
    const progress = vi.fn()
    let session: string | undefined
    try {
      // A tiny stand-in for a test runner. No actual test pool or high memory use.
      await writeFile(join(root, 'vitest'), '#!/bin/sh\necho "$VITEST_MAX_WORKERS" > workers\nwhile [ ! -f finish ]; do sleep 0.05; done\n', { mode: 0o755 })
      const start = await bg.execute({ command: './vitest run', background: true }, context(root, 'first'))
      expect(start.isError).not.toBe(true)
      session = (start.output as { session_id: string }).session_id
      await vi.waitFor(async () => {
        expect(await readBashSessionPayload(session!), 'background runner').toMatchObject({ status: 'running' })
        expect(await readFile(join(root, 'workers'), 'utf8')).toBe('1\n')
      }, { timeout: 2500 })
      const next = verify.execute({}, context(root, 'second'), progress)
      const abort = new AbortController()
      const skipped = other.execute({ command: 'npm test' }, context(root, 'third', abort.signal))
      await other.execute({ command: 'git status' }, context(root, 'fourth'))
      expect(git).not.toHaveBeenCalled()
      expect(progress).toHaveBeenCalledWith({ output: expect.objectContaining({ status: 'queued', queue_position: 1 }) })
      abort.abort()
      expect((await skipped).isError).toBe(true)
      await writeFile(join(root, 'finish'), '')
      expect((await next).output).toMatchObject({ status: 'skipped' })
      expect(git).toHaveBeenCalledTimes(3)
      expect(exec).toHaveBeenCalledTimes(1)
      expect(exec).toHaveBeenCalledWith('git status', root, expect.anything())
    } finally {
      if (session) await stopBashSessionById(session)
      await rm(root, { recursive: true, force: true })
    }
  }, 15_000)
})
