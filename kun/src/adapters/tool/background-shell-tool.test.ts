import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ToolHostContext } from '../../ports/tool-host.js'
import { LocalToolHost } from './local-tool-host.js'
import { createBackgroundShellTool } from './background-shell-tool.js'
import {
  createBashLocalTool,
  listBashSessionRecords,
  readBashSessionPayload,
  stopBashSessionById,
  writeBashSessionStdin
} from './builtin-bash-tool.js'

const workspaces: string[] = []

afterEach(async () => {
  const sessions = await listBashSessionRecords()
  await Promise.all(sessions.map((session) => stopBashSessionById(session.id)))
  await Promise.all(workspaces.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

function makeContext(
  workspace: string,
  overrides: Partial<ToolHostContext> = {}
): ToolHostContext {
  return {
    threadId: 'thr_bg_owner',
    turnId: 'turn_bg_1',
    workspace,
    approvalPolicy: 'on-request',
    sandboxMode: 'danger-full-access',
    abortSignal: new AbortController().signal,
    awaitApproval: async () => 'allow',
    ...overrides
  }
}

describe('background_shell approval and thread isolation', () => {
  it.each(['on-request', 'suggest'] as const)(
    'requires explicit approval for action="write" under danger-full-access + %s while keeping list auto',
    async (approvalPolicy) => {
      const workspace = await mkdtemp(join(tmpdir(), 'kun-bg-approval-'))
      const dataDir = await mkdtemp(join(tmpdir(), 'kun-bg-data-'))
      workspaces.push(workspace, dataDir)
      const host = new LocalToolHost({
        tools: [createBashLocalTool({ backgroundShellDataDir: dataDir }), createBackgroundShellTool()],
        hooks: [{
          phase: 'PreToolUse',
          toolNames: ['background_shell'],
          run: () => ({ decision: 'allow' })
        }]
      })

      const started = await host.execute(
        {
          callId: 'call_start',
          toolName: 'bash',
          arguments: { command: 'cat', background: true }
        },
        makeContext(workspace, { approvalPolicy: 'auto' })
      )
      expect(started.item).toMatchObject({ kind: 'tool_result', isError: false })
      if (started.item.kind !== 'tool_result') throw new Error('expected tool_result')
      const sessionId = String((started.item.output as { session_id: string }).session_id)
      expect(sessionId).toMatch(/^[a-z0-9]{8}$/)

      const listApproval = vi.fn(async () => 'deny' as const)
      const listed = await host.execute(
        { callId: 'call_list', toolName: 'background_shell', arguments: { action: 'list' } },
        makeContext(workspace, { approvalPolicy, awaitApproval: listApproval })
      )
      expect(listApproval).not.toHaveBeenCalled()
      expect(listed.item).toMatchObject({ kind: 'tool_result', isError: false })

      const writeApproval = vi.fn(async () => 'deny' as const)
      const deniedWrite = await host.execute(
        {
          callId: 'call_write_deny',
          toolName: 'background_shell',
          arguments: { action: 'write', session_id: sessionId, input: 'hello\n', yield_seconds: 1 }
        },
        makeContext(workspace, { approvalPolicy, awaitApproval: writeApproval })
      )
      expect(writeApproval).toHaveBeenCalledOnce()
      expect(deniedWrite.item).toMatchObject({
        kind: 'tool_result',
        isError: true,
        output: { code: 'approval_denied' }
      })

      const autoApproval = vi.fn(async () => 'deny' as const)
      const fullAccessWrite = await host.execute(
        {
          callId: 'call_write_full_access',
          toolName: 'background_shell',
          arguments: { action: 'write', session_id: sessionId, input: 'hi\n', yield_seconds: 1 }
        },
        makeContext(workspace, { approvalPolicy: 'auto', awaitApproval: autoApproval })
      )
      expect(autoApproval).not.toHaveBeenCalled()
      expect(fullAccessWrite.item).toMatchObject({ kind: 'tool_result', isError: false })
    }
  )

  it('rejects empty and whitespace-only threadId so it cannot bypass cross-thread isolation', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'kun-bg-thread-'))
    const dataDir = await mkdtemp(join(tmpdir(), 'kun-bg-thread-data-'))
    workspaces.push(workspace, dataDir)
    const host = new LocalToolHost({
      tools: [createBashLocalTool({ backgroundShellDataDir: dataDir }), createBackgroundShellTool()]
    })
    const started = await host.execute(
      {
        callId: 'call_start_iso',
        toolName: 'bash',
        arguments: { command: 'sleep 10', background: true }
      },
      makeContext(workspace, { approvalPolicy: 'auto', threadId: 'thr_secret_owner' })
    )
    expect(started.item).toMatchObject({ kind: 'tool_result', isError: false })
    if (started.item.kind !== 'tool_result') throw new Error('expected tool_result')
    const sessionId = String((started.item.output as { session_id: string }).session_id)
    expect(sessionId).toMatch(/^[a-z0-9]{8}$/)

    expect(await readBashSessionPayload(sessionId, '')).toBeNull()
    expect(await readBashSessionPayload(sessionId, '   ')).toBeNull()
    expect(await writeBashSessionStdin(sessionId, 'x\n', 1, '')).toBeNull()
    expect(await stopBashSessionById(sessionId, '')).toBe(false)
    expect(await listBashSessionRecords('')).toEqual([])
    expect(await listBashSessionRecords('   ')).toEqual([])

    const emptyThreadRead = await host.execute(
      { callId: 'call_empty_read', toolName: 'background_shell', arguments: { action: 'read', session_id: sessionId } },
      makeContext(workspace, { approvalPolicy: 'auto', threadId: '' })
    )
    expect(emptyThreadRead.item).toMatchObject({
      kind: 'tool_result',
      isError: true,
      output: { error: 'background shell session not found' }
    })

    const emptyThreadList = await host.execute(
      { callId: 'call_empty_list', toolName: 'background_shell', arguments: { action: 'list' } },
      makeContext(workspace, { approvalPolicy: 'auto', threadId: '' })
    )
    expect(emptyThreadList.item).toMatchObject({
      kind: 'tool_result',
      output: { sessions: [], running: 0 }
    })

    // Unscoped administrative call (`threadId === undefined`) still resolves.
    expect(await stopBashSessionById(sessionId)).toBe(true)
  })
})
