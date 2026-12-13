import { describe, expect, it } from 'vitest'
import { JsonRpcPeer } from '../../session/jsonrpc-peer.js'
import type { JsonlTransport } from '../../session/jsonl-transport.js'
import type { HarnessProcess } from '../../session/harness-process.js'
import type {
  HarnessSessionStartInput,
  HarnessTurnInput,
  HarnessTurnSink
} from '../../session/harness-session.js'
import type { DelegatedSessionPreparation } from '../delegated-session-binding.js'
import { CodexClient } from './codex-client.js'
import { CodexSession, type CodexRequestRouter } from './codex-session.js'

function setup() {
  const frames: ((value: unknown, raw: string) => void)[] = []
  const writes: unknown[] = []
  const transport = {
    closed: false,
    onFrame: (handler: (value: unknown, raw: string) => void) => {
      frames.push(handler)
      return () => undefined
    },
    onClose: () => () => undefined,
    write: (value: unknown) => {
      writes.push(value)
      return Promise.resolve()
    }
  } as unknown as JsonlTransport
  const proc = {
    stdin: undefined,
    stdout: undefined,
    exit: new Promise(() => undefined),
    stderrTail: () => '',
    sanitizedStderrTail: () => '',
    stop: () => Promise.resolve()
  } as unknown as HarnessProcess
  const client = new CodexClient({ process: proc, peer: new JsonRpcPeer(transport) })
  const emit = (value: unknown) => frames.forEach((h) => h(value, JSON.stringify(value)))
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
  const startInput: HarnessSessionStartInput = {
    threadId: 'kun-thread-1',
    turnId: 'kun-turn-1',
    workspacePath: '/repo',
    harnessId: 'codex',
    model: 'gpt-5',
    items: [],
    preparation,
    signal: new AbortController().signal
  }
  const router: CodexRequestRouter = { register: () => () => undefined }
  const session = new CodexSession(client, 'cx-thread-1', startInput, router)
  const sink: HarnessTurnSink = {
    emit: () => Promise.resolve(),
    requestApproval: () => Promise.resolve({ decision: 'accept' }),
    requestUserInput: () => Promise.resolve({ answers: {} }),
    diagnostic: () => undefined
  }
  return { writes, emit, session, sink }
}

function turnInput(overrides: Partial<HarnessTurnInput> = {}): HarnessTurnInput {
  return {
    instructionBlocks: [],
    userText: '你看看这个图',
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

function respondLast(writes: unknown[], emit: (value: unknown) => void, result: unknown) {
  const frame = writes.at(-1) as { id: number }
  emit({ id: frame.id, result })
}

const COMPLETED = {
  threadId: 'cx-thread-1',
  turn: { id: 'cx-turn-1', status: 'completed', items: [] }
}

describe('CodexSession image and attachment delivery', () => {
  it('sends resolved inline images as Codex image data URLs on turn/start', async () => {
    const { writes, emit, session, sink } = setup()
    const run = session.runTurn(
      turnInput({
        images: [
          { mediaType: 'image/png', base64: 'iVBORw0KGgo=' },
          { mediaType: 'image/jpeg', base64: '/9j/4AAQ=' }
        ]
      }),
      sink,
      new AbortController().signal
    )
    respondLast(writes, emit, { turn: { id: 'cx-turn-1', status: 'inProgress', items: [] } })
    const startReq = writes.at(-1) as { method: string; params: { input: unknown[] } }
    expect(startReq.method).toBe('turn/start')
    expect(startReq.params.input).toEqual([
      { type: 'text', text: '你看看这个图' },
      { type: 'image', url: 'data:image/png;base64,iVBORw0KGgo=' },
      { type: 'image', url: 'data:image/jpeg;base64,/9j/4AAQ=' }
    ])
    emit({ method: 'turn/completed', params: COMPLETED })
    expect(await run).toEqual({ status: 'completed' })
  })

  it('sends image-only turns without an empty text block and skips blank image entries', async () => {
    const { writes, emit, session, sink } = setup()
    const run = session.runTurn(
      turnInput({
        userText: '   ',
        images: [
          { mediaType: 'image/png', base64: '' },
          { mediaType: 'image/webp', base64: 'UklGRg==' }
        ]
      }),
      sink,
      new AbortController().signal
    )
    respondLast(writes, emit, { turn: { id: 'cx-turn-1', status: 'inProgress', items: [] } })
    const startReq = writes.at(-1) as { params: { input: unknown[] } }
    expect(startReq.params.input).toEqual([
      { type: 'image', url: 'data:image/webp;base64,UklGRg==' }
    ])
    emit({ method: 'turn/completed', params: COMPLETED })
    expect(await run).toEqual({ status: 'completed' })
  })

  it('keeps workspace file references as text hints instead of invalid localImage inputs', async () => {
    const { writes, emit, session, sink } = setup()
    const run = session.runTurn(
      turnInput({
        userText: 'Review /repo/src/already.ts and the attached file',
        attachmentPaths: ['/repo/src/already.ts', '/repo/src/extra.ts']
      }),
      sink,
      new AbortController().signal
    )
    respondLast(writes, emit, { turn: { id: 'cx-turn-1', status: 'inProgress', items: [] } })
    const startReq = writes.at(-1) as { params: { input: Array<{ type: string; text?: string }> } }
    expect(startReq.params.input.some((entry) => entry.type === 'localImage')).toBe(false)
    expect(startReq.params.input).toHaveLength(1)
    expect(startReq.params.input[0]?.text).toContain('- /repo/src/extra.ts')
    expect(startReq.params.input[0]?.text).not.toContain('- /repo/src/already.ts')
    emit({ method: 'turn/completed', params: COMPLETED })
    expect(await run).toEqual({ status: 'completed' })
  })

  it('forwards inline images on mid-turn turn/steer calls', async () => {
    const { writes, emit, session, sink } = setup()
    const run = session.runTurn(turnInput(), sink, new AbortController().signal)
    respondLast(writes, emit, { turn: { id: 'cx-turn-1', status: 'inProgress', items: [] } })
    await new Promise((r) => setImmediate(r))

    const steered = session.steer('看这张新截图', [
      { mediaType: 'image/png', base64: 'AAAA' }
    ])
    await new Promise((r) => setImmediate(r))
    const steerReq = writes.at(-1) as { method: string; params: Record<string, unknown> }
    expect(steerReq.method).toBe('turn/steer')
    expect(steerReq.params).toMatchObject({
      threadId: 'cx-thread-1',
      expectedTurnId: 'cx-turn-1',
      input: [
        { type: 'text', text: '看这张新截图' },
        { type: 'image', url: 'data:image/png;base64,AAAA' }
      ]
    })
    respondLast(writes, emit, { turnId: 'cx-turn-1' })
    await steered

    const imageOnlySteer = session.steer('', [{ mediaType: 'image/jpeg', base64: 'BBBB' }])
    await new Promise((r) => setImmediate(r))
    const secondSteerReq = writes.at(-1) as { params: { input: unknown[] } }
    expect(secondSteerReq.params.input).toEqual([
      { type: 'image', url: 'data:image/jpeg;base64,BBBB' }
    ])
    respondLast(writes, emit, { turnId: 'cx-turn-1' })
    await imageOnlySteer

    emit({ method: 'turn/completed', params: COMPLETED })
    expect(await run).toEqual({ status: 'completed' })
  })
})
