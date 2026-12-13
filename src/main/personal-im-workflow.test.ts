import { controlIm, routeIm } from './personal-im-commands'
import type { PersonalImConnection } from './personal-agent-im-store'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { normalizeAppSettings, normalizeWorkflow, type AppSettingsV1, type WorkflowV1 } from '../shared/app-settings'
import { describeImWorkflow, IM_WORKFLOW_TIMEOUT_MS, runImWorkflow, simulateImWorkflow } from './personal-im-workflow'
import { createWorkflowRuntime, type WorkflowRuntime } from './workflow-runtime'

const runtimes: WorkflowRuntime[] = []
afterEach(async () => {
  vi.useRealTimers()
  await Promise.all(runtimes.splice(0).map((runtime) => runtime.stop()))
})

function report(id = 'weekly', template = '周报：{{text}}'): WorkflowV1 {
  return normalizeWorkflow({
    id, name: '周报', enabled: true, callableByAgent: true,
    nodes: [
      { id: 'trigger', type: 'manual-trigger', config: {} },
      { id: 'template', type: 'template', config: { template, outputMode: 'text' } },
      { id: 'output', type: 'output', config: { mode: 'auto' } }
    ],
    connections: [
      { id: 'e1', source: 'trigger', target: 'template' },
      { id: 'e2', source: 'template', target: 'output' }
    ]
  } as unknown as Partial<WorkflowV1>, 0, '2026-10-05T00:00:00.000Z')
}

function fixture(...workflows: WorkflowV1[]) {
  let current = normalizeAppSettings({ workflow: { enabled: true, workflows } } as AppSettingsV1)
  const store = {
    load: vi.fn(async () => current),
    update: vi.fn(async (mutation: (settings: AppSettingsV1) => AppSettingsV1 | Promise<AppSettingsV1>) => {
      current = await mutation(current)
      return current
    })
  }
  const withModelCredentials = vi.fn(async () => { throw new Error('IM must not load model credentials') })
  const runtimeRequest = vi.fn()
  const runtime = createWorkflowRuntime({ store: store as never, logError: vi.fn(), runtimeRequest, withModelCredentials })
  runtimes.push(runtime)
  return { runtime, store, runtimeRequest, withModelCredentials, settings: () => current.workflow, replace: (...replacements: WorkflowV1[]) => {
    current = { ...current, workflow: { ...current.workflow, workflows: replacements } }
  } }
}

const allow = async () => true

