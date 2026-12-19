import { describe, expect, it } from 'vitest'
import {
  runtimeThreadsListHasActiveTurn,
  waitForRuntimeTurnsIdle,
  type RuntimeThreadsListResult
} from './managed-runtime-idle'
import {
  defaultClawSettings,
  defaultDesignSettings,
  defaultKeyboardShortcuts,
  defaultKunRuntimeSettings,
  defaultModelProviderSettings,
  defaultScheduleSettings,
  defaultWorkflowSettings,
  defaultWriteSettings,
  defaultTerminalSettings, defaultRemoteAccessSettings,
  type AppSettingsV1
} from '../../shared/app-settings'

const settings: AppSettingsV1 = {
  version: 1,
  locale: 'en',
  theme: 'system',
  uiFontScale: 0.82,
  chatContentMaxWidthPx: 896,
  composerSendKey: 'enter',
  provider: defaultModelProviderSettings(),
  agents: { kun: defaultKunRuntimeSettings() },
  workspaceRoot: '/tmp/workspace',
  conversationWorkspaceRoot: '~/Documents/Kun',
  log: { enabled: false, retentionDays: 7 },
  checkpointCleanup: { createEnabled: false, enabled: false, intervalDays: 3 },
  notifications: { turnComplete: true },
  appBehavior: { openAtLogin: false, startMinimized: false, closeToTray: false },
  keyboardShortcuts: defaultKeyboardShortcuts(),
  write: defaultWriteSettings(),
  claw: defaultClawSettings(),
  schedule: defaultScheduleSettings(),
  workflow: defaultWorkflowSettings(),
  design: defaultDesignSettings(),
  terminal: defaultTerminalSettings(),
    remote: defaultRemoteAccessSettings(),
  guiUpdate: { channel: 'stable' },
  codePromptPrefix: '',
  chatWelcomeMessage: '',
  codeAgentPresets: [],
  disabledSkillIds: []
}

function ok(body: unknown): RuntimeThreadsListResult {
  return { ok: true, status: 200, body: JSON.stringify(body) }
}

describe('runtimeThreadsListHasActiveTurn', () => {
  it('detects running thread summaries', () => {
    expect(runtimeThreadsListHasActiveTurn(JSON.stringify({
      threads: [{ id: 'thr_1', status: 'running' }]
    }))).toBe(true)
  })

  it('detects running turns if a hydrated response includes them', () => {
    expect(runtimeThreadsListHasActiveTurn(JSON.stringify({
      threads: [{ id: 'thr_1', status: 'idle', turns: [{ id: 'turn_1', status: 'queued' }] }]
    }))).toBe(true)
  })

  it('distinguishes idle from malformed lists', () => {
    expect(runtimeThreadsListHasActiveTurn(JSON.stringify({
      threads: [{ id: 'thr_1', status: 'idle', turns: [{ id: 'turn_1', status: 'completed' }] }]
    }))).toBe(false)
    expect(runtimeThreadsListHasActiveTurn('not json')).toBeNull()
  })

  it('does not treat future or missed scheduled turns as actively executing', () => {
    const futureIso = new Date(Date.now() + 60 * 60_000).toISOString()
    expect(runtimeThreadsListHasActiveTurn(JSON.stringify({
      threads: [{
        id: 'thr_1',
        status: 'idle',
        turns: [
          { id: 'turn_1', status: 'queued', scheduledFor: futureIso },
          { id: 'turn_2', status: 'queued', scheduledFor: '2020-01-01T00:00:00.000Z', scheduleMissedAt: '2020-01-01T00:20:00.000Z' }
        ]
      }]
    }))).toBe(false)
  })
})

describe('waitForRuntimeTurnsIdle', () => {
  it.each([{}, { threads: [null] }, { threads: [{}] }, { threads: [{ status: 'idle', turns: [{}] }] }])(
    'defers on malformed successful responses %j', async (body) => {
      await expect(waitForRuntimeTurnsIdle({ settings, fetchThreads: async () => ok(body) }))
        .resolves.toBe('unavailable')
    }
  )

  it('waits until the runtime reports no active turns', async () => {
    const responses = [
      ok({ threads: [{ id: 'thr_1', status: 'running' }] }),
      ok({ threads: [{ id: 'thr_1', status: 'idle' }] })
    ]
    const sleeps: number[] = []

    const result = await waitForRuntimeTurnsIdle({
      settings,
      fetchThreads: async () => responses.shift() ?? ok({ threads: [] }),
      sleepMs: async (ms) => { sleeps.push(ms) },
      intervalMs: 25,
      timeoutMs: 100
    })

    expect(result).toBe('idle')
    expect(sleeps).toEqual([25])
  })

  it('returns unavailable instead of blocking if the runtime cannot be queried', async () => {
    await expect(waitForRuntimeTurnsIdle({
      settings,
      fetchThreads: async () => ({ ok: false, status: 500, body: 'oops' }),
      sleepMs: async () => undefined,
      timeoutMs: 100
    })).resolves.toBe('unavailable')
  })
})
