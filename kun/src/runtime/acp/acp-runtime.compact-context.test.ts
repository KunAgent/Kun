import { describe, expect, test } from 'vitest'
import type { TurnItem } from '../../contracts/items.js'
import { DEVIN_DEFINITION } from '../../harness/providers/devin.js'
import { mergeEarlyAcpSessionUpdates } from './acp-session-manager.js'
import { makeHarness } from '../../../tests/helpers/acp-runtime-test-support.js'

const user = (turnId: string, text: string): TurnItem => ({
  id: `item_${turnId}_user`,
  threadId: 'thread_1',
  turnId,
  role: 'user',
  kind: 'user_message',
  status: 'completed',
  createdAt: '2026-01-01T00:00:00.000Z',
  text
})

function scenarioWithCommands(beforeResponse: boolean) {
  return {
    initialize: {
      protocolVersion: 1,
      agentCapabilities: { loadSession: true, promptCapabilities: { image: true } },
      authMethods: []
    },
    newSession: {
      modes: {
        currentModeId: 'ask',
        availableModes: [
          { id: 'ask', name: 'Ask' },
          { id: 'bypass', name: 'Bypass' }
        ]
      },
      configOptions: [{
        id: 'model',
        name: 'Model',
        category: 'model',
        type: 'select',
        currentValue: 'glm-5-3-max',
        options: [
          { value: 'glm-5-3-max', name: 'GLM 5.3' },
          { value: 'swe-2-1-medium', name: 'SWE 2.1' }
        ]
      }]
    },
    onNew: {
      beforeResponse,
      updates: [{
        sessionUpdate: 'available_commands_update',
        availableCommands: [
          { name: 'compact', description: 'Force conversation compaction' },
          { name: 'context', description: 'Show context window usage' }
        ]
      }]
    },
    turns: [
      { steps: [{ update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ok 1' } } }], stopReason: 'end_turn' },
      { steps: [{ update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Context compacted' } } }], stopReason: 'end_turn' },
      { steps: [{ update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ok 3' } } }], stopReason: 'end_turn' }
    ]
  }
}

describe('ACP native commands, /compact forwarding, and shrinking-window rebase', () => {
  test.each([true, false])('captures available_commands_update emitted during session/new (beforeResponse=%s)', async (beforeResponse) => {
    const h = await makeHarness(scenarioWithCommands(beforeResponse), {
      turn: { id: 'turn_1', model: 'glm-5-3-max', clientSurface: 'gui' },
      items: [user('turn_1', 'hello')],
      deps: { systemPrompt: 'Kun base instructions v1' }
    })
    expect(await h.runtime.runTurn('thread_1', 'turn_1', new AbortController().signal), JSON.stringify(h.finished)).toBe('completed')

    const sessionState = h.recorded.find((event) =>
      event.kind === 'harness_session_state' && 'commands' in event && Array.isArray(event.commands)
    ) as { commands?: Array<{ name: string; description?: string }> } | undefined
    expect(sessionState?.commands).toEqual([
      { name: 'compact', description: 'Force conversation compaction' },
      { name: 'context', description: 'Show context window usage' }
    ])
    type DelegatedEvent = {
      kind: string
      turnId?: string
      capabilitiesV2?: { statuses: { nativeCommands: { supported: boolean }; manualCompact: { supported: boolean } } }
    }
    if (beforeResponse) {
      const delegated = h.recorded.find((event) => event.kind === 'delegated_runtime') as DelegatedEvent | undefined
      expect(delegated?.capabilitiesV2?.statuses.nativeCommands.supported).toBe(true)
      expect(delegated?.capabilitiesV2?.statuses.manualCompact.supported).toBe(true)
      return
    }
    // Post-response updates can arrive in a separate pipe read after turn_1 records delegated_runtime,
    // so verify persisted handle state and bare /compact forwarding on turn_2 (strictly ordered after turn_1).
    h.thread.turns.push({ id: 'turn_2', harnessId: 'fake-acp', status: 'running', model: 'glm-5-3-max', clientSurface: 'gui' })
    h.items.push(user('turn_2', '/compact'))
    expect(await h.runtime.runTurn('thread_1', 'turn_2', new AbortController().signal), JSON.stringify(h.finished)).toBe('completed')
    const delegatedTurn2 = h.recorded.find((event) => event.kind === 'delegated_runtime' && event.turnId === 'turn_2') as DelegatedEvent | undefined
    expect(delegatedTurn2?.capabilitiesV2?.statuses.nativeCommands.supported).toBe(true)
    expect(delegatedTurn2?.capabilitiesV2?.statuses.manualCompact.supported).toBe(true)
    const prompts = h.requests('session/prompt').map((req) => req.params?.prompt as Array<{ type: string; text?: string }>)
    expect(prompts[1]).toEqual([{ type: 'text', text: '/compact' }])
  })

  test('publishes replayed available_commands_update after session/load and sends /compact bare', async () => {
    const first = await makeHarness('load-replay.json', {
      turn: { id: 'turn_0', model: undefined },
      items: [user('turn_0', 'earlier')],
      deps: { systemPrompt: 'Kun system instructions' }
    })
    expect(await first.runtime.runTurn('thread_1', 'turn_0', new AbortController().signal)).toBe('completed')
    const saved = await first.coordinator.store.load('thread_1')
    expect(saved?.nativeSessionId).toBe('sess-loadable')

    // Reopen on a fresh connection sharing the same workspace and binding store so session/load executes.
    const second = await makeHarness('load-replay.json', {
      thread: { workspace: first.workspace },
      turn: { id: 'turn_1', model: undefined, clientSurface: 'api' },
      items: [...first.items, user('turn_1', '/compact')],
      deps: {
        sessionCoordinator: first.coordinator,
        sessionManager: undefined,
        systemPrompt: 'Updated Kun system instructions'
      }
    })
    expect(await second.runtime.runTurn('thread_1', 'turn_1', new AbortController().signal)).toBe('completed')
    expect(second.requests('session/load')).toHaveLength(1)
    expect(second.deltas.map((entry) => entry.delta).join('')).not.toContain('old assistant reply')
    const state = second.recorded.find((event) =>
      event.kind === 'harness_session_state' && 'commands' in event && Array.isArray(event.commands)
    ) as { commands?: Array<{ name: string; description?: string }> } | undefined
    expect(state?.commands).toEqual([{ name: 'compact', description: 'Compact the session' }])
    const promptBlocks = second.requests('session/prompt')[0]?.params?.prompt as Array<{ type: string; text?: string }>
    expect(promptBlocks).toEqual([{ type: 'text', text: '/compact' }])
  })

  test('sends /compact bare even when instructions changed and delivers the updated instructions on the next ordinary turn', async () => {
    const h = await makeHarness(scenarioWithCommands(true), {
      turn: { id: 'turn_1', model: 'glm-5-3-max', clientSurface: 'gui' },
      items: [user('turn_1', 'first question')],
      deps: { systemPrompt: 'Kun instructions' }
    })
    expect(await h.runtime.runTurn('thread_1', 'turn_1', new AbortController().signal), JSON.stringify(h.finished)).toBe('completed')

    // Switch clientSurface so sessionInstructions() would normally resend a replacement block.
    h.thread.turns.push({ id: 'turn_2', harnessId: 'fake-acp', status: 'running', model: 'glm-5-3-max', clientSurface: 'api' })
    h.items.push(user('turn_2', '/compact'))
    expect(await h.runtime.runTurn('thread_1', 'turn_2', new AbortController().signal)).toBe('completed')

    h.thread.turns.push({ id: 'turn_3', harnessId: 'fake-acp', status: 'running', model: 'glm-5-3-max', clientSurface: 'api' })
    h.items.push(user('turn_3', 'continue task'))
    expect(await h.runtime.runTurn('thread_1', 'turn_3', new AbortController().signal)).toBe('completed')

    const prompts = h.requests('session/prompt').map((req) => req.params?.prompt as Array<{ type: string; text?: string }>)
    expect(prompts).toHaveLength(3)
    expect(prompts[1]).toEqual([{ type: 'text', text: '/compact' }])
    expect(prompts[2]?.map((block) => block.text ?? '').join('\n')).toContain('Current Kun session instructions')
    expect(prompts[2]?.map((block) => block.text ?? '').join('\n')).toContain('continue task')
  })

  test('rebases a Devin session with a handoff brief only when switching to a smaller window near/over capacity', async () => {
    const makeDevinScenario = (usedOn1M: number, extraTurns: Array<Record<string, unknown>> = []) => ({
      ...scenarioWithCommands(true),
      turns: [
        {
          steps: [
            { update: { sessionUpdate: 'usage_update', used: usedOn1M, size: 1_048_576 } },
            // Duplicate pair should emit only one context_snapshot.
            { update: { sessionUpdate: 'usage_update', used: usedOn1M, size: 1_048_576 } },
            { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'done on 1M' } } }
          ],
          stopReason: 'end_turn'
        },
        {
          steps: [
            { update: { sessionUpdate: 'usage_update', used: 28_000, size: 262_144 } },
            { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'done on 256K' } } }
          ],
          stopReason: 'end_turn'
        },
        ...extraTurns
      ]
    })

    const runSwitch = async (usedOn1M: number, preObserveTargetWindow?: number) => {
      const items: TurnItem[] = [user('turn_1', 'big investigation')]
      const { launch: _ignoreLaunch, ...devinMeta } = DEVIN_DEFINITION
      const h = await makeHarness(makeDevinScenario(usedOn1M, [
        { steps: [{ update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'follow-up' } } }], stopReason: 'end_turn' }
      ]), {
        definition: devinMeta,
        thread: { harnessId: 'devin' },
        turn: { id: 'turn_1', harnessId: 'devin', model: 'glm-5-3-max', approvalPolicy: 'auto', sandboxMode: 'danger-full-access' },
        items,
        deps: {
          harnessDefaults: () => ({ permissionMode: 'bypass' }),
          sessionStore: {
            loadItems: async () => h.items,
            loadLatestContextSnapshot: async () => {
              const snaps = h.recorded.filter((event) => event.kind === 'context_snapshot')
              return snaps.at(-1) ?? null
            }
          } as never
        }
      })
      if (preObserveTargetWindow) {
        ;(h.runtime as unknown as { sessions: { observeModelWindow(h: string, m: string, w: number): void } })
          .sessions.observeModelWindow('devin', 'swe-2-1-medium', preObserveTargetWindow)
      }
      expect(await h.runtime.runTurn('thread_1', 'turn_1', new AbortController().signal), JSON.stringify(h.finished)).toBe('completed')
      expect(h.recorded.filter((event) => event.kind === 'context_snapshot')).toHaveLength(1)

      h.thread.turns.push({
        id: 'turn_2',
        harnessId: 'devin',
        status: 'running',
        model: 'swe-2-1-medium',
        approvalPolicy: 'auto',
        sandboxMode: 'danger-full-access'
      })
      h.items.push(user('turn_2', 'continue on swe-2-1'))
      expect(await h.runtime.runTurn('thread_1', 'turn_2', new AbortController().signal), JSON.stringify(h.finished)).toBe('completed')

      // Turn 3 stays on swe-2-1-medium and must resume seamlessly.
      h.thread.turns.push({
        id: 'turn_3',
        harnessId: 'devin',
        status: 'running',
        model: 'swe-2-1-medium',
        approvalPolicy: 'auto',
        sandboxMode: 'danger-full-access'
      })
      h.items.push(user('turn_3', 'next step'))
      expect(await h.runtime.runTurn('thread_1', 'turn_3', new AbortController().signal)).toBe('completed')
      return h
    }

    // 237,673 / 262,144 (90.7% >= 85%): rebases to a fresh session with handoff brief, then resumes on turn 3.
    const crowded = await runSwitch(237_673)
    expect(crowded.requests('session/new')).toHaveLength(2)
    expect(crowded.recorded.filter((event) => event.kind === 'handoff_injected')).toHaveLength(1)
    expect(crowded.recorded.filter((event) => event.kind === 'harness_continuation_failed')).toHaveLength(0)

    // 80,000 / 262,144 (30.5% < 85%): keeps the same live native session.
    const roomy = await runSwitch(80_000)
    expect(roomy.requests('session/new')).toHaveLength(1)
    expect(roomy.recorded.filter((event) => event.kind === 'handoff_injected')).toHaveLength(0)

    // Live observed 1M window overrides the static 256K fallback.
    const upgraded = await runSwitch(237_673, 1_048_576)
    expect(upgraded.requests('session/new')).toHaveLength(1)
    expect(upgraded.recorded.filter((event) => event.kind === 'handoff_injected')).toHaveLength(0)
  })

  test('merges early config_option_update and valid current_mode_update into probed/new sessions', () => {
    const merged = mergeEarlyAcpSessionUpdates(
      {
        modes: {
          currentModeId: 'ask',
          availableModes: [{ id: 'ask', name: 'Ask' }, { id: 'bypass', name: 'Bypass' }]
        }
      },
      [
        {
          sessionUpdate: 'config_option_update',
          configOptions: [{ id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'm1', options: [{ value: 'm1', name: 'M1' }] }]
        } as never,
        { sessionUpdate: 'current_mode_update', currentModeId: 'bypass' } as never
      ]
    )
    expect(merged.configOptions).toHaveLength(1)
    expect(merged.modes?.currentModeId).toBe('bypass')

    const ignoredInvalid = mergeEarlyAcpSessionUpdates(
      {
        modes: { currentModeId: 'ask', availableModes: [{ id: 'ask', name: 'Ask' }] }
      },
      [{ sessionUpdate: 'current_mode_update', currentModeId: 'nonexistent' } as never]
    )
    expect(ignoredInvalid.modes?.currentModeId).toBe('ask')
  })

  test('settles standalone /compact on a just-rebased fresh session without sending /compact inside a handoff brief', async () => {
    const scenario = {
      ...scenarioWithCommands(true),
      turns: [
        {
          steps: [
            { update: { sessionUpdate: 'usage_update', used: 240_000, size: 1_048_576 } },
            { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'turn 1 done' } } }
          ],
          stopReason: 'end_turn'
        },
        {
          steps: [
            { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'continued after rebase' } } }
          ],
          stopReason: 'end_turn'
        }
      ]
    }
    const { launch: _ignoreLaunch, ...devinMeta } = DEVIN_DEFINITION
    const h = await makeHarness(scenario, {
      definition: devinMeta,
      thread: { harnessId: 'devin' },
      turn: { id: 'turn_1', harnessId: 'devin', model: 'glm-5-3-max', approvalPolicy: 'auto', sandboxMode: 'danger-full-access' },
      items: [user('turn_1', 'big task')],
      deps: {
        harnessDefaults: () => ({ permissionMode: 'bypass' }),
        sessionStore: {
          loadItems: async () => h.items,
          loadLatestContextSnapshot: async () => h.recorded.filter((event) => event.kind === 'context_snapshot').at(-1) ?? null
        } as never
      }
    })
    expect(await h.runtime.runTurn('thread_1', 'turn_1', new AbortController().signal)).toBe('completed')

    // Turn 2 switches to 256K (triggering rebase) and asks for /compact: must settle without wrapping /compact in handoff.
    h.thread.turns.push({ id: 'turn_2', harnessId: 'devin', status: 'running', model: 'swe-2-1-medium', approvalPolicy: 'auto', sandboxMode: 'danger-full-access' })
    h.items.push(user('turn_2', '/compact'))
    expect(await h.runtime.runTurn('thread_1', 'turn_2', new AbortController().signal)).toBe('completed')
    expect(h.requests('session/prompt')).toHaveLength(1)
    expect(h.recorded.some((event) => event.kind === 'compaction_completed' && event.turnId === 'turn_2')).toBe(true)

    // Turn 3 carries the real task with a handoff brief on the fresh 256K session.
    h.thread.turns.push({ id: 'turn_3', harnessId: 'devin', status: 'running', model: 'swe-2-1-medium', approvalPolicy: 'auto', sandboxMode: 'danger-full-access' })
    h.items.push(user('turn_3', 'continue work'))
    expect(await h.runtime.runTurn('thread_1', 'turn_3', new AbortController().signal)).toBe('completed')
    expect(h.requests('session/prompt')).toHaveLength(2)
    const turn3Text = (h.requests('session/prompt')[1]?.params?.prompt as Array<{ text?: string }>).map((b) => b.text ?? '').join('\n')
    expect(turn3Text).toContain('continue work')
  })
})
