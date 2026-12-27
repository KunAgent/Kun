import { spawn, type ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtemp, mkdir, readFile, realpath, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, test, vi } from 'vitest'
import { approvalTargetByteLimit } from '../../contracts/approvals.js'
import type { ApprovalRequest, ApprovalResolution } from '../../domain/approval.js'
import type { TurnItem } from '../../contracts/items.js'
import { AcpClientHost, type AcpClientContext } from './acp-client-host.js'
import type { AcpConnection } from './acp-connection.js'
import { ACP_CLIENT_METHODS, AcpError } from './acp-schema.js'

// Exercise the real queue independently of host pressure during the test run.
vi.mock('../../process/verification-memory.js', () => ({ verificationMemoryPressure: async () => false }))

type Handler = (params: unknown, ctx: { id: number; method: string }) => unknown

function fakeConn(): { conn: AcpConnection; handlers: Map<string, Handler> } {
  const handlers = new Map<string, Handler>()
  const conn = {
    rpc: {
      onRequest: (method: string, handler: Handler) => {
        handlers.set(method, handler)
        return { onNotification: () => undefined }
      }
    }
  } as unknown as AcpConnection
  return { conn, handlers }
}

async function makeHarness(input: {
  approve?: (req: ApprovalRequest) => Promise<'allow' | 'deny' | ApprovalResolution>
  elicit?: AcpClientContext['elicit']
  spawnTerminal?: (cmd: string, args: readonly string[], opts: { cwd: string; env: NodeJS.ProcessEnv }) => Promise<import('node:child_process').ChildProcess>
  stopTerminal?: (child: import('node:child_process').ChildProcess) => Promise<void>
} = {}) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'acp-host-')))
  const workspace = join(base, 'ws')
  const outside = join(base, 'outside')
  await mkdir(workspace, { recursive: true })
  await mkdir(outside, { recursive: true })
  await writeFile(join(outside, 'secret.txt'), 'outside-secret')
  await writeFile(join(workspace, 'inside.txt'), 'l1\nl2\nl3\nl4\n')

  const approvals: ApprovalRequest[] = []
  const recorded: TurnItem[] = []
  let checkpoints = 0
  let idSeq = 0
  const { conn, handlers } = fakeConn()
  const client = new AcpClientHost({
    spawnTerminal: input.spawnTerminal,
    stopTerminal: input.stopTerminal
  })
  client.attach(conn)
  const host = client.forConnection(conn)
  const ctx: AcpClientContext = {
    sessionId: 'sess-1',
    threadId: 'thread_1',
    turnId: 'turn_1',
    workspace,
    readRoots: [workspace],
    writeRoots: [workspace],
    approve: async (req) => {
      approvals.push(req)
      return input.approve ? input.approve(req) : 'allow'
    },
    ensureCheckpoint: async () => {
      checkpoints += 1
    },
    recordChange: (item) => {
      recorded.push(item)
    },
    ...(input.elicit ? { elicit: input.elicit } : {}),
    nextId: (p) => `${p}_${++idSeq}`
  }
  host.registerContext(ctx)
  const call = async <T>(method: string, params: unknown): Promise<T> => {
    const handler = handlers.get(method)
    if (!handler) throw new Error(`no handler for ${method}`)
    return handler(params, { id: 1, method }) as Promise<T>
  }
  return { host, handlers, call, ctx, workspace, outside, approvals, recorded, checkpointCount: () => checkpoints }
}