describe('IM workflow policy and simulation', () => {
  it('simulates text without mutating the workflow or interpreting input as a template', () => {
    const workflow = report()
    const before = structuredClone(workflow)
    expect(simulateImWorkflow(workflow, '{{$env.key}}')).toEqual({ output: '周报：{{$env.key}}' })
    expect(simulateImWorkflow(workflow, '')).toEqual({ output: '周报：' })
    expect(workflow).toEqual(before)
  })

  it('does not bind the display name, position, or history', () => {
    const workflow = report()
    const digest = describeImWorkflow(workflow)!.digest
    workflow.name = '周报（新标题）'
    workflow.nodes[1].name = '新节点名'
    workflow.nodes[1].position.x += 5
    workflow.runs.push({ id: 'saved', trigger: 'im', status: 'success', startedAt: '', finishedAt: '', message: '', nodeResults: [] })
    expect(describeImWorkflow(workflow)).toEqual({ id: 'weekly', name: workflow.name, digest })
  })

  it.each(['http', 'code', 'sub-workflow', 'loop', 'custom'])('rejects even an unreachable %s node', (type) => {
    const workflow = report()
    workflow.nodes.push({ ...workflow.nodes[1], id: 'unsafe', type } as WorkflowV1['nodes'][number])
    expect(describeImWorkflow(workflow)).toBeNull()
  })

  it.each(['{{$env.KEY}}', '{{process.env.KEY}}', '{{text.toUpperCase()}}', '{{json.constructor}}', '{{$nodes.trigger.text}}'])('rejects the unsupported template %s', (template) => {
    expect(describeImWorkflow(report('weekly', template))).toBeNull()
  })

  it('rejects a workflow with a configured secret even if unused', () => {
    const workflow = report()
    workflow.env.push({ key: 'KEY', value: 'placeholder', type: 'secret' })
    expect(describeImWorkflow(workflow)).toBeNull()
  })

  it('rejects cyclic graphs', () => {
    const workflow = report()
    workflow.connections[1].target = 'template'
    expect(describeImWorkflow(workflow)).toBeNull()
  })

  it('rejects graphs over the step limit', () => {
    const workflow = report()
    const template = workflow.nodes[1]
    workflow.nodes = [workflow.nodes[0], ...Array.from({ length: 24 }, (_, i) => ({ ...template, id: `t${i}` }))]
    workflow.connections = workflow.nodes.slice(1).map((node, i) => ({
      id: `e${i}`, source: workflow.nodes[i].id, target: node.id, sourceHandle: 'out', targetHandle: 'in'
    }))
    expect(describeImWorkflow(workflow)).toBeNull()
  })

  it('requires non-blank text for a required command argument', () => {
    const workflow = report('weekly', '周报：{{json.summary}}')
    const trigger = workflow.nodes[0]
    if (trigger.type !== 'manual-trigger') throw new Error('Fixture has no manual trigger')
    trigger.config.inputSchema = [{ key: 'summary', required: true, type: 'text', label: '', description: '', options: [], defaultValue: '' }]
    expect(() => simulateImWorkflow(workflow, '   ')).toThrow('Missing required IM workflow input: summary')
    expect(simulateImWorkflow(workflow, '完成发布')).toEqual({ output: '周报：完成发布' })
  })

  it('evaluates both branches of a safe text condition', () => {
    const workflow = normalizeWorkflow({
      id: 'conditional', enabled: true, callableByAgent: true,
      nodes: [
        { id: 'trigger', type: 'manual-trigger', config: {} },
        { id: 'condition', type: 'condition', config: { leftExpr: 'text', operator: 'isEmpty', rightValue: '' } },
        { id: 'empty', type: 'output', config: { mode: 'text', textTemplate: '没有内容' } },
        { id: 'present', type: 'output', config: { mode: 'text', textTemplate: '周报：{{json.text}}' } }
      ],
      connections: [
        { id: 'start', source: 'trigger', target: 'condition' },
        { id: 'true', source: 'condition', sourceHandle: 'true', target: 'empty' },
        { id: 'false', source: 'condition', sourceHandle: 'false', target: 'present' }
      ]
    } as unknown as Partial<WorkflowV1>, 0, '2026-10-05T00:00:00.000Z')
    expect(simulateImWorkflow(workflow, '')).toEqual({ output: '没有内容' })
    expect(simulateImWorkflow(workflow, '完成发布')).toEqual({ output: '周报：完成发布' })
  })
})

