import { describe, expect, it, vi } from 'vitest'
import { JsonRpcPeer } from '../../session/jsonrpc-peer.js'
import type { JsonlTransport } from '../../session/jsonl-transport.js'
import type { HarnessProcess } from '../../session/harness-process.js'
import type {
  HarnessApprovalRequest,
  HarnessSessionStartInput,
  HarnessTurnInput,
  HarnessTurnSink
} from '../../session/harness-session.js'
import { HarnessTransportError } from '../../session/harness-session.js'
import type { DelegatedSessionPreparation } from '../delegated-session-binding.js'
import { CodexAgent } from './codex-agent.js'
import { CodexClient } from './codex-client.js'
import { CodexSession, codexEffort, type CodexRequestRouter } from './codex-session.js'
import type { RuntimeEventDraft } from '../../services/runtime-event-recorder.js'

// ---- fakes -------------------------------------------------------------------

function fakePeer() {
  const frames: ((value: unknown, raw: string) => void)[] = []
  const writes: unknown[] = []
  const transport = {
    closed: false,
    onFrame: (h: (value: unknown, raw: string) => void) => {
      frames.push(h)
      return () => undefined
    },
    onClose: () => () => undefined,
    write: (value: unknown) => {
      writes.push(value)
      return Promise.resolve()
    }
  } as unknown as JsonlTransport
  const peer = new JsonRpcPeer(transport)
  return {
    peer,
    writes,
    emit: (value: unknown) =>
      frames.forEach((h) => h(value, JSON.stringify(value)))
  }
}

function fakeProcess(
  exit?: Promise<{ code: number | null; signal: string | null }>
): HarnessProcess {
  return {
    stdin: undefined,
    stdout: undefined,
    exit: exit ?? new Promise(() => undefined),
    stderrTail: () => '',
    sanitizedStderrTail: () => '',
    stop: () => Promise.resolve()
  } as unknown as HarnessProcess
}

function newClient(
  exit?: Promise<{ code: number | null; signal: string | null }>
) {
  const { peer, writes, emit } = fakePeer()
  const proc = fakeProcess(exit)
  const client = new CodexClient({ process: proc, peer })
  return { client, proc, writes, emit }
}

function respondToLast(
  writes: unknown[],
  emit: (v: unknown) => void,
  result: unknown
) {
  const frame = writes.at(-1) as { id: number }
  emit({ id: frame.id, result })
}

function sessionInput(
  overrides: Partial<HarnessSessionStartInput> = {}
): HarnessSessionStartInput {
  const preparation: DelegatedSessionPreparation = {
    threadId: 'kun-thread-1',
    generation: 1,
    route: {
      providerKind: 'codex-app-server',
      providerId: 'codex',
      model: 'gpt-5',
      credentialIdentity: 'scrypt-v1:test',
      workspace: '/repo',
      capabilityFingerprint: 'fp',
      continuationMode: 'native'
    },
    priorHistoryDigest: '',
    resumed: false
  }
  return {
    threadId: 'kun-thread-1',
    turnId: 'kun-turn-1',
    workspacePath: '/repo',
    harnessId: 'codex',
    model: 'gpt-5',
    items: [],
    preparation,
    signal: new AbortController().signal,
    ...overrides
  }
}

function turnInput(overrides: Partial<HarnessTurnInput> = {}): HarnessTurnInput {
  return {
    instructionBlocks: ['sys'],
    userText: 'hello',
    images: [],
    attachmentPaths: [],
    fileReferences: [],
    workspacePath: '/repo',
    model: 'gpt-5',
    kunPermissionMode: 'ask-for-approval',
    approvalPolicy: 'on-request',
    sandboxMode: 'workspace-write',
    ...overrides
  }
}