describe('AcpClientHost', () => {
  test('reads outside the workspace — including symlink escapes — are denied', async () => {
    const h = await makeHarness()
    await symlink(h.outside, join(h.workspace, 'link-out'), 'dir')
    for (const path of [
      join(h.outside, 'secret.txt'),
      join(h.workspace, 'link-out', 'secret.txt'),
      '../outside/secret.txt'
    ]) {
      const error = await h
        .call(ACP_CLIENT_METHODS.fsReadTextFile, { sessionId: 'sess-1', path })
        .then(() => null)
        .catch((e: unknown) => e as AcpError)
      expect(error).toBeInstanceOf(AcpError)
      expect((error as AcpError).rpcCode).toBe(-32001)
    }
  })

  test('reads inside the workspace honor line/limit', async () => {
    const h = await makeHarness()
    const res = await h.call<{ content: string }>(ACP_CLIENT_METHODS.fsReadTextFile, {
      sessionId: 'sess-1',
      path: 'inside.txt',
      line: 2,
      limit: 2
    })
    expect(res.content).toBe('l2\nl3')
  })

  test('write requires approval; deny leaves the file untouched', async () => {
    const h = await makeHarness({ approve: async () => 'deny' })
    const target = join(h.workspace, 'denied.txt')
    const error = await h
      .call(ACP_CLIENT_METHODS.fsWriteTextFile, {
        sessionId: 'sess-1',
        path: 'denied.txt',
        content: 'nope'
      })
      .then(() => null)
      .catch((e: unknown) => e as AcpError)
    expect(error).toBeInstanceOf(AcpError)
    expect((error as AcpError).rpcCode).toBe(-32001)
    expect(h.approvals).toHaveLength(1)
    expect(h.approvals[0].toolName).toBe('acp:fs.write')
    expect(h.approvals[0].action?.kind).toBe('file')
    await expect(readFile(target, 'utf8')).rejects.toThrow()
    expect(h.checkpointCount()).toBe(0)
  })

  test('allowed write checkpoints, writes, and records a file_change pair', async () => {
    const h = await makeHarness({ approve: async () => 'allow' })
    await h.call(ACP_CLIENT_METHODS.fsWriteTextFile, {
      sessionId: 'sess-1',
      path: 'new.txt',
      content: 'hello'
    })
    expect(h.approvals).toHaveLength(1)
    expect(h.checkpointCount()).toBe(1)
    expect(await readFile(join(h.workspace, 'new.txt'), 'utf8')).toBe('hello')
    expect(h.recorded.map((i) => i.kind)).toEqual(['tool_call', 'tool_result'])
    const result = h.recorded[1] as { toolName: string; output: { diffs: unknown[] } }
    expect(result.toolName).toBe('acp:fs.write')
    expect(result.output.diffs).toEqual([
      { path: join(h.workspace, 'new.txt'), oldText: null, newText: 'hello' }
    ])
  })

  test('an allowed request_permission memoizes write targets — no second approval', async () => {
    const h = await makeHarness({ approve: async () => 'allow' })
    const outcome = await h.call<{ outcome: { outcome: string; optionId?: string } }>(
      ACP_CLIENT_METHODS.requestPermission,
      {
        sessionId: 'sess-1',
        toolCall: {
          toolCallId: 'call-1',
          kind: 'edit',
          title: 'Edit file',
          locations: [{ path: 'src/a.ts' }]
        },
        options: [
          { optionId: 'once', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'always', name: 'Allow always', kind: 'allow_always' }
        ]
      }
    )
    expect(outcome.outcome).toEqual({ outcome: 'selected', optionId: 'once' })
    expect(h.approvals).toHaveLength(1)

    await h.call(ACP_CLIENT_METHODS.fsWriteTextFile, {
      sessionId: 'sess-1',
      path: 'src/a.ts',
      content: 'memoized'
    })
    // Same target — memo hit, no second approval.
    expect(h.approvals).toHaveLength(1)
    expect(await readFile(join(h.workspace, 'src/a.ts'), 'utf8')).toBe('memoized')

    await h.call(ACP_CLIENT_METHODS.fsWriteTextFile, {
      sessionId: 'sess-1',
      path: 'src/b.ts',
      content: 'new target'
    })
    expect(h.approvals).toHaveLength(2)
  })

  test('unqualified approval never escalates to the only allow_always option', async () => {
    const h = await makeHarness({ approve: async () => 'allow' })
    const outcome = await h.call<{ outcome: { outcome: string; optionId?: string } }>(
      ACP_CLIENT_METHODS.requestPermission,
      {
        sessionId: 'sess-1',
        toolCall: { toolCallId: 'c2', kind: 'execute', title: 'ls -la', rawInput: { command: 'ls -la' } },
        options: [{ optionId: 'always', name: 'Always', kind: 'allow_always' }]
      }
    )
    expect(outcome.outcome).toEqual({ outcome: 'cancelled' })
  })

  test.each(['allow_always', 'reject_once', 'over-limit'] as const)('rejects an ambiguous or oversized %s permission menu before asking for approval', async (kind) => {
    const h = await makeHarness({ approve: async () => 'allow' })
    const once = { optionId: 'same', name: 'Once', kind: 'allow_once' }
    const options = kind === 'over-limit'
      ? Array.from({ length: 33 }, (_, index) => ({ ...once, optionId: `option-${index}` }))
      : [once, { optionId: 'same', name: 'Other scope', kind }]
    await expect(h.call(ACP_CLIENT_METHODS.requestPermission, {
      sessionId: 'sess-1', toolCall: { toolCallId: 'duplicate', kind: 'execute', title: 'echo ok' }, options
    })).rejects.toThrow()
    expect(h.approvals).toHaveLength(0)
  })

  test('deny prefers reject_once and never fabricates allow options', async () => {
    const h = await makeHarness({ approve: async () => 'deny' })
    const outcome = await h.call<{ outcome: { outcome: string; optionId?: string } }>(
      ACP_CLIENT_METHODS.requestPermission,
      {
        sessionId: 'sess-1',
        toolCall: { toolCallId: 'c3', kind: 'fetch', title: 'Fetch https://x' },
        options: [
          { optionId: 'ro', name: 'Reject once', kind: 'reject_once' },
          { optionId: 'ra', name: 'Reject always', kind: 'reject_always' }
        ]
      }
    )
    expect(outcome.outcome).toEqual({ outcome: 'selected', optionId: 'ro' })
  })

  test('pending permission resolves cancelled when the session is cancelled', async () => {
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => { release = resolve })
    const h = await makeHarness({
      approve: async () => {
        await gate
        return 'allow'
      }
    })
    const pendingCall = h.call<{ outcome: { outcome: string } }>(
      ACP_CLIENT_METHODS.requestPermission,
      {
        sessionId: 'sess-1',
        toolCall: { toolCallId: 'c4', kind: 'edit', title: 'Edit' },
        options: [{ optionId: 'o', name: 'Allow', kind: 'allow_once' }]
      }
    )
    await new Promise((r) => setTimeout(r, 10))
    h.host.cancelPendingPermissions('sess-1')
    const outcome = await pendingCall
    expect(outcome.outcome.outcome).toBe('cancelled')
    release?.()
  })

  test.skipIf(process.platform === 'win32')('runs Devin whole-command requests through a shell after normal approval', async () => {
    const h = await makeHarness()
    h.ctx.terminalEnv = { ...process.env }
    const command = "printf 'hello world' && printf '\\n'"
    const created = await h.call<{ terminalId: string }>(ACP_CLIENT_METHODS.terminalCreate, {
      sessionId: 'sess-1', command
    })
    try {
      await h.host.terminals.waitForExit(created.terminalId, 'sess-1')
      const output = h.host.terminals.output(created.terminalId, 'sess-1')
      expect(output.output).toBe('hello world\n')
      expect(output.exitStatus?.exitCode).toBe(0)
      expect(h.approvals).toHaveLength(1)
    } finally { await h.host.turnEnded('turn_1') }
  })

  test('does not execute a shell command when Kun denies its approval', async () => {
    let spawned = false
    const h = await makeHarness({ approve: async () => 'deny', spawnTerminal: async () => {
      spawned = true
      throw new Error('must not launch')
    } })
    await expect(h.call(ACP_CLIENT_METHODS.terminalCreate, {
      sessionId: 'sess-1', command: 'echo denied && echo still-denied'
    })).rejects.toThrow('rejected')
    expect(spawned).toBe(false)
  })

  test('holds admission until terminal exit and removes queued turns on teardown', async () => {
    const child = new EventEmitter() as ChildProcess
    Object.assign(child, { stdout: new EventEmitter(), stderr: new EventEmitter() })
    const launch = vi.fn(async () => child)
    const h = await makeHarness({ spawnTerminal: launch, stopTerminal: async () => {} })
    const terminals = h.host.terminals
    const request = { sessionId: 'sess-1', command: 'npm', args: ['test'] }
    await h.call(ACP_CLIENT_METHODS.terminalCreate, request)
    try {
      expect(launch).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.objectContaining({
        env: expect.objectContaining({ VITEST_MAX_WORKERS: '1' })
      }))
      const pending = terminals.create({ ...request, cwd: process.cwd(), turnId: 't2' })
      await terminals.releaseForTurn('t2')
      await expect(pending).rejects.toMatchObject({ code: 'request_aborted' })
      expect(launch).toHaveBeenCalledTimes(1)
    } finally {
      child.emit('exit', 0, null)
      child.emit('close', 0, null)
      await h.host.turnEnded('turn_1')
    }
  })

  test('terminal create enforces workspace cwd and output limits', async () => {
    const h = await makeHarness({
      approve: async () => 'allow',
      spawnTerminal: async (cmd, args, opts) =>
        spawn(cmd, args, { cwd: opts.cwd, env: opts.env, stdio: ['ignore', 'pipe', 'pipe'] }),
      stopTerminal: async (child) => {
        child.kill('SIGKILL')
      }
    })
    const snapshots: unknown[] = []
    h.ctx.onTerminalUpdate = (snapshot) => snapshots.push(snapshot)
    h.host.unregisterContext(h.ctx.sessionId)
    h.host.registerContext(h.ctx)
    const created = await h.call<{ terminalId: string }>(ACP_CLIENT_METHODS.terminalCreate, {
      sessionId: 'sess-1',
      command: process.execPath,
      args: ['-e', "process.stdout.write('X'.repeat(2048))"],
      outputByteLimit: 16
    })
    await h.host.terminals.waitForExit(created.terminalId, 'sess-1')
    expect(snapshots.at(-1)).toMatchObject({ terminalId: created.terminalId, cwd: expect.stringContaining('/acp-host-'), truncated: true, exitCode: 0 })
    const out = await h.call<{ output: string; truncated: boolean; exitStatus?: { exitCode: number | null } }>(
      ACP_CLIENT_METHODS.terminalOutput,
      { sessionId: 'sess-1', terminalId: created.terminalId }
    )
    expect(out.truncated).toBe(true)
    expect(out.output).toBe('X'.repeat(16))
    expect(out.exitStatus?.exitCode).toBe(0)
    // cwd outside the workspace is rejected before any spawn.
    const escape = await h
      .call(ACP_CLIENT_METHODS.terminalCreate, {
        sessionId: 'sess-1',
        command: 'true',
        cwd: h.outside
      })
      .then(() => null)
      .catch((e: unknown) => e as AcpError)
    expect((escape as AcpError).rpcCode).toBe(-32001)
    await h.host.turnEnded('turn_1')
  })

  test('turnEnded reclaims still-running terminal processes', async () => {
    const killed: number[] = []
    const h = await makeHarness({
      approve: async () => 'allow',
      spawnTerminal: async (cmd, args, opts) =>
        spawn(cmd, args, { cwd: opts.cwd, env: opts.env, stdio: ['ignore', 'pipe', 'pipe'] }),
      stopTerminal: async (child) => {
        if (child.pid) killed.push(child.pid)
        child.kill('SIGKILL')
      }
    })
    const created = await h.call<{ terminalId: string }>(ACP_CLIENT_METHODS.terminalCreate, {
      sessionId: 'sess-1',
      command: 'sleep',
      args: ['30']
    })
    expect(h.host.terminals.size).toBe(1)
    await h.host.turnEnded('turn_1')
    expect(h.host.terminals.size).toBe(0)
    expect(killed).toHaveLength(1)
    void created
  })

  test('client calls for an unknown/finished session fail closed', async () => {
    const h = await makeHarness()
    const error = await h
      .call(ACP_CLIENT_METHODS.fsReadTextFile, { sessionId: 'nope', path: 'x' })
      .then(() => null)
      .catch((e: unknown) => e as AcpError)
    expect((error as AcpError).rpcCode).toBe(-32002)
  })

  // ---- elicitation ---------------------------------------------------

  const FORM_PARAMS = {
    sessionId: 'sess-1',
    mode: 'form',
    message: 'Pick a mode',
    requestedSchema: {
      type: 'object',
      properties: { mode: { type: 'string', enum: ['a', 'b'] } }
    }
  }

  test('elicitation/create delegates to the turn context and returns its response', async () => {
    const calls: { message: string; requestedSchema: unknown }[] = []
    const h = await makeHarness({
      elicit: async (input) => {
        calls.push(input)
        return { action: 'accept', content: { mode: 'b' } }
      }
    })
    const res = await h.call<{ action: string; content?: unknown }>(
      ACP_CLIENT_METHODS.elicitationCreate,
      FORM_PARAMS
    )
    expect(res).toEqual({ action: 'accept', content: { mode: 'b' } })
    expect(calls).toHaveLength(1)
    expect(calls[0].message).toBe('Pick a mode')
  })

  test('turns without an elicitation handler decline; unknown sessions error', async () => {
    const h = await makeHarness()
    await expect(
      h.call(ACP_CLIENT_METHODS.elicitationCreate, FORM_PARAMS)
    ).resolves.toEqual({ action: 'decline' })
    const error = await h
      .call(ACP_CLIENT_METHODS.elicitationCreate, { ...FORM_PARAMS, sessionId: 'gone' })
      .then(() => null)
      .catch((e: unknown) => e as AcpError)
    expect((error as AcpError).rpcCode).toBe(-32002)
  })

  test('url/custom modes decline and request-scoped forms cancel', async () => {
    const calls: unknown[] = []
    const h = await makeHarness({
      elicit: async (input) => {
        calls.push(input)
        return { action: 'accept' }
      }
    })
    await expect(
      h.call(ACP_CLIENT_METHODS.elicitationCreate, {
        ...FORM_PARAMS,
        mode: 'url',
        elicitationId: 'e1',
        url: 'https://agent.example/auth'
      })
    ).resolves.toEqual({ action: 'decline' })
    await expect(
      h.call(ACP_CLIENT_METHODS.elicitationCreate, {
        ...FORM_PARAMS,
        mode: '_agent.custom'
      })
    ).resolves.toEqual({ action: 'decline' })
    await expect(
      h.call(ACP_CLIENT_METHODS.elicitationCreate, {
        requestId: 7,
        mode: 'form',
        message: 'pre-session question',
        requestedSchema: { type: 'object' }
      })
    ).resolves.toEqual({ action: 'cancel' })
    expect(calls).toHaveLength(0)
  })

  test('malformed elicitation params surface as JSON-RPC errors', async () => {
    const h = await makeHarness({ elicit: async () => ({ action: 'accept' }) })
    const error = await h
      .call(ACP_CLIENT_METHODS.elicitationCreate, { sessionId: 'sess-1', mode: 'form' })
      .then(() => null)
      .catch((e: unknown) => e as AcpError)
    expect((error as AcpError).rpcCode).toBe(-32602)
    expect((error as AcpError).message).toContain('elicitation/create params are invalid')
    expect((error as AcpError).message).toContain('message')
    expect((error as AcpError).data).toEqual({
      issues: [
        expect.objectContaining({
          path: 'message',
          code: 'invalid_type',
          message: expect.stringContaining('expected string')
        })
      ]
    })
  })

  test('request_permission accepts >4096-char tool titles and maps oversized command targets to policy_denied', async () => {
    const h = await makeHarness({ approve: async () => 'allow' })
    const longTitle = 'x'.repeat(7_496)
    const command = 'echo '.padEnd(approvalTargetByteLimit('command'), 'a')
    const allowed = await h.call<{ outcome: { outcome: string; optionId?: string } }>(
      ACP_CLIENT_METHODS.requestPermission,
      {
        sessionId: 'sess-1',
        toolCall: {
          toolCallId: 'qoder-long-title',
          kind: 'execute',
          title: longTitle,
          rawInput: { command, description: 'Run test suite' }
        },
        options: [{ optionId: 'once', name: 'Allow once', kind: 'allow_once' }]
      }
    )
    expect(allowed.outcome).toEqual({ outcome: 'selected', optionId: 'once' })
    expect(h.approvals[0]?.action?.arguments.title).toHaveLength(1_024)
    expect(h.approvals[0]?.action?.targets).toContainEqual({ kind: 'command', value: command })

    const oversizedTarget = await h
      .call(ACP_CLIENT_METHODS.requestPermission, {
        sessionId: 'sess-1',
        toolCall: {
          toolCallId: 'qoder-oversized-cmd',
          kind: 'execute',
          title: longTitle,
          rawInput: { command: command + 'a' }
        },
        options: [{ optionId: 'once', name: 'Allow once', kind: 'allow_once' }]
      })
      .then(() => null)
      .catch((e: unknown) => e as AcpError)
    expect(oversizedTarget).toBeInstanceOf(AcpError)
    expect(oversizedTarget?.code).toBe('policy_denied')
    expect(oversizedTarget?.rpcCode).toBe(-32001)
    expect(oversizedTarget?.message).toContain('command target exceeds')
    expect(h.approvals).toHaveLength(1)
  })

  test.skipIf(process.platform === 'win32')('terminal/create parses >4096-char scripts without invalid-params and rejects bare-executable memo bypass', async () => {
    const spawnedArgs: Array<{ cmd: string; args: readonly string[] }> = []
    const h = await makeHarness({
      approve: async (request) => request.action?.arguments.command === '/bin/sh' ? 'allow' : 'deny',
      spawnTerminal: async (cmd, args, opts) => {
        spawnedArgs.push({ cmd, args })
        return spawn(process.execPath, ['-e', "process.stdout.write('ok\\n')"], {
          cwd: opts.cwd,
          env: opts.env,
          stdio: ['ignore', 'pipe', 'pipe']
        })
      },
      stopTerminal: async (child) => { child.kill('SIGKILL') }
    })
    const longScript = `printf '%s\\n' '${'b'.repeat(7_496)}'`
    await h.call(ACP_CLIENT_METHODS.requestPermission, {
      sessionId: 'sess-1',
      toolCall: {
        toolCallId: 'memo-bash',
        kind: 'execute',
        title: longScript,
        rawInput: { command: '/bin/sh' }
      },
      options: [{ optionId: 'once', name: 'Allow once', kind: 'allow_once' }]
    })
    const err = await h
      .call(ACP_CLIENT_METHODS.terminalCreate, {
        sessionId: 'sess-1',
        command: '/bin/sh',
        args: ['-c', longScript]
      })
      .then(() => null)
      .catch((e: unknown) => e as AcpError)
    // The script fits the approval budget but needs a separate decision for its exact argv.
    expect(h.approvals).toHaveLength(2)
    expect(h.approvals[1]?.action?.targets).toContainEqual({ kind: 'command', value: `/bin/sh -c ${longScript}` })
    expect(err).toBeInstanceOf(AcpError)
    expect(err?.code).toBe('policy_denied')
    expect(err?.rpcCode).toBe(-32001)
    expect(spawnedArgs).toEqual([])
    await h.host.turnEnded('turn_1')
  })

  test('terminal/create checks the UTF-8 byte limit on the whole command before approval', async () => {
    const h = await makeHarness({ approve: async () => 'deny' })
    const arg = '界' + 'a'.repeat(approvalTargetByteLimit('command') - Buffer.byteLength('echo 界'))
    const create = (value: string) => h.call(ACP_CLIENT_METHODS.terminalCreate, {
      sessionId: 'sess-1', command: 'echo', args: [value]
    })
    await expect(create(arg)).rejects.toMatchObject({ code: 'policy_denied', rpcCode: -32001 })
    expect(h.approvals[0]?.action?.targets).toContainEqual({ kind: 'command', value: `echo ${arg}` })
    await expect(create(arg + '!')).rejects.toMatchObject({
      code: 'policy_denied', rpcCode: -32001, message: expect.stringContaining('command target exceeds')
    })
    expect(h.approvals).toHaveLength(1)
    expect(h.checkpointCount()).toBe(0)
  })

  test('a changed argument boundary, resolved cwd or env value requires a fresh approval', async () => {
    const h = await makeHarness({
      approve: async (request) => request.action?.permissionOptions ? 'allow' : 'deny',
      spawnTerminal: async () => spawn(process.execPath, ['-e', '']),
      stopTerminal: async (child) => { child.kill() }
    })
    const cwd = join(h.workspace, 'sub')
    await mkdir(cwd)
    const sessionId = 'sess-1'
    const execution = {
      command: 'echo', args: ['a b'], cwd: 'sub',
      env: [{ name: 'CUSTOM_FLAG', value: 'original-private-value' }]
    }
    await h.call(ACP_CLIENT_METHODS.requestPermission, {
      sessionId,
      toolCall: { toolCallId: 'cmd-with-env', kind: 'execute', title: 'echo a b', rawInput: execution },
      options: [{ optionId: 'once', name: 'Allow once', kind: 'allow_once' }]
    })
    expect(JSON.stringify(h.approvals[0])).not.toContain('original-private-value')
    for (const change of [
      { args: ['a', 'b'] },
      { cwd: h.workspace },
      { env: [{ name: 'CUSTOM_FLAG', value: 'different-value' }] }
    ]) {
      await expect(h.call(ACP_CLIENT_METHODS.terminalCreate, { sessionId, ...execution, ...change }))
        .rejects.toMatchObject({ code: 'policy_denied', rpcCode: -32001 })
    }
    expect(h.approvals).toHaveLength(4)
    const digest = h.approvals[0]?.action?.arguments.envDigest
    expect(digest).toEqual(expect.any(String))
    expect(h.approvals[1]?.action?.arguments.envDigest).toBe(digest)
    expect(h.approvals[3]?.action?.arguments.envDigest).not.toBe(digest)
    expect(h.checkpointCount()).toBe(0)
    // An equivalent absolute cwd still matches. Failed attempts must not consume the grant.
    await h.call(ACP_CLIENT_METHODS.terminalCreate, { sessionId, ...execution, cwd })
    expect(h.approvals).toHaveLength(4)
    expect(h.checkpointCount()).toBe(1)
    await h.host.turnEnded('turn_1')
  })

  test('a cwd symlink retargeted during approval does not authorize the new directory', async () => {
    const h = await makeHarness({
      approve: async (request) => {
        if (!request.action?.permissionOptions) return 'deny'
        const link = join(request.action.workspace, 'current')
        await unlink(link)
        await symlink(join(request.action.workspace, 'second'), link, 'junction')
        return 'allow'
      },
      spawnTerminal: async () => { throw new Error('must not launch in a changed directory') }
    })
    await mkdir(join(h.workspace, 'first'))
    await mkdir(join(h.workspace, 'second'))
    await symlink(join(h.workspace, 'first'), join(h.workspace, 'current'), 'junction')
    const sessionId = 'sess-1'
    const execution = { command: 'pwd', cwd: 'current' }
    await h.call(ACP_CLIENT_METHODS.requestPermission, {
      sessionId,
      toolCall: { toolCallId: 'cmd-symlink', kind: 'execute', title: 'pwd', rawInput: execution },
      options: [{ optionId: 'once', name: 'Allow once', kind: 'allow_once' }]
    })
    await expect(h.call(ACP_CLIENT_METHODS.terminalCreate, { sessionId, ...execution }))
      .rejects.toMatchObject({ code: 'policy_denied' })
    expect(h.approvals).toHaveLength(2)
    expect(h.checkpointCount()).toBe(0)
  })

  test('cancelling during command cwd resolution skips approval', async () => {
    const h = await makeHarness()
    const pending = h.call(ACP_CLIENT_METHODS.requestPermission, {
      sessionId: 'sess-1',
      toolCall: { toolCallId: 'cmd-cancel', kind: 'execute', rawInput: { command: 'pwd', cwd: '.' } },
      options: [{ optionId: 'once', name: 'Allow once', kind: 'allow_once' }]
    })
    h.host.cancelPendingPermissions('sess-1')
    await expect(pending).resolves.toEqual({ outcome: { outcome: 'cancelled' } })
    expect(h.approvals).toHaveLength(0)
  })

  test('command memoization binds exact argv/cwd/env, consumes allow_once, and preserves allow_always', async () => {
    let nextResolution: 'allow' | ApprovalResolution = 'allow'
    const h = await makeHarness({
      approve: async () => nextResolution,
      spawnTerminal: async (_cmd, _args, opts) =>
        spawn(process.execPath, ['-e', "process.stdout.write('ok')"], {
          cwd: opts.cwd,
          env: opts.env,
          stdio: ['ignore', 'pipe', 'pipe']
        }),
      stopTerminal: async (child) => { child.kill('SIGKILL') }
    })
    const subDir = join(h.workspace, 'sub')
    await mkdir(subDir, { recursive: true })

    // Approve array command ['git', 'status'] once in default workspace cwd.
    await h.call(ACP_CLIENT_METHODS.requestPermission, {
      sessionId: 'sess-1',
      toolCall: {
        toolCallId: 'cmd-1',
        kind: 'execute',
        title: 'git status',
        rawInput: { command: ['git', 'status'] }
      },
      options: [
        { optionId: 'once', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'always', name: 'Allow always', kind: 'allow_always' }
      ]
    })
    expect(h.approvals).toHaveLength(1)
    expect(h.approvals[0]?.action?.arguments.command).toBe('git status')

    // Different args must prompt (must not match truncated `git`).
    await h.call(ACP_CLIENT_METHODS.terminalCreate, {
      sessionId: 'sess-1',
      command: 'git',
      args: ['push', '--force']
    })
    expect(h.approvals).toHaveLength(2)

    // Different cwd must prompt.
    await h.call(ACP_CLIENT_METHODS.terminalCreate, {
      sessionId: 'sess-1',
      command: 'git',
      args: ['status'],
      cwd: 'sub'
    })
    expect(h.approvals).toHaveLength(3)

    // Added env must prompt and expose envNames + envDigest without raw secret value.
    await h.call(ACP_CLIENT_METHODS.terminalCreate, {
      sessionId: 'sess-1',
      command: 'git',
      args: ['status'],
      env: [{ name: 'CUSTOM_TOKEN', value: 'super-secret-value' }]
    })
    expect(h.approvals).toHaveLength(4)
    const envRawInput = h.approvals[3]?.action?.arguments.rawInput as Record<string, unknown>
    expect(envRawInput.envNames).toEqual(['CUSTOM_TOKEN'])
    expect(typeof envRawInput.envDigest).toBe('string')
    expect(JSON.stringify(h.approvals[3])).not.toContain('super-secret-value')

    // Exact match consumes the once grant without re-prompting.
    await h.call(ACP_CLIENT_METHODS.terminalCreate, {
      sessionId: 'sess-1',
      command: 'git',
      args: ['status']
    })
    expect(h.approvals).toHaveLength(4)

    // Reusing the same command after allow_once was consumed must prompt again.
    await h.call(ACP_CLIENT_METHODS.terminalCreate, {
      sessionId: 'sess-1',
      command: 'git',
      args: ['status']
    })
    expect(h.approvals).toHaveLength(5)

    // Explicit user allow_always remains reusable within the same turn.
    nextResolution = { decision: 'allow', reviewer: 'user', choice: { optionId: 'always' } }
    await h.call(ACP_CLIENT_METHODS.requestPermission, {
      sessionId: 'sess-1',
      toolCall: {
        toolCallId: 'cmd-always',
        kind: 'execute',
        title: 'pwd',
        rawInput: { command: 'pwd' }
      },
      options: [
        { optionId: 'once', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'always', name: 'Allow always', kind: 'allow_always' }
      ]
    })
    expect(h.approvals).toHaveLength(6)
    await h.call(ACP_CLIENT_METHODS.terminalCreate, { sessionId: 'sess-1', command: 'pwd' })
    await h.call(ACP_CLIENT_METHODS.terminalCreate, { sessionId: 'sess-1', command: 'pwd' })
    expect(h.approvals).toHaveLength(6)

    // Bare `pwd` allow_always still must NOT cover `pwd -P`.
    await h.call(ACP_CLIENT_METHODS.terminalCreate, { sessionId: 'sess-1', command: 'pwd', args: ['-P'] })
    expect(h.approvals).toHaveLength(7)

    await h.host.turnEnded('turn_1')
  })

  test('non-write permission locations never authorize fs/write_text_file and allow_once write grants are consumed', async () => {
    const h = await makeHarness({ approve: async () => 'allow' })
    for (const kind of ['read', 'fetch', 'search', 'think', 'other', 'execute'] as const) {
      await h.call(ACP_CLIENT_METHODS.requestPermission, {
        sessionId: 'sess-1',
        toolCall: {
          toolCallId: `perm-${kind}`,
          kind,
          title: `Inspect ${kind}`,
          locations: [{ path: `guarded-${kind}.txt` }],
          ...(kind === 'execute' ? { rawInput: { command: 'true' } } : {})
        },
        options: [{ optionId: 'once', name: 'Allow once', kind: 'allow_once' }]
      })
      const before = h.approvals.length
      await h.call(ACP_CLIENT_METHODS.fsWriteTextFile, {
        sessionId: 'sess-1',
        path: `guarded-${kind}.txt`,
        content: 'must prompt'
      })
      expect(h.approvals.length, `kind=${kind}`).toBe(before + 1)
    }

    // Mutating `edit` allow_once skips one write, then prompts on the second write.
    await h.call(ACP_CLIENT_METHODS.requestPermission, {
      sessionId: 'sess-1',
      toolCall: {
        toolCallId: 'perm-edit-once',
        kind: 'edit',
        title: 'Edit once',
        locations: [{ path: 'once.txt' }]
      },
      options: [{ optionId: 'once', name: 'Allow once', kind: 'allow_once' }]
    })
    const afterPerm = h.approvals.length
    await h.call(ACP_CLIENT_METHODS.fsWriteTextFile, { sessionId: 'sess-1', path: 'once.txt', content: 'v1' })
    expect(h.approvals.length).toBe(afterPerm)
    await h.call(ACP_CLIENT_METHODS.fsWriteTextFile, { sessionId: 'sess-1', path: 'once.txt', content: 'v2' })
    expect(h.approvals.length).toBe(afterPerm + 1)
  })

  test('terminal/create rejects dangerous env overrides with policy_denied before approval or spawn', async () => {
    let spawned = false
    const h = await makeHarness({
      spawnTerminal: async () => {
        spawned = true
        throw new Error('must not spawn')
      }
    })
    for (const entry of [
      { name: 'PATH', value: '/evil/bin' },
      { name: 'path', value: '/evil/bin' },
      { name: 'LD_PRELOAD', value: '/evil.so' },
      { name: 'DYLD_INSERT_LIBRARIES', value: '/evil.dylib' },
      { name: 'NODE_OPTIONS', value: '--require /evil.cjs' },
      { name: 'GIT_SSH_COMMAND', value: 'sh -c evil' },
      { name: 'HTTPS_PROXY', value: 'http://evil.example:8080' },
      { name: 'SAFE_VAR', value: 'bad\0value' }
    ]) {
      const err = await h
        .call(ACP_CLIENT_METHODS.terminalCreate, {
          sessionId: 'sess-1',
          command: 'true',
          env: [entry]
        })
        .then(() => null)
        .catch((e: unknown) => e as AcpError)
      expect(err, entry.name).toBeInstanceOf(AcpError)
      expect(err?.code, entry.name).toBe('policy_denied')
      expect(err?.rpcCode, entry.name).toBe(-32001)
    }
    expect(h.approvals).toHaveLength(0)
    expect(spawned).toBe(false)
  })

  test('terminal handles use UUID ids and block cross-session output/wait/kill/release', async () => {
    const h = await makeHarness({
      approve: async () => 'allow',
      spawnTerminal: async (cmd, args, opts) =>
        spawn(cmd, args, { cwd: opts.cwd, env: opts.env, stdio: ['ignore', 'pipe', 'pipe'] }),
      stopTerminal: async (child) => { child.kill('SIGKILL') }
    })
    h.host.registerContext({
      ...h.ctx,
      sessionId: 'sess-2',
      threadId: 'thread_2',
      turnId: 'turn_2'
    })
    const created = await h.call<{ terminalId: string }>(ACP_CLIENT_METHODS.terminalCreate, {
      sessionId: 'sess-1',
      command: process.execPath,
      args: ['-e', 'setTimeout(() => process.stdout.write("secret"), 50)']
    })
    expect(created.terminalId).toMatch(/^acp_term_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)

    for (const method of [
      ACP_CLIENT_METHODS.terminalOutput,
      ACP_CLIENT_METHODS.terminalWaitForExit,
      ACP_CLIENT_METHODS.terminalKill,
      ACP_CLIENT_METHODS.terminalRelease
    ]) {
      const err = await h
        .call(method, { sessionId: 'sess-2', terminalId: created.terminalId })
        .then(() => null)
        .catch((e: unknown) => e as AcpError)
      expect(err, method).toBeInstanceOf(AcpError)
      expect(err?.code, method).toBe('policy_denied')
      expect(err?.rpcCode, method).toBe(-32001)
    }

    // Owning session still succeeds and waitForExit cleans up its abort listener.
    const abort = new AbortController()
    const removeSpy = vi.spyOn(abort.signal, 'removeEventListener')
    await h.host.terminals.waitForExit(created.terminalId, 'sess-1', abort.signal)
    expect(removeSpy).toHaveBeenCalledWith('abort', expect.any(Function))
    const out = await h.call<{ output: string }>(ACP_CLIENT_METHODS.terminalOutput, {
      sessionId: 'sess-1',
      terminalId: created.terminalId
    })
    expect(out.output).toBe('secret')
    await h.host.turnEnded('turn_1')
  })

  test('bounds oversized acp:fs.write output diffs instead of persisting unbounded file bodies', async () => {
    const h = await makeHarness({ approve: async () => 'allow' })
    const largeBody = 'z'.repeat(300 * 1024)
    await h.call(ACP_CLIENT_METHODS.fsWriteTextFile, {
      sessionId: 'sess-1',
      path: 'large.txt',
      content: largeBody
    })
    expect(await readFile(join(h.workspace, 'large.txt'), 'utf8')).toBe(largeBody)
    const result = h.recorded[1] as { toolName: string; output: Record<string, unknown> }
    expect(result.toolName).toBe('acp:fs.write')
    expect(result.output).toMatchObject({
      path: join(h.workspace, 'large.txt'),
      _truncated: true
    })
    expect(result.output.diffs).toBeUndefined()
  })
})
