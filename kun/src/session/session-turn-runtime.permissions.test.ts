import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  kunToolPermissionModeSettings,
  type ApprovalPolicy,
  type ApprovalReviewer,
  type SandboxMode
} from '../contracts/policy.js'
import { makeUserItem } from '../domain/item.js'
import { HarnessCatalog } from '../harness/harness-catalog.js'
import { CodexClient } from '../runtime/codex/codex-client.js'
import { CodexSession, type CodexRequestRouter } from '../runtime/codex/codex-session.js'
import { CODEX_NOTIFICATIONS, CODEX_SERVER_REQUESTS } from '../runtime/codex/codex-protocol.js'
import { PiClient } from '../runtime/pi/pi-client.js'
import { PiSession, type PiBridgePermissionMode } from '../runtime/pi/pi-session.js'
import {
  DelegatedSessionCoordinator,
  type DelegatedSessionBinding,
  type DelegatedSessionBindingStore
} from '../runtime/delegated-session-binding.js'
import { HarnessAgentPool } from './harness-pool.js'
import type { HarnessProcess } from './harness-process.js'
import type {
  HarnessAgent,
  HarnessSessionStartInput,
  HarnessTurnInput
} from './harness-session.js'
import { JsonRpcPeer } from './jsonrpc-peer.js'
import type { JsonlTransport } from './jsonl-transport.js'
import { SessionTurnRuntime, type SessionTurnRuntimeDeps } from './session-turn-runtime.js'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const fn of cleanup.splice(0)) await fn()
})