describe('IM workflow host execution', () => {
  it('runs the bound ID instead of the first same-name workflow and persists actual node results', async () => {
    const intended = report('intended')
    const { runtime, settings, withModelCredentials, runtimeRequest } = fixture(report('same-name', 'wrong'), intended)
    const result = await runImWorkflow(runtime, describeImWorkflow(intended)!, '完成发布', allow)
    expect(result).toEqual({ runId: expect.any(String), output: '周报：完成发布' })
    expect(settings().workflows[0].runs).toEqual([])
    expect(settings().workflows[1].runs).toEqual([expect.objectContaining({
      id: result.runId, trigger: 'im', status: 'success', nodeResults: [
        expect.objectContaining({ nodeId: 'trigger', status: 'success' }),
        expect.objectContaining({ nodeId: 'template', outputJson: '{"text":"周报：完成发布"}' }),
        expect.objectContaining({ nodeId: 'output', status: 'success' })
      ]
    })])
    expect(withModelCredentials).not.toHaveBeenCalled()
    expect(runtimeRequest).not.toHaveBeenCalled()
  })

  it.each(['enabled', 'callableByAgent'] as const)('refuses a previously bound workflow when %s is turned off', async (flag) => {
    const workflow = report()
    const binding = describeImWorkflow(workflow)!
    const { runtime, settings, store } = fixture({ ...workflow, [flag]: false })
    await expect(runImWorkflow(runtime, binding, '内容', allow)).rejects.toThrow('disabled')
    expect(store.update).not.toHaveBeenCalled()
    expect(settings().workflows[0].runs).toEqual([])
  })

  it('never resolves a missing ID by display name', async () => {
    const { runtime, store } = fixture(report())
    await expect(runImWorkflow(runtime, { ...describeImWorkflow(report())!, id: '周报' }, '内容', allow)).rejects.toThrow('missing')
    expect(store.update).not.toHaveBeenCalled()
  })

  it('rejects a definition edit while the start write is queued', async () => {
    const workflow = report()
    const { runtime, store, replace, settings } = fixture(workflow)
    const update = store.update.getMockImplementation()!
    store.update.mockImplementationOnce((mutation) => {
      replace(report('weekly', 'edited {{text}}'))
      return update(mutation)
    })
    await expect(runImWorkflow(runtime, describeImWorkflow(workflow)!, '内容', allow)).rejects.toThrow('definition changed')
    expect(settings().workflows[0].runs).toEqual([])
  })

  it('blocks a graph replacement after start was recorded but before any node executes', async () => {
    const workflow = report()
    const { runtime, settings } = fixture(workflow)
    const authorize = vi.fn(allow).mockResolvedValueOnce(true).mockImplementationOnce(async () => {
      const template = settings().workflows[0].nodes[1]
      if (template.type !== 'template') throw new Error('Fixture has no template')
      template.config.template = 'changed {{text}}'
      return true
    })
    await expect(runImWorkflow(runtime, describeImWorkflow(workflow)!, '内容', authorize)).rejects.toThrow('definition changed')
    expect(settings().workflows[0].runs[0]).toMatchObject({ status: 'error', nodeResults: [] })
  })

  it('rejects a stale digest before accepting a run', async () => {
    const { runtime, store } = fixture(report('weekly', 'edited {{text}}'))
    await expect(runImWorkflow(runtime, describeImWorkflow(report())!, '内容', allow)).rejects.toThrow('definition changed')
    expect(store.update).not.toHaveBeenCalled()
  })

  it('fails closed without writing history if initial authorization is denied', async () => {
    const { runtime, store } = fixture(report())
    await expect(runImWorkflow(runtime, describeImWorkflow(report())!, '内容', async () => false)).rejects.toThrow('authorization denied')
    expect(store.update).not.toHaveBeenCalled()
  })

  it('records revocation after the start write without executing any node', async () => {
    const { runtime, settings } = fixture(report())
    const authorize = vi.fn(allow).mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    await expect(runImWorkflow(runtime, describeImWorkflow(report())!, '内容', authorize)).rejects.toThrow('authorization denied')
    expect(settings().workflows[0].runs[0]).toMatchObject({ status: 'error', nodeResults: [] })
  })

  it('withholds output on revocation after execution while retaining the true run result', async () => {
    const { runtime, settings } = fixture(report())
    const authorize = vi.fn(allow).mockResolvedValueOnce(true).mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    await expect(runImWorkflow(runtime, describeImWorkflow(report())!, '内容', authorize)).rejects.toThrow('authorization denied')
    expect(settings().workflows[0].runs[0]).toMatchObject({ status: 'success' })
  })

  it('rejects over-limit UTF-8 input before writing anything', async () => {
    const { runtime, store } = fixture(report())
    await expect(runImWorkflow(runtime, describeImWorkflow(report())!, '周'.repeat(1366), allow)).rejects.toThrow('input size limit')
    expect(store.update).not.toHaveBeenCalled()
  })

  it('bounds intermediate expansion and persists the failed node', async () => {
    const workflow = report('weekly', '{{text}}'.repeat(3))
    const { runtime, settings } = fixture(workflow)
    await expect(runImWorkflow(runtime, describeImWorkflow(workflow)!, 'x'.repeat(4096), allow)).rejects.toThrow('output size limit')
    expect(settings().workflows[0].runs[0]).toMatchObject({ status: 'error', nodeResults: [
      { nodeId: 'trigger', status: 'success' }, { nodeId: 'template', status: 'error', outputJson: '' }
    ] })
  })

  it('rejects a stale queued write after the caller has timed out', async () => {
    vi.useFakeTimers()
    const { runtime, store, settings } = fixture(report())
    const update = store.update.getMockImplementation()!
    let resume!: () => void
    const held = new Promise<void>((resolve) => { resume = resolve })
    store.update.mockImplementationOnce(async (mutation) => {
      await held
      return update(mutation)
    })
    try {
      const result = runImWorkflow(runtime, describeImWorkflow(report())!, '内容', allow)
      const assertion = expect(result).rejects.toThrow('timed out')
      await vi.advanceTimersByTimeAsync(0)
      expect(store.update).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(IM_WORKFLOW_TIMEOUT_MS)
      await assertion
      resume()
      await vi.advanceTimersByTimeAsync(0)
      expect((await runtime.status()).runningWorkflowIds).toEqual([])
      expect(settings().workflows[0].runs).toEqual([])
    } finally {
      resume()
    }
  })

  it('times out a stalled authorization check before persisting anything', async () => {
    vi.useFakeTimers()
    const { runtime, store } = fixture(report())
    const result = runImWorkflow(runtime, describeImWorkflow(report())!, '内容', () => new Promise<boolean>(() => {}))
    const assertion = expect(result).rejects.toThrow('timed out')
    await vi.advanceTimersByTimeAsync(IM_WORKFLOW_TIMEOUT_MS)
    await assertion
    expect(store.update).not.toHaveBeenCalled()
  })
})

