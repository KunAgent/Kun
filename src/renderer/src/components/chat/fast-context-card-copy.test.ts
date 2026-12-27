import { describe, expect, it } from 'vitest'
import type { ChatBlock, ToolBlock } from '../../agent/types'
import {
  isBareSubagentToolName,
  isFastContextToolBlock,
  isRedundantBridgedFastContextBlock,
  readFastContextInputTasks,
  reconcileBridgedFastContextBlocks,
  resolveFastContextTaskTitle
} from './fast-context-card-copy'
import { parseDelegateDetail } from './subagent-call-card-support'

describe('fast-context-card-copy', () => {
  it('rejects bare tool names as titles', () => {
    expect(isBareSubagentToolName('fast_context')).toBe(true)
    expect(isBareSubagentToolName('explore_agent')).toBe(true)
    expect(isBareSubagentToolName('delegate_task')).toBe(true)
    expect(isBareSubagentToolName('Voice transcription flow')).toBe(false)
  })

  it('detects fast context tool blocks by tool name or profile', () => {
    const byName: ToolBlock = {
      kind: 'tool',
      id: 't1',
      createdAt: '2026-08-07T00:00:00.000Z',
      summary: 'fast_context',
      status: 'running',
      toolKind: 'tool_call',
      meta: { toolName: 'fast_context' }
    }
    expect(isFastContextToolBlock(byName)).toBe(true)

    const byProfile: ToolBlock = {
      ...byName,
      meta: { toolName: 'delegate_task' },
      detail: JSON.stringify({ profile: 'explore', title: 'Find tokens' })
    }
    expect(isFastContextToolBlock(byProfile)).toBe(true)
  })

  it('keeps a delegated explore role in its swarm without capturing internal lookups', () => {
    const block: ToolBlock = {
      kind: 'tool', id: 'inspect', createdAt: '2026-08-07T00:00:00.000Z',
      summary: 'Inspect layout', status: 'running', toolKind: 'tool_call',
      meta: { toolName: 'delegate_task', child: { childId: 'child', childProfile: 'explore' } }
    }
    expect(isFastContextToolBlock(block)).toBe(false)
    const saved = { ...block, meta: { toolName: 'delegate_task' } }
    expect(isFastContextToolBlock({ ...saved, detail: JSON.stringify({ profile: 'explore', launcher: 'delegate_task' }) })).toBe(false)
    expect(isFastContextToolBlock({ ...saved, detail: JSON.stringify({ profile: 'explore', launcher: 'fast_context' }) })).toBe(true)
    expect(isFastContextToolBlock({ ...block, meta: { ...block.meta, toolName: 'fast_context' } })).toBe(true)
  })

  it('resolves a human title and never falls back to fast_context', () => {
    expect(resolveFastContextTaskTitle({
      blockSummary: 'fast_context',
      fallback: 'Fast Context task'
    })).toBe('Fast Context task')

    expect(resolveFastContextTaskTitle({
      childLabel: undefined,
      title: undefined,
      query: 'Locate where save tokens is rendered',
      summary: 'found FloatingComposer.tsx',
      blockSummary: 'fast_context',
      fallback: 'Fast Context task'
    })).toBe('Locate where save tokens is rendered')

    expect(resolveFastContextTaskTitle({
      title: 'Token save label',
      query: 'longer query text',
      fallback: 'Fast Context task'
    })).toBe('Token save label')
  })

  it('recognizes bridged fast_context blocks across Claude, Codex, ACP, and Pi while ignoring foreign tools', () => {
    const base: ToolBlock = {
      kind: 'tool',
      id: 't1',
      createdAt: '2026-12-06T00:00:00.000Z',
      summary: 'fast_context',
      status: 'running',
      toolKind: 'tool_call'
    }
    expect(isBareSubagentToolName('mcp__kun__fast_context')).toBe(true)
    expect(isBareSubagentToolName('mcp:kun/fast_context')).toBe(true)
    expect(isFastContextToolBlock({ ...base, meta: { toolName: 'mcp__kun__fast_context' } })).toBe(true)
    expect(isFastContextToolBlock({ ...base, meta: { toolName: 'mcp:kun/fast_context' } })).toBe(true)
    expect(isFastContextToolBlock({ ...base, meta: { toolName: 'mcp:other/fast_context' } })).toBe(false)
    expect(isFastContextToolBlock({
      ...base,
      meta: {
        toolName: 'acp:other',
        toolPresentation: { version: 1, source: 'acp', kind: 'other', state: 'running', canCancel: false, name: 'mcp_kun-tools_fast_context' }
      }
    })).toBe(true)
    expect(isFastContextToolBlock({
      ...base,
      meta: {
        toolName: 'acp:other',
        toolPresentation: { version: 1, source: 'acp', kind: 'mcp', server: 'other', state: 'running', canCancel: false, name: 'fast_context' }
      }
    })).toBe(false)
    expect(isFastContextToolBlock({
      ...base,
      meta: { toolName: 'mcp__kun__fast_context', externalSubagent: { source: 'claude', agentId: 'a1' } as never }
    })).toBe(false)
  })

  it('suppresses completed raw /mcp/kun wrapper blocks only when a canonical fast_context result is present', () => {
    const canonical: ToolBlock = {
      kind: 'tool',
      id: 'item_toolresult_turn_1_mcp_1_kun_1',
      createdAt: '2026-12-06T00:00:01.000Z',
      summary: 'fast_context',
      status: 'success',
      toolKind: 'tool_call',
      detail: JSON.stringify({ childId: 'child_1', status: 'completed', launcher: 'fast_context' }),
      meta: { toolName: 'fast_context' }
    }
    const codexWrapper: ToolBlock = {
      kind: 'tool',
      id: 'codex_1',
      createdAt: '2026-12-06T00:00:00.000Z',
      summary: 'mcp:kun/fast_context',
      status: 'success',
      toolKind: 'tool_call',
      detail: JSON.stringify({ content: [{ type: 'text', text: JSON.stringify({ childId: 'child_1', status: 'completed' }) }] }),
      meta: { toolName: 'mcp:kun/fast_context' }
    }
    const acpWrapper: ToolBlock = {
      kind: 'tool',
      id: 'acp_1',
      createdAt: '2026-12-06T00:00:00.000Z',
      summary: 'mcp_kun-tools_fast_context',
      status: 'success',
      toolKind: 'tool_call',
      meta: {
        toolName: 'acp:other',
        toolPresentation: { version: 1, source: 'acp', kind: 'other', state: 'completed', canCancel: false, name: 'mcp_kun-tools_fast_context' }
      }
    }
    const piWrapper: ToolBlock = {
      kind: 'tool',
      id: 'pi_tool_call_1_result',
      createdAt: '2026-12-06T00:00:00.000Z',
      summary: 'fast_context',
      status: 'success',
      toolKind: 'tool_call',
      detail: JSON.stringify({ content: [{ type: 'text', text: JSON.stringify({ childId: 'child_1', status: 'completed' }) }] }),
      meta: { toolName: 'fast_context' }
    }
    const claudeBlock: ToolBlock = { ...codexWrapper, id: 'sdk_1', meta: { toolName: 'mcp__kun__fast_context' } }

    expect(isRedundantBridgedFastContextBlock(codexWrapper, [codexWrapper, canonical])).toBe(true)
    expect(isRedundantBridgedFastContextBlock(acpWrapper, [acpWrapper, canonical])).toBe(true)
    expect(isRedundantBridgedFastContextBlock(piWrapper, [piWrapper, canonical])).toBe(true)
    expect(isRedundantBridgedFastContextBlock({ ...codexWrapper, status: 'running' }, [canonical])).toBe(false)
    expect(isRedundantBridgedFastContextBlock({ ...acpWrapper, status: 'error' }, [canonical])).toBe(false)
    expect(isRedundantBridgedFastContextBlock(codexWrapper, [codexWrapper])).toBe(false)
    expect(isRedundantBridgedFastContextBlock(claudeBlock, [claudeBlock, canonical])).toBe(false)
    expect(isRedundantBridgedFastContextBlock(canonical, [codexWrapper, canonical])).toBe(false)

    // Unwraps MCP CallToolResult payloads in parseDelegateDetail.
    expect(parseDelegateDetail(codexWrapper.detail)).toMatchObject({ childId: 'child_1', status: 'completed' })
  })

  it('rejects acp:* and Run mcp* bare tool titles and recognizes bare-titled ACP kun-tools wrappers', () => {
    expect(isBareSubagentToolName('acp:other')).toBe(true)
    expect(isBareSubagentToolName('Run mcp_kun-tools_fast_context')).toBe(true)
    const bareTitled: ToolBlock = {
      kind: 'tool',
      id: 'acp_bare',
      createdAt: '2026-12-10T00:00:00.000Z',
      summary: 'acp:other',
      status: 'running',
      toolKind: 'tool_call',
      meta: {
        toolName: 'acp:other',
        toolPresentation: {
          version: 1,
          source: 'acp',
          kind: 'other',
          state: 'running',
          canCancel: false,
          name: 'acp:other',
          title: 'mcp_kun-tools_fast_context',
          input: { tasks: [{ title: 'Wrapper fields', query: 'Trace ToolPresentation' }] }
        }
      }
    }
    expect(isFastContextToolBlock(bareTitled)).toBe(true)
    expect(readFastContextInputTasks(bareTitled)).toEqual([
      { index: 0, title: 'Wrapper fields', query: 'Trace ToolPresentation' }
    ])
    expect(resolveFastContextTaskTitle({
      blockSummary: 'acp:other',
      title: 'Run mcp_kun-tools_fast_context',
      fallback: ''
    })).toBe('')
  })

  it('reconciles concurrent ACP fast_context calls 1-to-1, marks return handoff, and flags awaiting approval', () => {
    const makeAcp = (id: string, status: ToolBlock['status'], title: string, createdAt: string): ToolBlock => ({
      kind: 'tool',
      id,
      createdAt,
      summary: 'acp:other',
      status,
      toolKind: 'tool_call',
      meta: {
        toolName: 'acp:other',
        toolPresentation: {
          version: 1,
          source: 'acp',
          kind: 'other',
          state: status === 'success' ? 'completed' : status === 'error' ? 'failed' : 'running',
          canCancel: false,
          name: 'mcp_kun-tools_fast_context',
          input: { tasks: [{ title, query: `Find ${title}` }] }
        }
      }
    })
    const makeCanonical = (id: string, status: ToolBlock['status'], childId: string, title: string, createdAt: string): ToolBlock => ({
      kind: 'tool',
      id,
      createdAt,
      summary: 'fast_context',
      status,
      toolKind: 'tool_call',
      detail: JSON.stringify({
        childId,
        status: status === 'success' ? 'completed' : status === 'error' ? 'failed' : 'running',
        launcher: 'fast_context',
        evidencePack: { version: 1, tasks: [{ index: 0, title, query: `Find ${title}`, evidence: [], uncertainties: [] }], uncertainties: [] }
      }),
      meta: { toolName: 'fast_context', bridgedHarnessId: 'antigravity' }
    })

    const w1 = makeAcp('w1', 'running', 'Task A', '2026-12-10T00:00:00.000Z')
    const w2 = makeAcp('w2', 'running', 'Task B', '2026-12-10T00:00:01.000Z')
    const c1 = makeCanonical('c1', 'success', 'child_a', 'Task A', '2026-12-10T00:00:02.000Z')
    const approval: ChatBlock = {
      kind: 'approval',
      id: 'app_2',
      approvalId: 'app_2',
      summary: 'Allow fast_context',
      toolName: 'acp:other',
      status: 'pending',
      action: { toolName: 'acp:other', arguments: { title: 'Run mcp_kun-tools_fast_context', rawInput: { tasks: [{ title: 'Task B', query: 'Find Task B' }] } } } as never
    }
    const live = reconcileBridgedFastContextBlocks([w1, w2, c1, approval], true)
    expect(live.map((block) => block.id)).toEqual(['c1', 'w2', 'app_2'])
    expect((live[0] as ToolBlock).createdAt).toBe('2026-12-10T00:00:00.000Z')
    expect((live[0] as ToolBlock).meta?.fastContextAcp).toMatchObject({ harnessId: 'antigravity', phase: 'returning' })
    expect((live[1] as ToolBlock).meta?.fastContextAcp).toMatchObject({ awaitingApproval: true })

    const settled = reconcileBridgedFastContextBlocks([w1, c1], false)
    expect((settled[0] as ToolBlock).meta?.fastContextAcp).not.toMatchObject({ phase: 'returning' })

    const we = makeAcp('we', 'error', 'Task E', '2026-12-10T00:00:03.000Z')
    const ce = makeCanonical('ce', 'error', 'child_e', 'Task E', '2026-12-10T00:00:04.000Z')
    expect(reconcileBridgedFastContextBlocks([we, ce], false).map((block) => block.id)).toEqual(['ce'])

    // Legacy falsely rate_limited-wrapped canonical output unwraps childId + evidencePack and suppresses a matching failed/truncated ACP wrapper.
    const originalOutput = {
      status: 'completed',
      childId: 'child_rate_fp',
      launcher: 'fast_context',
      evidencePack: { version: 1, tasks: [{ index: 0, title: 'Quota UI', query: 'Trace badge', evidence: [], uncertainties: [] }], uncertainties: [] }
    }
    const wrappedCanonical: ToolBlock = {
      kind: 'tool',
      id: 'c_fp',
      createdAt: '2026-12-10T00:00:05.000Z',
      summary: 'fast_context',
      status: 'success',
      toolKind: 'tool_call',
      detail: JSON.stringify({ code: 'rate_limited', rate_limited: true, error: 'status: completed childId: child_rate_fp', original: originalOutput }),
      meta: { toolName: 'fast_context', bridgedHarnessId: 'antigravity' }
    }
    const truncatedFailedWrapper: ToolBlock = {
      ...makeAcp('w_fp', 'error', 'Quota UI', '2026-12-10T00:00:04.000Z'),
      detail: '{"code":"rate_limited","rate_limited":true,"error":"status: completed childId: child_rate_fp ... [truncated]'
    }
    expect(parseDelegateDetail(wrappedCanonical.detail)).toMatchObject({ childId: 'child_rate_fp', status: 'completed' })
    expect(readFastContextInputTasks(wrappedCanonical)).toEqual([{ index: 0, title: 'Quota UI', query: 'Trace badge' }])
    const healed = reconcileBridgedFastContextBlocks([truncatedFailedWrapper, wrappedCanonical], false)
    expect(healed.map((block) => block.id)).toEqual(['c_fp'])
    expect((healed[0] as ToolBlock).meta?.fastContextAcp).toMatchObject({ harnessId: 'antigravity' })
  })
})
