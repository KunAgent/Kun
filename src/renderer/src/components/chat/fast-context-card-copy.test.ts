import { describe, expect, it } from 'vitest'
import type { ToolBlock } from '../../agent/types'
import {
  isBareSubagentToolName,
  isFastContextToolBlock,
  isRedundantBridgedFastContextBlock,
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
})