it('reserves one weekly run before ten concurrent replays and rejects replay after a restart or policy change', async () => {
  const f = fixture(report())
  const c: PersonalImConnection = { id: 'a', roomId: 'room', cardId: 'card', ownerId: 'owner', agentId: 'agent', enabled: true,
    provider: 'feishu', delivery: { chatId: 'chat', cursor: 0, sentIds: [], uncertainIds: [], attentionIds: [] } }
  const send = vi.fn(async (_text: string) => {})
  const host = { connections: [c], active: () => c.enabled, settings: f.store.load, save: async () => {}, runtime: f.runtime, send,
    api: async <T>(path: string) => (path === '/libraries' ? { libraries: [] } : { active: true }) as T }
  const options = await controlIm(c, { connectionId: 'a', action: 'options' }, host)
  const { id, digest } = options.workflows[0]
  const policy = { ...options.policy, commands: true, bindings: [{ id, digest, command: '/周报' }] }
  await controlIm(c, { connectionId: 'a', action: 'configure', policy }, host)
  await Promise.all(Array.from({ length: 10 }, () => routeIm(c, 'first', '/周报 进展', host)))
  expect(send).toHaveBeenCalledExactlyOnceWith('周报：进展')
  expect(f.settings().workflows[0].runs[0].id).toBe(c.receipts?.[0].runId)
  expect(await routeIm(c, 'second', '/周报 第二周', host)).toBe(true)
  expect(f.settings().workflows[0].runs).toHaveLength(2)
  await routeIm(c, 'third', '/周报X', host)
  expect(send).toHaveBeenLastCalledWith('可用命令：/周报')
  const restored = structuredClone(c)
  restored.policy!.commands = false
  expect(await routeIm(restored, 'first', '/周报 进展', host)).toBe(true)
  expect(await routeIm(restored, 'new', '/周报 进展', host)).toBe(false)
  expect(f.settings().workflows[0].runs).toHaveLength(2)
})

it('does not deliver a knowledge result after permission is revoked', async () => {
  const f = fixture(report())
  const c: PersonalImConnection = { id: 'a', roomId: 'room', cardId: 'card', ownerId: 'owner', agentId: 'agent', enabled: true,
    provider: 'feishu', delivery: { chatId: 'chat', cursor: 0, sentIds: [], uncertainIds: [], attentionIds: [] },
    policy: { knowledge: true, selected: ['a','b'], allowed: ['a'], commands: false, bindings: [] } }
  const send = vi.fn()
  const host = { connections: [c], active: () => c.enabled, settings: f.store.load, save: async () => {}, send,
    api: async <T>(path: string, body?: unknown) => {
      if (path === '/knowledge') {
        expect(body).toEqual({ senderId: 'owner', mountIds: ['a'], query: 'Q' })
        c.policy = { ...c.policy!, allowed: [] }
        return { text: 'secret' } as T
      }
      return { active: true } as T
    } }
  expect(await routeIm(c, 'first', '/资料 Q', host)).toBe(true)
  expect(send).not.toHaveBeenCalled()
  expect(c.receipts?.[0].state).toBe('blocked')
})
