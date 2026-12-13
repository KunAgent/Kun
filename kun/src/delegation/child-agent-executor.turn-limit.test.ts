import { afterEach, describe, expect, it, vi } from 'vitest'
import { LocalToolHost } from '../adapters/tool/local-tool-host.js'
import { createImmutablePrefix } from '../cache/immutable-prefix.js'
import type { RuntimeTuningConfig } from '../config/kun-config.js'
import type { ModelClient, ModelRequest, ModelStreamChunk } from '../ports/model-client.js'
import { createChildAgentExecutor } from './child-agent-executor.js'

/** Never answers: every step reads one more distinct file, so only the step cap ends it. */
class EndlessDistinctReadsModel implements ModelClient {
  readonly provider = 'test'
  readonly model = 'endless-reads-model'
  requests = 0

  async *stream(): AsyncIterable<ModelStreamChunk> {
    this.requests += 1
    yield { kind: 'assistant_text_delta', text: `Checking file ${this.requests}.` }
    yield {
      kind: 'tool_call_complete',
      callId: `read_${this.requests}`,
      toolName: 'read',
      arguments: { path: `src/file_${this.requests}.ts` }
    }
    yield { kind: 'completed', stopReason: 'tool_calls' }
  }
}

const distinctReadTool = () => LocalToolHost.defineTool({
  name: 'read',
  description: 'read',
  inputSchema: { type: 'object', properties: { path: { type: 'string' } }, additionalProperties: false },
  policy: 'auto',
  sideEffect: 'read-only',
  execute: async (args) => ({ output: { path: args.path, content: 'export {}' } })
})

const worker = {
  kind: 'worker', teamId: 'team', managerThreadId: 'parent', label: 'Reviewer',
  lifecycle: 'ephemeral', control: 'manager'
} as const

function runWorker(options: {
  model: ModelClient
  maxSteps: number
  policy?: 'inherit' | 'readOnly'
  control?: 'manager' | 'user'
}) {
  const executor = createChildAgentExecutor({
    model: options.model,
    toolHost: new LocalToolHost({ tools: [distinctReadTool()] }),
    prefix: createImmutablePrefix({ systemPrompt: 'test' }),
    defaultModel: options.model.model,
    runtime: { turnLimits: { maxSteps: options.maxSteps, maxWallTimeMs: 3_600_000 } } as RuntimeTuningConfig
  })
  return executor({
    childId: 'child_review', parentThreadId: 'parent', parentTurnId: 'turn_parent',
    executionUnit: { ...worker, control: options.control ?? 'manager' },
    prompt: 'inspect the repository', workspace: '/workspace', model: options.model.model,
    toolPolicy: options.policy ?? 'readOnly', signal: new AbortController().signal
  })
}

describe('read-only worker reporting budget', () => {
  afterEach(() => vi.useRealTimers())

  it.each(['time', 'steps'] as const)('reserves a final answer before exhausting %s', async (limit) => {
    const reader = new EndlessDistinctReadsModel()
    const requests: ModelRequest[] = []
    // Admission timestamps and the loop clock must agree at the exact warning boundary.
    vi.useFakeTimers({ toFake: ['Date'] })
    const model: ModelClient = {
      provider: reader.provider, model: reader.model,
      async *stream(request) {
        requests.push(request)
        if (request.tools.length === 0) {
          yield { kind: 'assistant_text_delta', text: 'Partial review: two files inspected. Rest unverified.' }
          yield { kind: 'completed', stopReason: 'stop' }
          return
        }
        if (limit === 'time') vi.setSystemTime(Date.now() + (requests.length === 1 ? 56 : 2) * 60_000)
        yield* reader.stream()
      }
    }
    const result = await runWorker({ model, maxSteps: limit === 'steps' ? 3 : 8 })
    expect(result.summary).toContain('Rest unverified')
    expect(requests).toHaveLength(3)
    expect(requests[0].tools.map(tool => tool.name)).toContain('read')
    expect(JSON.stringify(requests[0].history)).not.toContain('worker-report-budget')
    expect(JSON.stringify(requests[1].history)).toContain('worker-report-budget')
    expect(requests[2].tools).toEqual([])
    expect(JSON.stringify(requests[2].history)).toContain('No tools remain')
    expect(reader.requests).toBe(2)
  })

  it.each([['inherit', 'manager'], ['readOnly', 'user']] as const)(
    'keeps the original hard step limit under %s policy and %s control', async (policy, control) => {
      const model = new EndlessDistinctReadsModel()
      await expect(runWorker({ model, maxSteps: 3, policy, control })).rejects.toMatchObject({
        failure: { code: 'turn_step_limit' }
      })
      expect(model.requests).toBe(3)
    })
})

describe('child agent turn budget stops', () => {
  it('names the step budget instead of reporting only the last sentence', async () => {
    const model = new EndlessDistinctReadsModel()
    const executor = createChildAgentExecutor({
      model,
      toolHost: new LocalToolHost({ tools: [distinctReadTool()] }),
      prefix: createImmutablePrefix({ systemPrompt: 'test' }),
      defaultModel: model.model,
      runtime: { turnLimits: { maxSteps: 3 } } as RuntimeTuningConfig
    })

    await expect(executor({
      childId: 'child_step_limit',
      parentThreadId: 'parent',
      parentTurnId: 'turn_parent',
      prompt: 'inspect every file',
      workspace: '/workspace',
      model: model.model,
      toolPolicy: 'inherit',
      signal: new AbortController().signal
    })).rejects.toMatchObject({
      name: 'ChildResultExecutionError',
      message: 'Child stopped: turn exceeded 3 model steps',
      failure: { source: 'runtime', code: 'turn_step_limit' },
      result: { summary: expect.stringContaining('Checking file') }
    })
    expect(model.requests).toBe(3)
  })

  it('gives an explore-profile worker the configured budget, not the Fast Context cap', async () => {
    // Regression: profile 'explore' used to select the four-step Fast Context
    // episode, so an ADE dispatch of Repository Explorer died at step 4 even
    // with a larger configured budget.
    const model = new EndlessDistinctReadsModel()
    const executor = createChildAgentExecutor({
      model,
      toolHost: new LocalToolHost({ tools: [distinctReadTool()] }),
      prefix: createImmutablePrefix({ systemPrompt: 'test' }),
      defaultModel: model.model,
      runtime: { turnLimits: { maxSteps: 6 } } as RuntimeTuningConfig
    })

    await expect(executor({
      childId: 'child_explore_steps',
      parentThreadId: 'parent',
      parentTurnId: 'turn_parent',
      prompt: 'trace the browser auto-open chain',
      workspace: '/workspace',
      model: model.model,
      profile: 'explore',
      toolPolicy: 'readOnly',
      signal: new AbortController().signal
    })).rejects.toMatchObject({
      message: 'Child stopped: turn exceeded 6 model steps',
      failure: { source: 'runtime', code: 'turn_step_limit' }
    })
    expect(model.requests).toBe(6)
  })
})
