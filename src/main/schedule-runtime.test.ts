import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
  mergeScheduleSettings,
  type AppSettingsPatch,
  type AppSettingsV1,
  type ClawImChannelV1,
  type ScheduledTaskV1
} from '../shared/app-settings'
import {
  ScheduleRuntime,
  computeScheduleNextRunAt,
  hasTaskDependencyCycle,
  scheduledThreadTitle
} from './schedule-runtime'

const webReader = vi.hoisted(() => vi.fn())
vi.mock('./web-reader-service', () => ({ readerPolicy: async () => ({}), runReaderJob: webReader }))

let testWorkspaceRoot = ''
let clawWorkspaceRoot = ''

function makeTask(patch: Partial<ScheduledTaskV1> = {}): ScheduledTaskV1 {
  const schedule = {
    kind: 'manual' as const,
    everyMinutes: 60,
    timeOfDay: '09:00',
    atTime: '',
    ...patch.schedule
  }
  return {
    id: 'task-1',
    title: 'Task 1',
    enabled: true,
    prompt: 'Run the task',
    workspaceRoot: testWorkspaceRoot,
    clawChannelId: '',
    model: 'auto',
    reasoningEffort: 'medium',
    mode: 'agent',
    createdAt: '2026-06-02T00:00:00.000Z',
    updatedAt: '2026-06-02T00:00:00.000Z',
    lastRunAt: '',
    nextRunAt: '',
    lastStatus: 'idle',
    lastMessage: '',
    lastThreadId: '',
    ...patch,
    schedule
  }
}

function makeClawChannel(patch: Partial<ClawImChannelV1> = {}): ClawImChannelV1 {
  return {
    id: 'channel-1',
    provider: 'feishu',
    label: 'Feishu Agent',
    enabled: true,
    model: 'deepseek-v4-flash',
    threadId: '',
    workspaceRoot: clawWorkspaceRoot,
    agentProfile: {
      name: 'Ops Claw',
      description: '',
      identity: 'You are the operations assistant.',
      personality: '',
      userContext: '',
      replyRules: ''
    },
    conversations: [],
    createdAt: '2026-06-02T00:00:00.000Z',
    updatedAt: '2026-06-02T00:00:00.000Z',
    ...patch
  }
}

