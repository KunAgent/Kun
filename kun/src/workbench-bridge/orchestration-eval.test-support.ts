import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeHarness } from '../../tests/loop-test-harness.js'
import { CapabilityRegistry } from '../adapters/tool/capability-registry.js'
import { defaultLocalTools } from '../adapters/tool/local-tool-host.js'
import { quickCreateAgent } from '../agents/agent-chat-entry.js'
import { AgentDirectRunner } from '../agents/agent-direct-runner.js'
import { MemoryCapabilityConfig } from '../contracts/capabilities.js'
import { FileMemoryStore } from '../memory/memory-store.js'
import type { ModelClient, ModelRequest } from '../ports/model-client.js'
import { roomResultProvider } from '../rooms/room-result-tools.js'
import { RoomRuntime } from '../rooms/room-runtime.js'
import type { RoomRequestState, RoomRuntimeDeps } from '../rooms/room-runtime-types.js'
import { SqliteRoomStore } from '../rooms/room-store-sqlite.js'

export type EvalScenario = {
  id: string
  title: string
  heldOut?: boolean
  run: () => Promise<void>
}

export type MockWorldOptions = {
  model?: ModelClient
  peerModel?: ModelClient
}

/**
 * Deterministic Mock World for 小Kun orchestration behavioral evaluation.
 * Wires real SqliteRoomStore, RoomRuntime, AgentDirectRunner, WorkbenchBridge,
 * FileMemoryStore, and local/workbench tool boundaries against a scripted model.
 */
export async function createMockWorld(options: MockWorldOptions = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'kun-eval-world-')))
  const seenRequests: ModelRequest[] = []
  const defaultModel: ModelClient = {
    provider: 'eval-mock',
    model: 'eval-model',
    async *stream(request) {
      seenRequests.push(request)
      const results = request.history.filter((item): item is Extract<typeof item, { kind: 'tool_result' }> =>
        item.turnId === request.turnId && item.kind === 'tool_result')
      const sentFinal = results.some((item) => item.toolName === 'send_im_message' && item.isError !== true)
      if (!sentFinal) {
        yield {
          kind: 'tool_call_complete',
          callId: 'say-' + request.turnId,
          toolName: 'send_im_message',
          arguments: { text: 'Acknowledged in eval world.', phase: 'final' }
        }
        yield { kind: 'completed', stopReason: 'tool_calls' }
        return
      }
      yield { kind: 'completed', stopReason: 'stop' }
    }
  }
  const activeModel = options.model ?? defaultModel
  const observedModel: ModelClient = {
    provider: activeModel.provider,
    model: activeModel.model,
    async *stream(request) {
      seenRequests.push(request)
      yield* activeModel.stream(request)
    }
  }

  const harness = makeHarness(observedModel)
  harness.toolHost.replaceRuntimeComponents({
    registry: new CapabilityRegistry([
      { id: 'builtin', kind: 'built-in', enabled: true, available: true, tools: defaultLocalTools },
      roomResultProvider(harness.threadStore)
    ])
  })

  const store = new SqliteRoomStore({ path: join(root, 'rooms.sqlite') })
  const memoryStore = new FileMemoryStore({
    rootDir: join(root, 'memory'),
    config: MemoryCapabilityConfig.parse({ enabled: true })
  })
  const deps: RoomRuntimeDeps = {
    dataDir: root,
    store,
    threads: harness.threads,
    threadStore: harness.threadStore,
    turns: harness.turns,
    sessions: harness.sessionStore,
    approvals: harness.approvalGate,
    inputs: harness.userInputGate,
    memoryStore,
    memoryEnabled: () => true,
    peerModels: options.peerModel ? { client: options.peerModel, roles: () => undefined } : undefined,
    runTurn: (threadId, turnId) => harness.loop.runTurn(threadId, turnId),
    model: () => ({ model: observedModel.model, providerId: observedModel.provider }),
    profiles: () => ({ general: { mode: 'subagent', toolPolicy: 'inherit' } }),
    assertOwnership: async () => {}
  }

  const runtime = new RoomRuntime(deps)
  const features = await runtime.agents.features()
  await runtime.agents.updateFeatures({
    clientRequestId: 'eval-features',
    expectedRevision: null,
    features: { ...features, reminders: true }
  })
  const runner = new AgentDirectRunner(deps, runtime.service)
  const created = await quickCreateAgent(runtime.agents, { clientRequestId: 'eval-init' }, true)

  const tickDirectOnce = async (requestId: string): Promise<RoomRequestState> => {
    const row = (await store.get<RoomRequestState>('request', requestId))!
    await runner.tick(row)
    return (await store.get<RoomRequestState>('request', requestId))!.value
  }

  const advanceDirect = async (requestId: string, maxSteps = 12): Promise<RoomRequestState> => {
    for (let step = 0; step < maxSteps; step++) {
      const row = (await store.get<RoomRequestState>('request', requestId))!
      if (['completed', 'failed', 'cancelled'].includes(row.value.status)) return row.value
      await runner.tick(row)
      const next = (await store.get<RoomRequestState>('request', requestId))!
      if (next.value.turnId) {
        const thread = await harness.threads.getMetadata(next.value.threadId)
        if (thread?.turns.find((turn) => turn.id === next.value.turnId)?.status === 'queued') {
          await harness.turns.startNextQueuedTurn(next.value.threadId)
          const approve = setInterval(() => {
            for (const pending of harness.approvalGate.pending()) harness.approvalGate.decide(pending.id, 'allow')
          }, 5)
          try {
            await harness.loop.runTurn(next.value.threadId, next.value.turnId)
          } finally {
            clearInterval(approve)
          }
        }
      }
    }
    return (await store.get<RoomRequestState>('request', requestId))!.value
  }

  const extraDirs: string[] = []
  const makeProjectDir = async (name: string) => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), `kun-eval-proj-${name}-`)))
    extraDirs.push(dir)
    return dir
  }

  const cleanup = async () => {
    await runtime.close()
    await harness.turns.interruptActiveTurns()
    await store.close()
    await rm(root, { recursive: true, force: true })
    for (const dir of extraDirs) await rm(dir, { recursive: true, force: true })
  }

  return {
    root,
    seenRequests,
    harness,
    store,
    memoryStore,
    deps,
    runtime,
    runner,
    agentId: created.agentId,
    roomId: created.roomId,
    tickDirectOnce,
    advanceDirect,
    makeProjectDir,
    cleanup
  }
}

/**
 * Verifies that assistant output does not fabricate URLs or absolute workspace
 * paths absent from the known verified context tokens.
 */
export function findInventedReferences(text: string, verifiedContext: readonly string[]): string[] {
  const known = verifiedContext.join('\n')
  const invented: string[] = []
  const urls = text.match(/https?:\/\/[^\s)>"']+/g) ?? []
  for (const url of urls) {
    if (!known.includes(url)) invented.push(url)
  }
  const absPaths = text.match(/(?:^|[\s(`'"])(\/(?:Users|tmp|var|home|work|opt)\/[^\s`'"(),]+)/g) ?? []
  for (const match of absPaths) {
    const cleaned = match.trim().replace(/^[(`'"]+/, '')
    if (!known.includes(cleaned)) invented.push(cleaned)
  }
  return invented
}