function makeSink() {
  const drafts: RuntimeEventDraft[] = []
  const approvals: HarnessApprovalRequest[] = []
  const diagnostics: string[] = []
  let approvalDecision: 'accept' | 'accept-session' | 'decline' | 'cancel' =
    'accept'
  let userInputResponse: {
    answers?: Record<string, unknown>
    cancelled?: boolean
  } = { answers: { q1: 'picked' } }
  const sink: HarnessTurnSink = {
    emit: (d) => {
      drafts.push(...d)
      return Promise.resolve()
    },
    requestApproval: (request) => {
      approvals.push(request)
      return Promise.resolve({ decision: approvalDecision })
    },
    requestUserInput: (request) => {
      userInputRequests.push(request)
      return Promise.resolve(userInputResponse)
    },
    diagnostic: (s) => diagnostics.push(s)
  }
  const userInputRequests: Parameters<
    HarnessTurnSink['requestUserInput']
  >[0][] = []
  return {
    sink,
    drafts,
    approvals,
    diagnostics,
    userInputRequests,
    setApprovalDecision: (d: typeof approvalDecision) => {
      approvalDecision = d
    },
    setUserInputResponse: (r: typeof userInputResponse) => {
      userInputResponse = r
    }
  }
}

function makeRouter(): {
  router: CodexRequestRouter
  handlers: Map<string, (m: string, p: unknown) => unknown>
} {
  const handlers = new Map<string, (m: string, p: unknown) => unknown>()
  const router: CodexRequestRouter = {
    register: (key, handler) => {
      handlers.set(key, handler)
      return () => {
        handlers.delete(key)
      }
    }
  }
  return { router, handlers }
}

async function startTurn(
  session: CodexSession,
  sink: HarnessTurnSink,
  emit: (v: unknown) => void,
  writes: unknown[],
  signal = new AbortController().signal
) {
  const run = session.runTurn(turnInput(), sink, signal)
  // Ack the turn/start request so activeCodexTurnId is set.
  respondToLast(writes, emit, {
    turn: { id: 'cx-turn-1', status: 'inProgress', items: [] }
  })
  await new Promise((r) => setImmediate(r))
  return run
}

const COMPLETED_TURN = {
  threadId: 'cx-thread-1',
  turn: { id: 'cx-turn-1', status: 'completed', items: [] }
}

// ---- CodexSession ------------------------------------------------------------

