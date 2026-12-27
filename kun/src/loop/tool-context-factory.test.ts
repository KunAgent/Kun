import { describe, expect, it, vi } from 'vitest'
import { createApprovalRequest } from '../domain/approval.js'
import type { ToolDispatchInput } from './turn-execution-types.js'
import { createToolExecutionContext } from './tool-context-factory.js'
import { createToolDiscoveryContext } from './tool-discovery-context-factory.js'

function dispatchInput(signal: AbortSignal): ToolDispatchInput {
  return {
    calls: [],
    threadId: 'thread_1',
    turnId: 'turn_1',
    workspace: '/workspace',
    clientSurface: 'gui',
    threadMode: 'agent',
    modelProviderId: 'provider_1',
    reasoningEffort: 'high',
    modelCapabilities: {
      id: 'model_1',
      inputModalities: ['text'],
      outputModalities: ['text'],
      supportsToolCalling: true,
      messageParts: ['text']
    },
    activeSkillIds: ['skill_1'],
    allowedToolNames: ['read'],
    toolProviderKinds: new Map(),
    approvalPolicy: 'always',
    sandboxMode: 'workspace-write',
    signal
  }
}

describe('createToolExecutionContext', () => {
  it('intersects discovery, caller and live scopes without restoring an empty grant', () => {
    const input = { ...dispatchInput(new AbortController().signal),
      memoryPolicy: { enabled: true, scopes: ['user', 'workspace', 'unknown'] } }
    const deps = { memoryEnabled: true, memoryScopes: ['project', 'workspace'],
      interactiveToolBridge: { awaitApproval: vi.fn(), awaitUserInput: vi.fn() } }
    const discovery = createToolDiscoveryContext(input, deps)
    expect(discovery.memoryPolicy).toEqual({ enabled: true, scopes: ['workspace'] })
    const captured = { ...input, memoryPolicy: discovery.memoryPolicy }
    for (const memoryScopes of [[], ['project'], ['unknown']]) {
      const live = { ...deps, memoryScopes }
      const denied = { enabled: false, scopes: [] }
      expect(createToolDiscoveryContext(input, live).memoryPolicy).toEqual(denied)
      expect(createToolExecutionContext(captured, live).memoryPolicy).toEqual(denied)
    }
    const expanded = { ...deps, memoryScopes: ['user', 'workspace', 'project'] }
    expect(createToolExecutionContext(captured, expanded).memoryPolicy).toEqual(discovery.memoryPolicy)
    expect(createToolExecutionContext({ ...input, memoryPolicy: { enabled: true, scopes: [] } }, expanded)
      .memoryPolicy).toEqual({ enabled: false, scopes: [] })
  })

  it.each([true, false])('preserves the same preview fence for discovery and execution: %s', (designPreviewOnly) => {
    const input = { ...dispatchInput(new AbortController().signal), designPreviewOnly }
    const deps = {
      memoryEnabled: false,
      interactiveToolBridge: {
        awaitApproval: async () => 'deny' as const,
        awaitUserInput: async () => ({ status: 'cancelled' as const })
      }
    }
    expect(createToolDiscoveryContext(input, deps).designPreviewOnly).toBe(designPreviewOnly || undefined)
    expect(createToolExecutionContext(input, deps).designPreviewOnly).toBe(designPreviewOnly || undefined)
  })

  it('builds a real approval and user-input execution context', async () => {
    const signal = new AbortController().signal
    const awaitApproval = vi.fn(async () => 'allow' as const)
    const awaitUserInput = vi.fn(async () => ({ status: 'submitted' as const, answers: [] }))
    const context = createToolExecutionContext(dispatchInput(signal), {
      memoryEnabled: true,
      blockedProviderIds: ['mcp:blocked'],
      blockedToolNames: ['blocked_tool'],
      blockedSkillIds: ['blocked_skill'],
      runtimeDataDir: '/runtime',
      fastContext: true,
      fastContextScopeId: 'parent_thread_1',
      fastContextTaskCount: 2,
      interactiveToolBridge: { awaitApproval, awaitUserInput }
    })
    const approval = createApprovalRequest({
      id: 'approval_1', threadId: 'thread_1', turnId: 'turn_1', toolName: 'read', summary: 'Read file'
    })

    await expect(context.awaitApproval(approval)).resolves.toBe('allow')
    await expect(context.awaitUserInput?.({
      id: 'input_1', itemId: 'item_input_1', prompt: 'Continue?', questions: []
    })).resolves.toEqual({ status: 'submitted', answers: [] })

    expect(context).toMatchObject({
      threadId: 'thread_1',
      turnId: 'turn_1',
      workspace: '/workspace',
      modelProviderId: 'provider_1',
      reasoningEffort: 'high',
      activeSkillIds: ['skill_1'],
      memoryPolicy: { enabled: true },
      approvalPolicy: 'always',
      sandboxMode: 'workspace-write',
      blockedProviderIds: ['mcp:blocked'],
      blockedToolNames: ['blocked_tool'],
      blockedSkillIds: ['blocked_skill'],
      fastContext: true,
      fastContextScopeId: 'parent_thread_1',
      fastContextTaskCount: 2
    })
    expect(awaitApproval).toHaveBeenCalledWith(expect.objectContaining({
      approval,
      approvalPolicy: 'always',
      sandboxMode: 'workspace-write',
      signal
    }))
    expect(awaitUserInput).toHaveBeenCalledWith(expect.objectContaining({
      threadId: 'thread_1', turnId: 'turn_1', signal
    }))
  })

  it('omits user input when the turn explicitly disables it', () => {
    const input = { ...dispatchInput(new AbortController().signal), userInputDisabled: true }
    const context = createToolExecutionContext(input, {
      memoryEnabled: false,
      interactiveToolBridge: {
        awaitApproval: async () => 'deny',
        awaitUserInput: async () => ({ status: 'cancelled' })
      }
    })

    expect(context.awaitUserInput).toBeUndefined()
  })

  it('keeps Design UI continuation metadata out of tool execution semantics', () => {
    const context = createToolExecutionContext({
      ...dispatchInput(new AbortController().signal),
      messageSource: 'design_continuation'
    }, {
      memoryEnabled: false,
      interactiveToolBridge: {
        awaitApproval: async () => 'deny',
        awaitUserInput: async () => ({ status: 'cancelled' })
      }
    })

    expect(context.messageSource).toBeUndefined()
  })
})