function fakePiTransport() {
  const handlers: ((value: unknown, raw: string) => void)[] = []
  const transport = {
    closed: false,
    onFrame: (handler: (value: unknown, raw: string) => void) => {
      handlers.push(handler)
      return () => undefined
    },
    onClose: () => () => undefined,
    write: (value: unknown) => {
      const record = value as { id?: unknown; type?: unknown }
      if (typeof record.id === 'string' && typeof record.type === 'string') {
        const reply = { id: record.id, type: 'response', command: record.type, success: true, data: {} }
        queueMicrotask(() => {
          handlers.forEach((h) => h(reply, JSON.stringify(reply)))
          if (record.type === 'prompt') {
            queueMicrotask(() => {
              const settled = { type: 'agent_settled' }
              handlers.forEach((h) => h(settled, JSON.stringify(settled)))
            })
          }
        })
      }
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
  return new PiClient(proc, { transport })
}

async function runPiTurn(options: {
  approvalPolicy: ApprovalPolicy
  sandboxMode: SandboxMode
  approvalReviewer: ApprovalReviewer
  requestedPermissionMode?: string
  disableUserInput?: boolean
  allowUnattendedFullAccess?: boolean
}) {
  const workspace = await mkdtemp(join(tmpdir(), 'kun-pi-perm-'))
  const pool = new HarnessAgentPool<HarnessAgent>()
  cleanup.push(() => pool.dispose(), () => rm(workspace, { recursive: true, force: true }))

  const catalog = new HarnessCatalog()
  const pi = catalog.get('pi')!
  const permissionWrites: PiBridgePermissionMode[] = []
  let startInput: HarnessSessionStartInput | undefined
  let capturedTurnInput: HarnessTurnInput | undefined

  const agent = {
    closed: false,
    close: vi.fn(async () => undefined),
    onExit: vi.fn(),
    sessionThreadIds: () => [],
    info: { protocolName: 'pi-rpc' },
    sessionCapabilities: () => ({ continuation: 'native' as const, fingerprint: { protocol: 'pi-rpc' } }),
    startSession: vi.fn(async (input: HarnessSessionStartInput) => {
      startInput = input
      const session = new PiSession(
        fakePiTransport(),
        'pi-session-1',
        input,
        (mode) => permissionWrites.push(mode)
      )
      const originalRunTurn = session.runTurn.bind(session)
      session.runTurn = (turnInput, sink, signal) => {
        capturedTurnInput = turnInput
        return originalRunTurn(turnInput, sink, signal)
      }
      return session
    })
  } as unknown as HarnessAgent

  const turn = {
    id: 'turn-1',
    threadId: 'thread-1',
    status: 'running',
    prompt: 'run ls',
    harnessId: 'pi',
    credentialMode: 'native-login',
    approvalPolicy: options.approvalPolicy,
    sandboxMode: options.sandboxMode,
    approvalReviewer: options.approvalReviewer,
    ...(options.disableUserInput ? { disableUserInput: true } : {})
  }
  const thread = {
    id: 'thread-1',
    workspace,
    harnessId: 'pi',
    turns: [turn]
  }
  const items = [makeUserItem({ id: 'user-1', threadId: 'thread-1', turnId: 'turn-1', text: 'run ls' })]
  const bindings = new Map<string, DelegatedSessionBinding>()
  const bindingStore: DelegatedSessionBindingStore = {
    peek: async (threadId) => bindings.get(threadId) ?? null,
    load: async (threadId) => bindings.get(threadId) ?? null,
    save: async (binding) => { bindings.set(binding.threadId, binding) },
    delete: async (threadId) => { bindings.delete(threadId) },
    clearProviderState: async () => undefined,
    removeProviderState: async () => undefined,
    providerStateDir: (_kind, threadId, routeKey) => join(workspace, threadId, routeKey)
  }
  const finishTurn = vi.fn(async () => undefined)
  const runtime = new SessionTurnRuntime({
    transport: 'pi-rpc',
    providerKind: 'pi-rpc',
    pool,
    catalog: { get: (id: string) => (id === 'pi' ? pi : undefined) },
    agentFactory: { connect: vi.fn(async () => agent) },
    sessionCoordinator: new DelegatedSessionCoordinator(bindingStore),
    threadStore: { get: async () => thread },
    sessionStore: { loadItems: async () => items },
    turns: {
      finishTurn,
      updateTurnMetadata: vi.fn(async () => undefined),
      applyAssistantDelta: vi.fn(async () => undefined),
      applyItem: vi.fn(async () => undefined),
      updateItem: vi.fn(async () => undefined)
    },
    events: { record: vi.fn(async () => undefined) },
    readiness: { validateTurn: vi.fn(async () => 'proof'), commandForTurn: () => 'fake-pi' },
    capabilities: {},
    capabilitiesV2: {},
    ids: { next: () => 'id' },
    ...(options.requestedPermissionMode
      ? { harnessDefaults: () => ({ permissionMode: options.requestedPermissionMode }) }
      : {}),
    ...(options.allowUnattendedFullAccess !== undefined
      ? { allowUnattendedFullAccess: options.allowUnattendedFullAccess }
      : {})
  } as unknown as SessionTurnRuntimeDeps)

  const outcome = await runtime.runTurn('thread-1', 'turn-1', new AbortController().signal)
  expect(outcome).toBe('completed')
  expect(finishTurn).toHaveBeenCalledWith(expect.objectContaining({ status: 'completed' }))
  return { startInput, turnInput: capturedTurnInput, permissionWrites }
}

describe('SessionTurnRuntime → PiSession permission mode propagation', () => {
  it('propagates full-access to Pi as native bypass and writes bypass to the permission bridge', async () => {
    const result = await runPiTurn(kunToolPermissionModeSettings('full-access'))
    expect(result.startInput?.permissionModeId).toBe('bypass')
    expect(result.turnInput?.kunPermissionMode).toBe('full-access')
    expect(result.permissionWrites).toEqual(['bypass'])
  })

  it('propagates approve-for-me and ask-for-approval to Pi as auto and ask', async () => {
    const auto = await runPiTurn(kunToolPermissionModeSettings('approve-for-me'))
    expect(auto.startInput?.permissionModeId).toBe('auto')
    expect(auto.turnInput?.kunPermissionMode).toBe('approve-for-me')
    expect(auto.permissionWrites).toEqual(['auto'])

    const ask = await runPiTurn(kunToolPermissionModeSettings('ask-for-approval'))
    expect(ask.startInput?.permissionModeId).toBe('ask')
    expect(ask.turnInput?.kunPermissionMode).toBe('ask-for-approval')
    expect(ask.permissionWrites).toEqual(['ask'])
  })

  it('honors a narrower Pi harness default override under full-access', async () => {
    const narrowedToAsk = await runPiTurn({
      ...kunToolPermissionModeSettings('full-access'),
      requestedPermissionMode: 'ask'
    })
    expect(narrowedToAsk.startInput?.permissionModeId).toBe('ask')
    expect(narrowedToAsk.turnInput?.kunPermissionMode).toBe('ask-for-approval')
    expect(narrowedToAsk.permissionWrites).toEqual(['ask'])

    const narrowedToAuto = await runPiTurn({
      ...kunToolPermissionModeSettings('full-access'),
      requestedPermissionMode: 'auto'
    })
    expect(narrowedToAuto.startInput?.permissionModeId).toBe('auto')
    expect(narrowedToAuto.turnInput?.kunPermissionMode).toBe('approve-for-me')
    expect(narrowedToAuto.permissionWrites).toEqual(['auto'])
  })

  it('keeps read-only and unattended full-access turns fail-closed', async () => {
    const readOnly = await runPiTurn({
      ...kunToolPermissionModeSettings('full-access'),
      sandboxMode: 'read-only'
    })
    expect(readOnly.startInput?.permissionModeId).toBe('ask')
    expect(readOnly.turnInput?.kunPermissionMode).toBe('ask-for-approval')
    expect(readOnly.permissionWrites).toEqual(['read-only'])

    const unattended = await runPiTurn({
      ...kunToolPermissionModeSettings('full-access'),
      disableUserInput: true,
      allowUnattendedFullAccess: false
    })
    expect(unattended.startInput?.permissionModeId).toBe('ask')
    expect(unattended.turnInput?.kunPermissionMode).toBe('ask-for-approval')
    expect(unattended.permissionWrites).toEqual(['ask'])
  })
})

describe('SessionTurnRuntime → CodexSession permission propagation and defaults', () => {
  it('auto-approves normal Codex command execution under full-access without invoking approvalGate', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'kun-codex-perm-'))
    const pool = new HarnessAgentPool<HarnessAgent>()
    cleanup.push(() => pool.dispose(), () => rm(workspace, { recursive: true, force: true }))

    const catalog = new HarnessCatalog()
    const codex = catalog.get('codex')!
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
        const msg = value as { id?: number; method?: string }
        if (msg.method === 'turn/start' && typeof msg.id === 'number') {
          queueMicrotask(() => {
            const reply = { id: msg.id, result: { turn: { id: 'codex-turn-1', status: 'inProgress', items: [] } } }
            frames.forEach((h) => h(reply, JSON.stringify(reply)))
          })
        }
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
    let requestHandler: ((method: string, params: unknown) => Promise<unknown> | unknown) | undefined
    const router: CodexRequestRouter = {
      register: (_key, handler) => {
        requestHandler = handler
        return () => { requestHandler = undefined }
      }
    }

    let capturedTurnInput: HarnessTurnInput | undefined
    let approvalResponse: unknown
    const approvalGate = { request: vi.fn(async () => 'deny' as const) }

    const agent = {
      closed: false,
      close: vi.fn(async () => undefined),
      onExit: vi.fn(),
      sessionThreadIds: () => [],
      info: { protocolName: 'codex-app-server' },
      sessionCapabilities: () => ({ continuation: 'native' as const, fingerprint: { protocol: 'codex-app-server' } }),
      startSession: vi.fn(async (input: HarnessSessionStartInput) => {
        const session = new CodexSession(client, 'codex-thread-1', input, router)
        const originalRunTurn = session.runTurn.bind(session)
        session.runTurn = async (turnInput, sink, signal) => {
          capturedTurnInput = turnInput
          const running = originalRunTurn(turnInput, sink, signal)
          await vi.waitFor(() => expect(requestHandler).toBeDefined())
          approvalResponse = await requestHandler!(CODEX_SERVER_REQUESTS.commandExecutionApproval, {
            threadId: 'codex-thread-1',
            turnId: 'codex-turn-1',
            itemId: 'item-1',
            command: 'ls -la',
            cwd: workspace
          })
          const completed = {
            method: CODEX_NOTIFICATIONS.turnCompleted,
            params: { threadId: 'codex-thread-1', turn: { id: 'codex-turn-1', status: 'completed', items: [] } }
          }
          frames.forEach((h) => h(completed, JSON.stringify(completed)))
          return running
        }
        return session
      })
    } as unknown as HarnessAgent

    const fullAccess = kunToolPermissionModeSettings('full-access')
    const turn = {
      id: 'turn-1', threadId: 'thread-1', status: 'running', prompt: 'run ls',
      harnessId: 'codex', credentialMode: 'native-login', ...fullAccess
    }
    const thread = { id: 'thread-1', workspace, harnessId: 'codex', turns: [turn] }
    const items = [makeUserItem({ id: 'user-1', threadId: 'thread-1', turnId: 'turn-1', text: 'run ls' })]
    const bindings = new Map<string, DelegatedSessionBinding>()
    const bindingStore: DelegatedSessionBindingStore = {
      peek: async (threadId) => bindings.get(threadId) ?? null,
      load: async (threadId) => bindings.get(threadId) ?? null,
      save: async (binding) => { bindings.set(binding.threadId, binding) },
      delete: async (threadId) => { bindings.delete(threadId) },
      clearProviderState: async () => undefined,
      removeProviderState: async () => undefined,
      providerStateDir: (_kind, threadId, routeKey) => join(workspace, threadId, routeKey)
    }
    const runtime = new SessionTurnRuntime({
      transport: 'codex-app-server',
      providerKind: 'codex-app-server',
      pool,
      catalog: { get: (id: string) => (id === 'codex' ? codex : undefined) },
      agentFactory: { connect: vi.fn(async () => agent) },
      sessionCoordinator: new DelegatedSessionCoordinator(bindingStore),
      threadStore: { get: async () => thread },
      sessionStore: { loadItems: async () => items },
      turns: {
        finishTurn: vi.fn(async () => undefined),
        updateTurnMetadata: vi.fn(async () => undefined),
        applyAssistantDelta: vi.fn(async () => undefined),
        applyItem: vi.fn(async () => undefined),
        updateItem: vi.fn(async () => undefined)
      },
      events: { record: vi.fn(async () => undefined) },
      approvalGate,
      readiness: { validateTurn: vi.fn(async () => 'proof'), commandForTurn: () => 'fake-codex' },
      capabilities: {},
      capabilitiesV2: {},
      ids: { next: () => 'id' }
    } as unknown as SessionTurnRuntimeDeps)

    expect(await runtime.runTurn('thread-1', 'turn-1', new AbortController().signal)).toBe('completed')
    expect(capturedTurnInput?.kunPermissionMode).toBe('full-access')
    expect(capturedTurnInput?.approvalPolicy).toBe('auto')
    expect(writes).toContainEqual(expect.objectContaining({
      method: 'turn/start',
      params: expect.objectContaining({ sandboxPolicy: { type: 'dangerFullAccess' } })
    }))
    expect(approvalResponse).toEqual({ decision: 'accept' })
    expect(approvalGate.request).not.toHaveBeenCalled()
  })

  it('defaults TurnInput.approvalPolicy to on-request when omitted on turn, thread, and runtime', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'kun-default-policy-'))
    const pool = new HarnessAgentPool<HarnessAgent>()
    cleanup.push(() => pool.dispose(), () => rm(workspace, { recursive: true, force: true }))

    const catalog = new HarnessCatalog()
    const pi = catalog.get('pi')!
    let capturedTurnInput: HarnessTurnInput | undefined
    const agent = {
      closed: false,
      close: vi.fn(async () => undefined),
      onExit: vi.fn(),
      sessionThreadIds: () => [],
      info: { protocolName: 'pi-rpc' },
      sessionCapabilities: () => ({ continuation: 'native' as const, fingerprint: { protocol: 'pi-rpc' } }),
      startSession: vi.fn(async (input: HarnessSessionStartInput) => {
        const session = new PiSession(fakePiTransport(), 'pi-session-default', input)
        const originalRunTurn = session.runTurn.bind(session)
        session.runTurn = (turnInput, sink, signal) => {
          capturedTurnInput = turnInput
          return originalRunTurn(turnInput, sink, signal)
        }
        return session
      })
    } as unknown as HarnessAgent

    const turn = { id: 'turn-1', threadId: 'thread-1', status: 'running', prompt: 'hi', harnessId: 'pi', credentialMode: 'native-login' }
    const thread = { id: 'thread-1', workspace, harnessId: 'pi', turns: [turn] }
    const items = [makeUserItem({ id: 'user-1', threadId: 'thread-1', turnId: 'turn-1', text: 'hi' })]
    const bindings = new Map<string, DelegatedSessionBinding>()
    const bindingStore: DelegatedSessionBindingStore = {
      peek: async (threadId) => bindings.get(threadId) ?? null,
      load: async (threadId) => bindings.get(threadId) ?? null,
      save: async (binding) => { bindings.set(binding.threadId, binding) },
      delete: async (threadId) => { bindings.delete(threadId) },
      clearProviderState: async () => undefined,
      removeProviderState: async () => undefined,
      providerStateDir: (_kind, threadId, routeKey) => join(workspace, threadId, routeKey)
    }
    const runtime = new SessionTurnRuntime({
      transport: 'pi-rpc',
      providerKind: 'pi-rpc',
      pool,
      catalog: { get: (id: string) => (id === 'pi' ? pi : undefined) },
      agentFactory: { connect: vi.fn(async () => agent) },
      sessionCoordinator: new DelegatedSessionCoordinator(bindingStore),
      threadStore: { get: async () => thread },
      sessionStore: { loadItems: async () => items },
      turns: {
        finishTurn: vi.fn(async () => undefined),
        updateTurnMetadata: vi.fn(async () => undefined),
        applyAssistantDelta: vi.fn(async () => undefined),
        applyItem: vi.fn(async () => undefined),
        updateItem: vi.fn(async () => undefined)
      },
      events: { record: vi.fn(async () => undefined) },
      readiness: { validateTurn: vi.fn(async () => 'proof'), commandForTurn: () => 'fake-pi' },
      capabilities: {},
      capabilitiesV2: {},
      ids: { next: () => 'id' }
    } as unknown as SessionTurnRuntimeDeps)

    expect(await runtime.runTurn('thread-1', 'turn-1', new AbortController().signal)).toBe('completed')
    expect(capturedTurnInput?.approvalPolicy).toBe('on-request')
    expect(capturedTurnInput?.kunPermissionMode).toBe('ask-for-approval')
  })
})