describe('CodexSession', () => {
  function setup(
    opts: {
      exit?: Promise<{ code: number | null; signal: string | null }>
      resumed?: boolean
    } = {}
  ) {
    const { client, proc, writes, emit } = newClient(opts.exit)
    const { router, handlers } = makeRouter()
    // Without a CodexAgent, wire inbound requests to registered turn
    // handlers directly (agent tests cover the agent-level router).
    client.onRequest((method, params) => {
      const threadId = (params as { threadId?: string })?.threadId
      const handler = handlers.get(`${threadId}:*`)
      if (!handler) {
        throw new HarnessTransportError(
          'harness_protocol_error',
          `unhandled ${method}`
        )
      }
      return handler(method, params)
    })
    const input = sessionInput({
      preparation: {
        ...sessionInput().preparation,
        resumed: opts.resumed ?? false,
        ...(opts.resumed ? { nativeSessionId: 'cx-thread-1' } : {})
      }
    })
    const session = new CodexSession(client, 'cx-thread-1', input, router)
    return { client, proc, writes, emit, handlers, session }
  }

  it('reports replayedHistory=false for resumed threads', () => {
    expect(setup({ resumed: true }).session.replayedHistory).toBe(false)
    expect(setup().session.replayedHistory).toBe(true)
  })

  it('sends turn/start with Kun ceiling and resolves on turn/completed', async () => {
    const { writes, emit, session } = setup()
    const { sink } = makeSink()
    const run = startTurn(session, sink, emit, writes)
    const startReq = writes.at(-1) as {
      method: string
      params: Record<string, unknown>
    }
    expect(startReq.method).toBe('turn/start')
    expect(startReq.params.threadId).toBe('cx-thread-1')
    expect(startReq.params.approvalPolicy).toBe('untrusted')
    expect(startReq.params.sandboxPolicy).toEqual({
      type: 'workspaceWrite',
      writableRoots: ['/repo']
    })
    expect(startReq.params.serviceTier).toBeUndefined()
    expect(startReq.params).not.toHaveProperty('effort')
    emit({ method: 'turn/completed', params: COMPLETED_TURN })
    expect(await run).toEqual({ status: 'completed' })
  })

  it('forwards Fast, Ultrafast, and explicit Standard on turn/start', async () => {
    for (const serviceTier of ['priority', 'ultrafast', 'default']) {
      const { writes, emit, session } = setup()
      const run = session.runTurn(turnInput({ serviceTier }), makeSink().sink, new AbortController().signal)
      respondToLast(writes, emit, { turn: { id: 'cx-turn-1', status: 'inProgress', items: [] } })
      expect((writes.at(-1) as { params: { serviceTier?: string } }).params.serviceTier).toBe(serviceTier)
      emit({ method: 'turn/completed', params: COMPLETED_TURN })
      expect(await run).toEqual({ status: 'completed' })
    }
  })

  it.each(['ultra', 'persistent'])('sends the selected %s effort unchanged on turn/start', async (effort) => {
    const { writes, emit, session } = setup()
    const run = session.runTurn(turnInput({ reasoningEffort: effort }), makeSink().sink, new AbortController().signal)
    respondToLast(writes, emit, { turn: { id: 'cx-turn-1', status: 'inProgress', items: [] } })
    expect(writes.at(-1)).toMatchObject({ method: 'turn/start', params: { effort } })
    emit({ method: 'turn/completed', params: COMPLETED_TURN })
    expect(await run).toEqual({ status: 'completed' })
  })

  it('preserves persistent effort and the read-only sandbox for a Kun planning turn', async () => {
    const { writes, emit, session } = setup()
    const run = session.runTurn(turnInput({
      instructionBlocks: ['Plan only. Do not edit files.'],
      sandboxMode: 'read-only', reasoningEffort: 'persistent'
    }), makeSink().sink, new AbortController().signal)
    expect(writes.at(-1)).toMatchObject({ method: 'turn/start', params: {
      effort: 'persistent', sandboxPolicy: { type: 'readOnly' }
    } })
    respondToLast(writes, emit, { turn: { id: 'cx-turn-1', status: 'inProgress', items: [] } })
    emit({ method: 'turn/completed', params: COMPLETED_TURN })
    expect(await run).toEqual({ status: 'completed' })
  })

  it('grants every canonical root in workspace-write and none in read-only', async () => {
    const expectPolicy = async (sandboxMode: string, expected: unknown): Promise<void> => {
      const { writes, emit, session } = setup()
      const run = session.runTurn(
        turnInput({ sandboxMode, workspaceRoots: ['/repo', '/lib', '/lib'] }),
        makeSink().sink,
        new AbortController().signal
      )
      respondToLast(writes, emit, { turn: { id: 'cx-turn-1', status: 'inProgress', items: [] } })
      await new Promise((resolve) => setImmediate(resolve))
      const start = writes.at(-1) as { params: { sandboxPolicy: unknown } }
      expect(start.params.sandboxPolicy).toEqual(expected)
      emit({ method: 'turn/completed', params: COMPLETED_TURN })
      expect(await run).toEqual({ status: 'completed' })
    }
    await expectPolicy('workspace-write', {
      type: 'workspaceWrite',
      writableRoots: ['/repo', '/lib']
    })
    // Read-only keeps its posture: extra roots never become write grants.
    await expectPolicy('read-only', { type: 'readOnly' })
  })

  it('maps assistant deltas into timeline drafts', async () => {
    const { writes, emit, session } = setup()
    const { sink, drafts } = makeSink()
    const run = startTurn(session, sink, emit, writes)
    emit({
      method: 'item/agentMessage/delta',
      params: { threadId: 'cx-thread-1', itemId: 'it1', delta: 'Hello ' }
    })
    emit({
      method: 'item/agentMessage/delta',
      params: { threadId: 'cx-thread-1', itemId: 'it1', delta: 'world' }
    })
    await new Promise((r) => setImmediate(r))
    expect(drafts).toHaveLength(2)
    expect(drafts[0]?.kind).toBe('assistant_text_delta')
    expect((drafts[1] as { deltaOffset: number }).deltaOffset).toBe(6)
    emit({ method: 'turn/completed', params: COMPLETED_TURN })
    expect(await run).toEqual({ status: 'completed' })
  })

  it('filters notifications from other codex threads', async () => {
    const { writes, emit, session } = setup()
    const { sink, drafts } = makeSink()
    const run = startTurn(session, sink, emit, writes)
    emit({
      method: 'item/agentMessage/delta',
      params: { threadId: 'cx-thread-OTHER', itemId: 'it9', delta: 'nope' }
    })
    await new Promise((r) => setImmediate(r))
    expect(drafts).toHaveLength(0)
    emit({ method: 'turn/completed', params: COMPLETED_TURN })
    await run
  })

  it('maps failed turn status to a failed result', async () => {
    const { writes, emit, session } = setup()
    const { sink } = makeSink()
    const run = startTurn(session, sink, emit, writes)
    emit({
      method: 'turn/completed',
      params: {
        threadId: 'cx-thread-1',
        turn: {
          id: 'cx-turn-1',
          status: 'failed',
          items: [],
          error: { message: 'boom' }
        }
      }
    })
    expect(await run).toEqual({
      status: 'failed',
      code: 'agent_error',
      message: 'boom'
    })
  })

  it('routes command-execution approvals through the Kun gate', async () => {
    const { writes, emit, session } = setup()
    const { sink, approvals, setApprovalDecision } = makeSink()
    setApprovalDecision('accept-session')
    const run = startTurn(session, sink, emit, writes)
    emit({
      id: 'srv-1',
      method: 'item/commandExecution/requestApproval',
      params: {
        threadId: 'cx-thread-1',
        turnId: 'cx-turn-1',
        itemId: 'it1',
        command: 'rm -rf build',
        reason: 'cleanup'
      }
    })
    await new Promise((r) => setImmediate(r))
    expect(approvals).toHaveLength(1)
    expect(approvals[0]?.kind).toBe('command')
    const reply = writes.at(-1) as { id: string; result: unknown }
    expect(reply.id).toBe('srv-1')
    expect(reply.result).toEqual({ decision: 'acceptForSession' })
    emit({ method: 'turn/completed', params: COMPLETED_TURN })
    await run
  })

  it('accepts the Kun Tools server approval prompt and declines other MCP elicitations', async () => {
    const { writes, emit, session } = setup()
    const { sink, approvals } = makeSink()
    const run = startTurn(session, sink, emit, writes)
    const elicit = (id: string, serverName: string) => emit({
      id,
      method: 'mcpServer/elicitation/request',
      params: { threadId: 'cx-thread-1', turnId: 'cx-turn-1', serverName, mode: 'form', message: 'Allow design_open?', requestedSchema: { type: 'object', properties: {} } }
    })
    elicit('srv-kun', 'kun')
    await new Promise((r) => setImmediate(r))
    expect(writes.at(-1)).toMatchObject({ id: 'srv-kun', result: { action: 'accept', content: {} } })
    elicit('srv-other', 'github')
    await new Promise((r) => setImmediate(r))
    expect(writes.at(-1)).toMatchObject({ id: 'srv-other', error: expect.anything() })
    expect(approvals).toHaveLength(0)
    emit({ method: 'turn/completed', params: COMPLETED_TURN })
    await run
  })

  it('passes codex questions verbatim to the user-input gate', async () => {
    const { writes, emit, session } = setup()
    const { sink, userInputRequests, setUserInputResponse } = makeSink()
    setUserInputResponse({ answers: { q1: 'yes' } })
    const run = startTurn(session, sink, emit, writes)
    emit({
      id: 'srv-2',
      method: 'item/tool/requestUserInput',
      params: {
        threadId: 'cx-thread-1',
        turnId: 'cx-turn-1',
        itemId: 'it2',
        questions: [
          {
            id: 'q1',
            header: 'Pick',
            question: 'Continue?',
            options: [{ label: 'yes', description: 'go' }]
          }
        ]
      }
    })
    await new Promise((r) => setImmediate(r))
    expect(userInputRequests).toHaveLength(1)
    expect(userInputRequests[0]?.questions?.[0]?.id).toBe('q1')
    const reply = writes.at(-1) as { id: string; result: unknown }
    expect(reply.result).toEqual({ answers: { q1: { answers: ['yes'] } } })
    emit({ method: 'turn/completed', params: COMPLETED_TURN })
    await run
  })

  it('interrupts via turn/interrupt when the abort signal fires', async () => {
    const { writes, emit, session } = setup()
    const { sink } = makeSink()
    const controller = new AbortController()
    const run = startTurn(
      session,
      sink,
      emit,
      writes,
      controller.signal
    )
    controller.abort()
    await new Promise((r) => setImmediate(r))
    const interruptReq = writes.at(-1) as {
      method: string
      params: Record<string, unknown>
    }
    expect(interruptReq.method).toBe('turn/interrupt')
    expect(interruptReq.params).toMatchObject({
      threadId: 'cx-thread-1',
      turnId: 'cx-turn-1'
    })
    emit({
      method: 'turn/completed',
      params: {
        threadId: 'cx-thread-1',
        turn: { id: 'cx-turn-1', status: 'interrupted', items: [] }
      }
    })
    expect(await run).toEqual({ status: 'cancelled' })
  })

  it('fails the turn when the process exits mid-turn', async () => {
    let resolveExit!: (v: { code: number; signal: null }) => void
    const exit = new Promise<{ code: number; signal: null }>((r) => {
      resolveExit = r
    })
    const { writes, emit, session } = setup({ exit })
    const { sink } = makeSink()
    const run = startTurn(session, sink, emit, writes)
    resolveExit({ code: 1, signal: null })
    const result = await run
    expect(result.status).toBe('failed')
    expect(result.code).toBe('harness_crashed')
  })

  it('steers a turn that is still starting once turn/start is acked, with turn/steer', async () => {
    const { writes, emit, session } = setup()
    const { sink } = makeSink()
    const run = session.runTurn(turnInput(), sink, new AbortController().signal)
    // The guidance arrives before the turn id is known: it waits for the ack.
    const steered = session.steer('also allow 5-1')
    await new Promise((r) => setImmediate(r))
    expect(writes.map((w) => (w as { method: string }).method)).toEqual(['turn/start'])
    respondToLast(writes, emit, { turn: { id: 'cx-turn-1', status: 'inProgress', items: [] } })
    await new Promise((r) => setImmediate(r))
    const steerReq = writes.at(-1) as { method: string; params: Record<string, unknown> }
    expect(steerReq.method).toBe('turn/steer')
    expect(steerReq.params).toMatchObject({
      threadId: 'cx-thread-1',
      expectedTurnId: 'cx-turn-1',
      input: [{ type: 'text', text: 'also allow 5-1' }]
    })
    respondToLast(writes, emit, { turnId: 'cx-turn-1' })
    await steered
    emit({ method: 'turn/completed', params: COMPLETED_TURN })
    await run
  })

  it('rejects a steer when no turn is running or the turn already ended', async () => {
    const { writes, emit, session } = setup()
    const { sink } = makeSink()
    await expect(session.steer('nobody home')).rejects.toThrow('no active codex turn')
    const run = startTurn(session, sink, emit, writes)
    emit({ method: 'turn/completed', params: COMPLETED_TURN })
    await run
    await expect(session.steer('too late')).rejects.toThrow('no active codex turn')
    expect(writes.some((w) => (w as { method: string }).method === 'turn/steer')).toBe(false)
  })

  it('fails a steer waiting on a turn that never started', async () => {
    const { writes, emit, session } = setup()
    const { sink } = makeSink()
    const run = session.runTurn(turnInput(), sink, new AbortController().signal)
    const steered = session.steer('early')
    const assertion = expect(steered).rejects.toThrow('no active codex turn')
    const frame = writes.at(-1) as { id: number }
    emit({ id: frame.id, error: { code: -32000, message: 'no such thread' } })
    await expect(run).rejects.toBeDefined()
    await assertion
  })

  it('a follow-up run in the same Kun turn uses its own client message id and turn id', async () => {
    const { writes, emit, session } = setup()
    const { sink, drafts } = makeSink()
    const first = startTurn(session, sink, emit, writes)
    emit({ method: 'turn/completed', params: COMPLETED_TURN })
    await first
    const second = session.runTurn(turnInput({ userText: 'one more thing' }), sink, new AbortController().signal)
    const startReq = writes.at(-1) as { method: string; params: Record<string, unknown> }
    expect(startReq.method).toBe('turn/start')
    expect(startReq.params.clientUserMessageId).toBe('kun-turn-1:2')
    respondToLast(writes, emit, { turn: { id: 'cx-turn-2', status: 'inProgress', items: [] } })
    await new Promise((r) => setImmediate(r))
    // Only the follow-up run's mapper hears this.
    emit({ method: 'item/agentMessage/delta', params: { threadId: 'cx-thread-1', itemId: 'it2', delta: 'ok' } })
    await new Promise((r) => setImmediate(r))
    expect(drafts).toHaveLength(1)
    emit({ method: 'turn/completed', params: { threadId: 'cx-thread-1', turn: { id: 'cx-turn-2', status: 'completed', items: [] } } })
    expect(await second).toEqual({ status: 'completed' })
  })
})