function settingsWith(
  tasks: ScheduledTaskV1[] = [],
  schedulePatch: AppSettingsPatch['schedule'] = {}
): AppSettingsV1 {
  return {
    version: 1,
    locale: 'en',
    theme: 'system',
    uiFontScale: 0.82,
    chatContentMaxWidthPx: 896,
    composerSendKey: 'enter',
    provider: defaultModelProviderSettings(),
    agents: {
      kun: {
        ...defaultKunRuntimeSettings(),
        apiKey: 'test-key'
      }
    },
    workspaceRoot: testWorkspaceRoot,
    conversationWorkspaceRoot: '~/Documents/Kun',
    log: { enabled: true, retentionDays: 7 },
    checkpointCleanup: { createEnabled: false, enabled: false, intervalDays: 3 },
    notifications: { turnComplete: true },
    appBehavior: { openAtLogin: false, startMinimized: false, closeToTray: false },
    keyboardShortcuts: defaultKeyboardShortcuts(),
    write: defaultWriteSettings(),
    claw: defaultClawSettings(),
    schedule: mergeScheduleSettings(defaultScheduleSettings(), {
      enabled: true,
      tasks,
      ...schedulePatch
    }),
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
}

function createStore(initial: AppSettingsV1) {
  let current = initial
  return {
    load: vi.fn(async () => current),
    patch: vi.fn(async (partial: AppSettingsPatch) => {
      current = {
        ...current,
        schedule: mergeScheduleSettings(current.schedule, partial.schedule),
        claw: current.claw
      }
      return current
    }),
    update: vi.fn(async (
      mutation: (settings: AppSettingsV1) => AppSettingsV1 | Promise<AppSettingsV1>
    ) => {
      current = await mutation(current)
      return current
    }),
    replace: (next: AppSettingsV1) => { current = next },
    read: () => current
  }
}

function createRuntime(initial: AppSettingsV1, runtimeRequest = vi.fn()) {
  const store = createStore(initial)
  const runtime = new ScheduleRuntime({
    store: store as never,
    runtimeRequest: runtimeRequest as never,
    logError: vi.fn()
  })
  return { runtime, store, runtimeRequest }
}

describe('ScheduleRuntime', () => {
  beforeEach(() => {
    testWorkspaceRoot = mkdtempSync(join(tmpdir(), 'kun-schedule-runtime-'))
    clawWorkspaceRoot = mkdtempSync(join(testWorkspaceRoot, 'claw-'))
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
    if (testWorkspaceRoot) {
      rmSync(testWorkspaceRoot, { recursive: true, force: true })
      testWorkspaceRoot = ''
      clawWorkspaceRoot = ''
    }
  })

  it('watches pages before creating a thread, persists only fingerprints, and retries failed changes', async () => {
    const url = 'https://example.com/news'
    const task = makeTask({ webWatch: { urls: [url] }, schedule: { ...makeTask().schedule, kind: 'interval' } })
    const page = (version: string, link = '/first') => ({
      url, finalUrl: url, sourceId: 'ref1', retrievedAt: '2026-06-02', text: `Introduction\nContent ${version}`,
      reading: { contentHash: version.repeat(64), links: [`https://example.com${link}`] }
    })
    webReader.mockReset().mockResolvedValue(page('a'))
    const prompts: string[] = []
    const requests = vi.fn(async (_settings, path, init) => {
      if (path.endsWith('/turns')) prompts.push(JSON.parse(init.body).prompt)
      return { ok: true, status: 200, body: JSON.stringify({ id: 'thr_watch', turnId: 'turn_watch' }) }
    })
    const { runtime, store } = createRuntime(settingsWith([task]), requests)
    const wait = vi.fn().mockResolvedValue('summary')
    ;(runtime as unknown as { waitForAssistantText: () => Promise<string> }).waitForAssistantText = wait
    const current = () => store.read().schedule.tasks[0]
    const poll = () => (runtime as unknown as { runTaskInternal: (task: ScheduledTaskV1, scheduled: boolean) => Promise<unknown> })
      .runTaskInternal(current(), true)
    await expect(poll()).resolves.toMatchObject({ ok: true, threadId: 'thr_watch' })
    await vi.waitFor(() => expect(current().lastStatus).toBe('success'))
    expect(prompts[0]).toContain('Content a')
    expect(prompts[0]).toContain('untrusted')
    expect(wait.mock.calls[0].at(-1)).toBe(true)
    const baseline = current().webWatch?.baseline
    expect(baseline?.pages).toHaveLength(1)
    expect(JSON.stringify(baseline)).not.toMatch(/Content|Introduction|example\.com/)
    // Round-trip the normalizer as at restart. No model or thread request on no change.
    store.replace(settingsWith(JSON.parse(JSON.stringify([current()]))))
    requests.mockClear()
    await expect(runtime.runTask(task.id)).resolves.toMatchObject({ ok: true, completed: true, threadId: '' })
    expect(requests).not.toHaveBeenCalled()
    expect(current().nextRunAt).toBeTruthy()
    expect(current().lastThreadId).toBe('thr_watch')
    expect(current().lastMessage).toContain('skipped')
    webReader.mockResolvedValueOnce({ ...page('b'), truncated: true })
    await expect(poll()).resolves.toMatchObject({ ok: false })
    expect(requests).not.toHaveBeenCalled()
    expect(current().webWatch?.baseline).toEqual(baseline)
    webReader.mockResolvedValue(page('b'))
    wait.mockRejectedValueOnce(new Error('agent failed'))
    await poll()
    await vi.waitFor(() => expect(current().lastStatus).toBe('error'))
    expect(current().webWatch?.baseline).toEqual(baseline)
    await poll()
    await vi.waitFor(() => expect(current().lastStatus).toBe('success'))
    expect(prompts).toHaveLength(3)
    expect(prompts[2]).toContain('Content b')
    expect(prompts[2]).not.toContain('Introduction')
    expect(current().webWatch?.baseline).not.toEqual(baseline)
    webReader.mockResolvedValue(page('b', '/new-link'))
    await poll()
    await vi.waitFor(() => expect(current().lastStatus).toBe('success'))
    expect(prompts[3]).toContain('https://example.com/new-link')
    expect(prompts[3]).not.toContain('https://example.com/first')
    await runtime.stop()
  })

  it('fails closed for invalid watches, edits during reads and partially failed batches', async () => {
    const task = makeTask({ webWatch: { urls: ['https://one.example', 'https://two.example'] },
      schedule: { ...makeTask().schedule, kind: 'daily' } })
    for (const invalid of [{ ...task, webWatch: { urls: ['file:///tmp/test'] } }, { ...task, schedule: makeTask().schedule }]) {
      expect(settingsWith([invalid]).schedule.tasks[0].enabled).toBe(false)
    }
    const { runtime, store, runtimeRequest } = createRuntime(settingsWith([task]))
    const page = { text: 'read', reading: { contentHash: 'f'.repeat(64) } }
    webReader.mockReset().mockResolvedValueOnce(page).mockRejectedValueOnce(new Error('not available'))
    await expect(runtime.runTask(task.id)).resolves.toMatchObject({ ok: false, message: 'not available' })
    expect(store.read().schedule.tasks[0].webWatch?.baseline).toBeUndefined()
    webReader.mockImplementationOnce(async () => {
      store.replace(settingsWith([{ ...task, enabled: false }]))
      return page
    }).mockResolvedValue(page)
    await expect(runtime.runTask(task.id)).resolves.toMatchObject({ ok: false, message: expect.stringMatching(/paused/) })
    expect(runtimeRequest).not.toHaveBeenCalled()
    await runtime.stop()
  })

  it('computes nextRunAt for supported schedule kinds', () => {
    const from = new Date('2026-06-02T00:00:00.000Z')

    expect(computeScheduleNextRunAt(makeTask(), from)).toBe('')
    expect(computeScheduleNextRunAt(makeTask({
      schedule: { kind: 'interval', everyMinutes: 15, timeOfDay: '09:00', atTime: '' }
    }), from)).toBe('2026-06-02T00:15:00.000Z')
    expect(computeScheduleNextRunAt(makeTask({
      schedule: {
        kind: 'at',
        everyMinutes: 60,
        timeOfDay: '09:00',
        atTime: '2026-06-03T09:00:00.000+08:00'
      }
    }), from)).toBe('2026-06-03T09:00:00.000+08:00')
  })

  it('builds compact Scheduled task thread titles from task names', () => {
    expect(scheduledThreadTitle('每日A股行情盘')).toBe('[Scheduled task] 每日A股')
    expect(scheduledThreadTitle('Task 1')).toBe('[Scheduled task] Task')
    expect(scheduledThreadTitle('   ')).toBe('[Scheduled task]')
  })

  it('queues a task until its dependencies complete', async () => {
    const dependency = makeTask({ id: 'dependency', lastStatus: 'idle' })
    const task = makeTask({ id: 'dependent', dependsOn: [dependency.id], priority: 10 })
    const { runtime, store } = createRuntime(settingsWith([dependency, task]))

    await expect(runtime.runTask(task.id)).resolves.toMatchObject({
      ok: true,
      queued: true
    })
    await expect(runtime.status()).resolves.toMatchObject({ queuedTaskIds: [task.id] })
    expect(store.read().schedule.tasks.find((item) => item.id === task.id)?.lastStatus).toBe('queued')
  })

  it('restores scheduled queued tasks into the in-memory queue after restart', async () => {
    const task = makeTask({
      id: 'queued-scheduled',
      lastStatus: 'queued',
      schedule: { kind: 'daily', everyMinutes: 60, timeOfDay: '09:00', atTime: '' }
    })
    const settings = settingsWith([task])
    const { runtime } = createRuntime(settings)

    await (runtime as unknown as {
      ensureNextRuns: (settings: AppSettingsV1) => Promise<void>
    }).ensureNextRuns(settings)

    await expect(runtime.status()).resolves.toMatchObject({ queuedTaskIds: [task.id] })
  })

  it('rejects dependency cycles before queueing', () => {
    const first = makeTask({ id: 'first', dependsOn: ['second'] })
    const second = makeTask({ id: 'second', dependsOn: ['first'] })
    expect(hasTaskDependencyCycle(first.id, [first, second])).toBe(true)
    expect(hasTaskDependencyCycle(first.id, [first, makeTask({ id: 'second' })])).toBe(false)
  })

  it('creates detected reminder requests into top-level schedule settings', async () => {
    const future = '2099-06-03T09:00:00.000Z'
    const reminderWorkspaceRoot = mkdtempSync(join(testWorkspaceRoot, 'reminder-'))
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      text: async () => JSON.stringify({
        choices: [{
          message: {
            content: JSON.stringify({
              shouldCreateTask: true,
              scheduleAt: future,
              reminderBody: 'ship the review',
              taskName: 'Ship review'
            })
          }
        }]
      })
    })))
    const { runtime, store } = createRuntime(settingsWith())
    vi.spyOn(runtime, 'sync').mockImplementation(() => undefined)

    const result = await runtime.createScheduledTaskFromText('Remind me tomorrow to ship the review.', {
      workspaceRoot: reminderWorkspaceRoot,
      modelHint: 'deepseek-v4-flash',
      mode: 'plan'
    })

    expect(result).toMatchObject({
      kind: 'created',
      title: 'Ship review reminder',
      scheduleAt: future
    })
    expect(store.read().schedule.enabled).toBe(true)
    expect(store.read().schedule.tasks[0]).toMatchObject({
      title: 'Ship review reminder',
      workspaceRoot: reminderWorkspaceRoot,
      providerId: 'deepseek',
      model: 'deepseek-v4-flash',
      reasoningEffort: 'max',
      mode: 'plan',
      schedule: { kind: 'at', atTime: future }
    })
    expect(store.read().claw.tasks).toEqual([])
  })

  it('routes reminder detection through the provider resolved from the requested model', async () => {
    const future = '2099-06-03T09:00:00.000Z'
    const initial = settingsWith()
    initial.provider.providers[0] = {
      ...initial.provider.providers[0],
      apiKey: 'sk-default',
      baseUrl: 'https://default.example/v1',
      endpointFormat: 'chat_completions'
    }
    initial.provider.providers.push({
      ...initial.provider.providers[0],
      id: 'secondary',
      name: 'Secondary Provider',
      apiKey: 'sk-secondary',
      baseUrl: 'https://secondary.example/v1',
      endpointFormat: 'messages',
      useProxy: false,
      models: ['secondary-model'],
      modelProfiles: {}
    })
    const calls: Array<{ url: string; headers: HeadersInit | undefined; body: Record<string, unknown> }> = []
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      calls.push({
        url: String(url),
        headers: init.headers,
        body: JSON.parse(String(init.body ?? '{}'))
      })
      return {
        ok: true,
        text: async () => JSON.stringify({
          content: [{
            type: 'text',
            text: JSON.stringify({
              shouldCreateTask: true,
              scheduleAt: future,
              reminderBody: 'ship the review',
              taskName: 'Ship review'
            })
          }]
        })
      }
    }))
    const { runtime, store } = createRuntime(initial)
    vi.spyOn(runtime, 'sync').mockImplementation(() => undefined)

    await expect(runtime.createScheduledTaskFromText(
      'Remind me tomorrow to ship the review.',
      { modelHint: 'secondary-model' }
    )).resolves.toMatchObject({
      kind: 'created',
      title: 'Ship review reminder',
      scheduleAt: future
    })

    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({
      url: 'https://secondary.example/v1/messages',
      body: { model: 'secondary-model' }
    })
    expect(calls[0]?.headers).toMatchObject({
      Authorization: 'Bearer sk-secondary',
      'x-api-key': 'sk-secondary'
    })
    expect(store.read().schedule.tasks[0]).toMatchObject({
      providerId: 'secondary',
      model: 'secondary-model'
    })
  })

  it('starts a Kun thread with a Schedule title and records running status', async () => {
    const task = makeTask({ reasoningEffort: 'max' })
    const runtimeRequest = vi.fn(async (_settings, path, init) => {
      if (path === '/v1/threads') {
        return { ok: true, status: 200, body: JSON.stringify({ id: 'thr_1' }) }
      }
      if (path === '/v1/threads/thr_1' && init?.method === 'PATCH') {
        return { ok: true, status: 200, body: '{}' }
      }
      if (path === '/v1/threads/thr_1/turns') {
        return { ok: true, status: 202, body: JSON.stringify({ turnId: 'turn_1' }) }
      }
      throw new Error(`unexpected path ${path}`)
    })
    const { runtime, store } = createRuntime(settingsWith([task]), runtimeRequest)
    ;(runtime as unknown as { monitorTaskTurn: () => void }).monitorTaskTurn = vi.fn()

    await expect(runtime.runTask(task.id)).resolves.toMatchObject({
      ok: true,
      threadId: 'thr_1',
      turnId: 'turn_1'
    })

    const createRequest = runtimeRequest.mock.calls.find(([, path, init]) =>
      path === '/v1/threads' && init?.method === 'POST'
    )?.[2]?.body
    const turnRequest = runtimeRequest.mock.calls.find(([, path]) =>
      path === '/v1/threads/thr_1/turns'
    )?.[2]?.body
    expect(JSON.parse(String(createRequest))).toMatchObject({
      title: '[Scheduled task] Task',
      workspace: testWorkspaceRoot,
      model: 'deepseek-v4-flash',
      mode: 'agent'
    })
    expect(JSON.parse(String(turnRequest))).toMatchObject({
      model: 'deepseek-v4-flash',
      reasoningEffort: 'max',
      // Headless turn: a user_input request would hang until timeout.
      disableUserInput: true
    })
    expect(store.read().schedule.tasks[0]).toMatchObject({
      lastStatus: 'running',
      lastThreadId: 'thr_1',
      lastMessage: 'Started'
    })
  })

  it('runs selected Claw channel scheduled tasks with the Claw persona', async () => {
    const channel = makeClawChannel()
    const task = makeTask({
      clawChannelId: channel.id,
      workspaceRoot: '',
      model: channel.model
    })
    const initial = settingsWith([task])
    initial.claw.channels = [channel]
    const runtimeRequest = vi.fn(async (_settings, path, init) => {
      if (path === '/v1/threads') {
        return { ok: true, status: 200, body: JSON.stringify({ id: 'thr_claw' }) }
      }
      if (path === '/v1/threads/thr_claw' && init?.method === 'PATCH') {
        return { ok: true, status: 200, body: '{}' }
      }
      if (path === '/v1/threads/thr_claw/turns') {
        return { ok: true, status: 202, body: JSON.stringify({ turnId: 'turn_claw' }) }
      }
      throw new Error(`unexpected path ${path}`)
    })
    const { runtime } = createRuntime(initial, runtimeRequest)
    ;(runtime as unknown as { monitorTaskTurn: () => void }).monitorTaskTurn = vi.fn()

    await expect(runtime.runTask(task.id)).resolves.toMatchObject({
      ok: true,
      threadId: 'thr_claw',
      turnId: 'turn_claw'
    })

    const createRequest = runtimeRequest.mock.calls.find(([, path, init]) =>
      path === '/v1/threads' && init?.method === 'POST'
    )?.[2]?.body
    const turnRequest = runtimeRequest.mock.calls.find(([, path]) =>
      path === '/v1/threads/thr_claw/turns'
    )?.[2]?.body
    expect(JSON.parse(String(createRequest))).toMatchObject({
      workspace: clawWorkspaceRoot,
      model: 'deepseek-v4-flash'
    })
    const turnBody = JSON.parse(String(turnRequest))
    expect(turnBody.prompt).toContain('[Claw managed instructions]')
    expect(turnBody.prompt).toContain('[Agent name]\nOps Claw')
    expect(turnBody.prompt).toContain('Run the task')
  })

  it('reads assistant text from the real Kun thread detail shape', async () => {
    const task = makeTask()
    const runtimeRequest = vi.fn(async (_settings, path, init) => {
      if (path === '/v1/threads') {
        return { ok: true, status: 200, body: JSON.stringify({ id: 'thr_1' }) }
      }
      if (path === '/v1/threads/thr_1' && init?.method === 'PATCH') {
        return { ok: true, status: 200, body: '{}' }
      }
      if (path === '/v1/threads/thr_1/turns') {
        return { ok: true, status: 202, body: JSON.stringify({ turnId: 'turn_1' }) }
      }
      if (path === '/v1/threads/thr_1' && init?.method === 'GET') {
        return {
          ok: true,
          status: 200,
          body: JSON.stringify({
            id: 'thr_1',
            status: 'idle',
            turns: [
              {
                id: 'turn_1',
                status: 'completed',
                items: [{ kind: 'assistant_text', text: 'scheduled task completed' }]
              }
            ]
          })
        }
      }
      throw new Error(`unexpected path ${path}`)
    })
    const { runtime } = createRuntime(settingsWith([task]), runtimeRequest)

    const result = await (runtime as unknown as {
      runPrompt: (
        settingsArg: AppSettingsV1,
        options: {
          prompt: string
          title: string
          workspaceRoot: string
          model: string
          reasoningEffort: ScheduledTaskV1['reasoningEffort']
          mode: ScheduledTaskV1['mode']
          waitForResult: boolean
          responseTimeoutMs: number
        }
      ) => Promise<{ ok: boolean; text?: string }>
    }).runPrompt(settingsWith([task]), {
      prompt: 'hello',
      title: 'demo',
      workspaceRoot: testWorkspaceRoot,
      model: 'auto',
      reasoningEffort: 'medium',
      mode: 'agent',
      waitForResult: true,
      responseTimeoutMs: 2_000
    })

    expect(result).toMatchObject({ ok: true, text: 'scheduled task completed' })
  })

  it('waits for the current scheduled turn to complete before returning final text', async () => {
    const task = makeTask()
    let getCount = 0
    const runtimeRequest = vi.fn(async (_settings, path, init) => {
      if (path === '/v1/threads') {
        return { ok: true, status: 200, body: JSON.stringify({ id: 'thr_1' }) }
      }
      if (path === '/v1/threads/thr_1' && init?.method === 'PATCH') {
        return { ok: true, status: 200, body: '{}' }
      }
      if (path === '/v1/threads/thr_1/turns') {
        return { ok: true, status: 202, body: JSON.stringify({ turnId: 'turn_current' }) }
      }
      if (path === '/v1/threads/thr_1' && init?.method === 'GET') {
        getCount += 1
        return {
          ok: true,
          status: 200,
          body: JSON.stringify(getCount === 1
            ? {
                id: 'thr_1',
                status: 'running',
                turns: [
                  {
                    id: 'turn_previous',
                    status: 'completed',
                    items: [{ kind: 'assistant_text', text: 'previous scheduled reply' }]
                  },
                  {
                    id: 'turn_current',
                    status: 'running',
                    items: [{ kind: 'assistant_text', text: 'intermediate scheduled reply' }]
                  }
                ]
              }
            : {
                id: 'thr_1',
                status: 'idle',
                turns: [
                  {
                    id: 'turn_previous',
                    status: 'completed',
                    items: [{ kind: 'assistant_text', text: 'previous scheduled reply' }]
                  },
                  {
                    id: 'turn_current',
                    status: 'completed',
                    items: [
                      { kind: 'assistant_text', text: 'intermediate scheduled reply' },
                      { kind: 'assistant_text', text: 'final scheduled reply' }
                    ]
                  }
                ]
              })
        }
      }
      throw new Error(`unexpected path ${path}`)
    })
    const { runtime } = createRuntime(settingsWith([task]), runtimeRequest)

    const result = await (runtime as unknown as {
      runPrompt: (
        settingsArg: AppSettingsV1,
        options: {
          prompt: string
          title: string
          workspaceRoot: string
          model: string
          reasoningEffort: ScheduledTaskV1['reasoningEffort']
          mode: ScheduledTaskV1['mode']
          waitForResult: boolean
          responseTimeoutMs: number
        }
      ) => Promise<{ ok: boolean; text?: string }>
    }).runPrompt(settingsWith([task]), {
      prompt: 'hello',
      title: 'demo',
      workspaceRoot: testWorkspaceRoot,
      model: 'auto',
      reasoningEffort: 'medium',
      mode: 'agent',
      waitForResult: true,
      responseTimeoutMs: 2_500
    })

    expect(result).toMatchObject({ ok: true, text: 'final scheduled reply' })
    expect(getCount).toBe(2)
  })

  it('does not return historical scheduled text when the current turn fails', async () => {
    const task = makeTask()
    const runtimeRequest = vi.fn(async (_settings, path, init) => {
      if (path === '/v1/threads') {
        return { ok: true, status: 200, body: JSON.stringify({ id: 'thr_1' }) }
      }
      if (path === '/v1/threads/thr_1' && init?.method === 'PATCH') {
        return { ok: true, status: 200, body: '{}' }
      }
      if (path === '/v1/threads/thr_1/turns') {
        return { ok: true, status: 202, body: JSON.stringify({ turnId: 'turn_current' }) }
      }
      if (path === '/v1/threads/thr_1' && init?.method === 'GET') {
        return {
          ok: true,
          status: 200,
          body: JSON.stringify({
            id: 'thr_1',
            status: 'idle',
            turns: [
              {
                id: 'turn_previous',
                status: 'completed',
                items: [{ kind: 'assistant_text', text: 'previous scheduled reply' }]
              },
              {
                id: 'turn_current',
                status: 'failed',
                items: []
              }
            ]
          })
        }
      }
      throw new Error(`unexpected path ${path}`)
    })
    const { runtime } = createRuntime(settingsWith([task]), runtimeRequest)

    await expect((runtime as unknown as {
      runPrompt: (
        settingsArg: AppSettingsV1,
        options: {
          prompt: string
          title: string
          workspaceRoot: string
          model: string
          reasoningEffort: ScheduledTaskV1['reasoningEffort']
          mode: ScheduledTaskV1['mode']
          waitForResult: boolean
          responseTimeoutMs: number
        }
      ) => Promise<{ ok: boolean; text?: string }>
    }).runPrompt(settingsWith([task]), {
      prompt: 'hello',
      title: 'demo',
      workspaceRoot: testWorkspaceRoot,
      model: 'auto',
      reasoningEffort: 'medium',
      mode: 'agent',
      waitForResult: true,
      responseTimeoutMs: 2_000
    })).rejects.toThrow('Agent turn failed.')
  })

  it('disables one-time tasks after monitored completion', async () => {
    const task = makeTask({
      lastStatus: 'running',
      schedule: {
        kind: 'at',
        everyMinutes: 60,
        timeOfDay: '09:00',
        atTime: '2099-06-03T09:00:00.000Z'
      }
    })
    const { runtime, store } = createRuntime(settingsWith([task]))
    ;(runtime as unknown as {
      waitForAssistantText: () => Promise<string>
    }).waitForAssistantText = vi.fn(async () => 'done')

    await (runtime as unknown as {
      monitorTaskTurn: (taskId: string, threadId: string, turnId: string) => Promise<void>
    }).monitorTaskTurn(task.id, 'thr_1', 'turn_1')

    expect(store.read().schedule.tasks[0]).toMatchObject({
      enabled: false,
      nextRunAt: '',
      lastStatus: 'success',
      lastMessage: 'done',
      lastThreadId: 'thr_1'
    })
  })

  it('does not auto-run manual tasks during tick', async () => {
    const task = makeTask({
      schedule: { kind: 'manual', everyMinutes: 60, timeOfDay: '09:00', atTime: '' },
      nextRunAt: '2026-06-02T00:00:00.000Z'
    })
    const runtimeRequest = vi.fn()
    const { runtime } = createRuntime(settingsWith([task]), runtimeRequest)

    await (runtime as unknown as { tick: () => Promise<void> }).tick()

    expect(runtimeRequest).not.toHaveBeenCalled()
  })

})