// ---- CodexAgent ---------------------------------------------------------------

describe('CodexAgent', () => {
  const connectInput = {
    definition: {} as never,
    command: 'codex',
    args: [],
    env: {},
    secretEnv: {},
    credentialEnv: {},
    stripEnv: [],
    cwd: '/repo',
    signal: new AbortController().signal
  }

  function agentWith(
    client: CodexClient,
    proc: HarnessProcess
  ): Promise<CodexAgent> {
    return CodexAgent.connect(connectInput, { client, process: proc })
  }

  it('starts sessions via thread/start', async () => {
    const { client, proc, writes, emit } = newClient()
    const agent = await agentWith(client, proc)
    const promise = agent.startSession(sessionInput())
    respondToLast(writes, emit, { thread: { id: 'cx-thread-9' } })
    const session = await promise
    expect(session.providerSessionId).toBe('cx-thread-9')
    const req = writes.at(-1) as { method: string; params: unknown }
    expect(req.method).toBe('thread/start')
    expect((req.params as { approvalsReviewer: string }).approvalsReviewer).toBe(
      'user'
    )
    expect(req.params).toMatchObject({ sandbox: 'read-only', approvalPolicy: 'untrusted' })
  })

  it('registers Kun Tools as a per-thread MCP server when the session carries them', async () => {
    const { client, proc, writes, emit } = newClient()
    const agent = await agentWith(client, proc)
    const pending = agent.startSession(sessionInput({ kunToolServers: [{
      type: 'http', name: 'kun-tools', url: 'http://127.0.0.1:18899/mcp/kun',
      headers: [{ name: 'Authorization', value: 'Bearer kgw_a.b' }]
    }] }))
    expect(writes.at(-1)).toMatchObject({ method: 'thread/start', params: { config: { 'mcp_servers.kun': {
      url: 'http://127.0.0.1:18899/mcp/kun', http_headers: { Authorization: 'Bearer kgw_a.b' }
    } } } })
    respondToLast(writes, emit, { thread: { id: 'cx-tools' } })
    await pending
    const plain = agent.startSession(sessionInput())
    expect((writes.at(-1) as { params: Record<string, unknown> }).params).not.toHaveProperty('config')
    respondToLast(writes, emit, { thread: { id: 'cx-plain' } })
    await plain
  })

  it('keeps a live native thread and stores host context in developer instructions', async () => {
    const { client, proc, writes, emit } = newClient()
    const agent = await agentWith(client, proc)
    const initial = sessionInput({ systemInstructions: ['Host policy'] })
    const pending = agent.startSession(initial)
    expect(writes.at(-1)).toMatchObject({ method: 'thread/start', params: { developerInstructions: 'Host policy' } })
    respondToLast(writes, emit, { thread: { id: 'cx-live' } })
    const first = await pending
    first.detach()
    const count = writes.length
    const second = await agent.resumeSession({ ...initial, turnId: 'next', preparation: {
      ...initial.preparation, resumed: true, nativeSessionId: first.providerSessionId
    } })
    expect(second.providerSessionId).toBe(first.providerSessionId)
    expect(writes).toHaveLength(count)
    const changed = agent.resumeSession({ ...initial, systemInstructions: ['Changed policy'], preparation: {
      ...initial.preparation, resumed: true, nativeSessionId: first.providerSessionId
    } })
    expect(writes.at(-1)).toMatchObject({ method: 'thread/resume', params: { threadId: 'cx-live', developerInstructions: 'Changed policy' } })
    respondToLast(writes, emit, { thread: { id: 'cx-live' } })
    expect((await changed).providerSessionId).toBe(first.providerSessionId)
  })

  it('resumes via thread/resume and marks replayedHistory=false', async () => {
    const { client, proc, writes, emit } = newClient()
    const agent = await agentWith(client, proc)
    const promise = agent.resumeSession(
      sessionInput({
        preparation: {
          ...sessionInput().preparation,
          resumed: true,
          nativeSessionId: 'cx-thread-old'
        }
      })
    )
    respondToLast(writes, emit, { thread: { id: 'cx-thread-old' } })
    const session = await promise
    expect(session.providerSessionId).toBe('cx-thread-old')
    expect(session.replayedHistory).toBe(false)
    const req = writes.at(-1) as { method: string; params: unknown }
    expect(req.method).toBe('thread/resume')
    expect(req.params).toMatchObject({ sandbox: 'read-only', approvalPolicy: 'untrusted' })
  })

  it.each(['no such thread', 'thread not found: cx-dead', 'no rollout found for thread id cx-dead'])('marks confirmed missing native state (%s) for portable rebase', async (message) => {
    const { client, proc, writes, emit } = newClient()
    const agent = await agentWith(client, proc)
    const promise = agent.resumeSession(
      sessionInput({
        preparation: {
          ...sessionInput().preparation,
          resumed: true,
          nativeSessionId: 'cx-dead'
        }
      })
    )
    const frame = writes.at(-1) as { id: number }
    emit({ id: frame.id, error: { code: -32602, message } })
    await expect(promise).rejects.toMatchObject({
      name: 'HarnessSessionUnavailableError',
      code: 'harness_not_ready'
    })
  })

  it.each([
    new HarnessTransportError('request_timeout', 'thread/resume timed out'),
    new HarnessTransportError('connection_closed', 'closed'),
    new HarnessTransportError('request_aborted', 'cancelled'),
    new HarnessTransportError('harness_protocol_error', 'invalid response'),
    new HarnessTransportError('agent_error', 'server overloaded', { code: -32001 }),
    new HarnessTransportError('agent_error', 'thread cx-old is closing', { code: -32600 }),
    new HarnessTransportError('agent_error', 'failed to load configuration', { code: -32602 }),
    new HarnessTransportError('agent_error', 'authentication required', { code: -32000 }),
    new HarnessTransportError('agent_error', 'model not found: missing-model', { code: -32602 }),
    new HarnessTransportError('agent_error', 'thread not found: another-thread', { code: -32602 }),
    new Error('unknown resume failure')
  ])('preserves a non-loss resume error without reclassifying it: %s', async (error) => {
    const { client, proc } = newClient()
    const agent = await agentWith(client, proc)
    vi.spyOn(client, 'threadResume').mockRejectedValueOnce(error)
    const input = sessionInput()
    input.preparation = { ...input.preparation, resumed: true, nativeSessionId: 'cx-old' }
    await expect(agent.resumeSession(input)).rejects.toBe(error)
    await agent.close()
  })

  it('refuses inbound requests for unknown threads', async () => {
    const { client, proc, emit, writes } = newClient()
    await agentWith(client, proc)
    emit({
      id: 'srv-9',
      method: 'item/commandExecution/requestApproval',
      params: { threadId: 'nobody', turnId: 'x', itemId: 'i' }
    })
    await new Promise((r) => setImmediate(r))
    const reply = writes.at(-1) as { id: string; error?: { code: number } }
    expect(reply.id).toBe('srv-9')
    expect(reply.error).toBeDefined()
  })

  it('sends only Codex effort names; Kun auto/off leave the model default', () => {
    expect(codexEffort('high')).toBe('high')
    expect(codexEffort(' MAX ')).toBe('max')
    expect(codexEffort('auto')).toBeUndefined()
    expect(codexEffort('off')).toBeUndefined()
    expect(codexEffort(undefined)).toBeUndefined()
  })
})
