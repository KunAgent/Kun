import { describe, expect, it } from 'vitest'
import { chatBlockFromItem, mergeChatBlocks, runtimeProjectionActionsFromEvent } from './kun-mapper'
import { mergeToolProjectionMeta } from '../store/chat-projection-reducer-support'
import type { CoreTurnItemJson } from './kun-contract'
import {
  PRESENTATION_STUDIO_EXTENSION_ID,
  presentationStudioCanonicalToolId,
  presentationStudioModelAlias
} from '@shared/presentation-artifact'

describe('native parallel batch projection', () => {
  const call: CoreTurnItemJson = {
    id: 'item_tool_turn_1_call_1', turnId: 'turn_1', threadId: 'thr_1', role: 'tool',
    status: 'running', createdAt: '2024-01-01T00:00:00.000Z', kind: 'tool_call',
    callId: 'call_1', toolName: 'read', arguments: { path: 'a.txt' }
  }
  const result: CoreTurnItemJson = {
    ...call, id: 'item_call_1', kind: 'tool_result', status: 'completed', arguments: undefined,
    output: { text: 'read complete' }
  }
  const presentation = { version: 1, source: 'native', kind: 'read', parallelBatchId: 'parallel-1' }

  it('projects the marked running update and retains it when the live result arrives', () => {
    const running = runtimeProjectionActionsFromEvent({
      kind: 'item_updated', seq: 18, item: { ...call, meta: { toolPresentation: presentation } }
    }).find((action) => action.type === 'tool_updated')?.payload
    const completed = runtimeProjectionActionsFromEvent({
      kind: 'item_completed', seq: 19, item: result
    }).find((action) => action.type === 'tool_updated')?.payload
    expect(running).toMatchObject({ status: 'running', meta: { parallelBatchId: 'parallel-1' } })
    expect(completed).toMatchObject({ itemId: running?.itemId, status: 'success' })
    expect(completed?.meta).not.toHaveProperty('parallelBatchId')
    expect(mergeToolProjectionMeta(running?.meta, completed?.meta)).toMatchObject({
      parallelBatchId: 'parallel-1', sourceItemKind: 'tool_result'
    })
  })

  it.each([false, true])('preserves distinct batches and unmarked calls in replay (result first: %s)', (resultFirst) => {
    const blocks = ['parallel-1', 'parallel-1', 'parallel-2', 'parallel-2', undefined].flatMap((parallelBatchId, index) => {
      const callId = `call_${index}`
      const replayedCall = chatBlockFromItem({
        ...call, id: `item_tool_turn_1_${callId}`, callId, status: 'completed',
        ...(parallelBatchId ? { meta: { toolPresentation: { ...presentation, parallelBatchId } } } : {})
      })!
      const replayedResult = chatBlockFromItem({ ...result, id: `item_${callId}`, callId })!
      return resultFirst ? [replayedResult, replayedCall] : [replayedCall, replayedResult]
    })
    const merged = mergeChatBlocks(blocks)
    expect(merged).toHaveLength(5)
    expect(merged.map((block) => block.kind === 'tool' && block.meta?.parallelBatchId)).toEqual([
      'parallel-1', 'parallel-1', 'parallel-2', 'parallel-2', undefined
    ])
    for (const block of merged) {
      expect(block).toMatchObject({ kind: 'tool', status: 'success', meta: { sourceItemKind: 'tool_result' } })
    }
  })

  it('does not infer parallelism from transport IDs, payloads or non-native presentation', () => {
    const event = {
      kind: 'item_updated' as const, seq: 18, batchId: 'sse-1',
      item: {
        ...call, arguments: { parallelBatchId: 'argument' },
        meta: { parallelBatchId: 'raw', toolPresentation: { ...presentation, source: 'acp' } }
      }
    }
    const action = runtimeProjectionActionsFromEvent(event).find((action) => action.type === 'tool_updated')
    expect(action?.payload.status).toBe('running')
    expect(action?.payload.meta).not.toHaveProperty('parallelBatchId')
  })
})

describe('task suggestion projection', () => {
  const taskSuggestionId = 'tsg_1'
  const taskSuggestion = { intentId: taskSuggestionId }
  const proposal: CoreTurnItemJson = {
    id: 'item_suggest', turnId: 'turn_1', threadId: 'thr_1', role: 'tool',
    status: 'completed', createdAt: '2024-01-01T00:00:00.000Z', kind: 'tool_result',
    callId: 'suggest', toolName: 'suggest_tasks', output: { taskSuggestionId, taskSuggestion }
  }
  const lookup: CoreTurnItemJson = {
    ...proposal, id: 'item_lookup', turnId: 'turn_2', callId: 'lookup', toolName: 'task_suggestion_status',
    kind: 'tool_call', status: 'running', arguments: { taskSuggestionId }, output: undefined
  }

  it('does not turn a live status lookup into a suggestion card', () => {
    const update = runtimeProjectionActionsFromEvent({ kind: 'item_updated', seq: 1, item: lookup })
      .find(action => action.type === 'tool_updated')
    expect(update?.payload.meta).toMatchObject({ toolName: 'task_suggestion_status' })
    expect(update?.payload.meta).not.toHaveProperty('taskSuggestionId')
  })

  it('keeps only the original card when replaying two lookups of the same suggestion', () => {
    const queries = ['first', 'second'].flatMap(callId => [
      chatBlockFromItem({ ...lookup, id: `call_${callId}`, callId, status: 'completed' })!,
      chatBlockFromItem({ ...proposal, id: `result_${callId}`, callId, turnId: lookup.turnId,
        toolName: lookup.toolName, output: { taskSuggestion } })!
    ])
    const blocks = mergeChatBlocks([chatBlockFromItem(proposal)!, ...queries])
    expect(blocks).toHaveLength(3)
    expect(blocks[0]).toMatchObject({ meta: { taskSuggestionId, taskSuggestion } })
    for (const query of blocks.slice(1)) {
      expect(query).toMatchObject({ kind: 'tool', status: 'success', meta: { toolName: lookup.toolName } })
      expect(query).not.toHaveProperty('meta.taskSuggestionId')
      expect(query).not.toHaveProperty('meta.taskSuggestion')
    }
  })

  it('does not create a card from failed results or unrelated tools echoing the same payload', () => {
    expect(chatBlockFromItem({ ...proposal, isError: true })).not.toHaveProperty('meta.taskSuggestionId')
    expect(chatBlockFromItem({ ...proposal, status: 'failed' })).not.toHaveProperty('meta.taskSuggestionId')
    expect(chatBlockFromItem({ ...proposal, toolName: 'echo' })).not.toHaveProperty('meta.taskSuggestionId')
  })
})

describe('tool presentation inference', () => {
  it('prefers explicit toolKind from Kun over local heuristics', () => {
    const block = chatBlockFromItem({
      id: 'item_explicit_kind',
      turnId: 'turn_1',
      threadId: 'thr_1',
      role: 'tool',
      status: 'completed',
      createdAt: '2024-01-01T00:00:00.000Z',
      kind: 'tool_result',
      toolName: 'custom_tool',
      toolKind: 'command_execution',
      callId: 'call_explicit',
      output: { path: '/tmp/should-not-force-file-kind', command: 'echo hi' }
    })
    expect(block).toMatchObject({
      kind: 'tool',
      toolKind: 'command_execution',
      meta: { command: 'echo hi' }
    })
  })

  it('uses the explicit command_execution kind and preserves the command string', () => {
    const block = chatBlockFromItem({
      id: 'item_shell',
      turnId: 'turn_1',
      threadId: 'thr_1',
      role: 'tool',
      status: 'completed',
      createdAt: '2024-01-01T00:00:00.000Z',
      kind: 'tool_call',
      toolName: 'shell',
      toolKind: 'command_execution',
      callId: 'call_shell',
      arguments: { command: 'npm test' }
    })
    expect(block).toMatchObject({
      kind: 'tool',
      toolKind: 'command_execution',
      meta: { command: 'npm test', toolName: 'shell' }
    })
  })

  it('surfaces bash session metadata on command blocks', () => {
    const block = chatBlockFromItem({
      id: 'item_bash_session',
      turnId: 'turn_1',
      threadId: 'thr_1',
      role: 'tool',
      status: 'completed',
      createdAt: '2024-01-01T00:00:00.000Z',
      kind: 'tool_result',
      toolName: 'bash',
      toolKind: 'command_execution',
      callId: 'call_bash',
      output: {
        command: 'npm run dev',
        session_id: 'bash_abc123',
        status: 'running',
        pid: 1234,
        shell: 'bash',
        cwd: '/tmp/app'
      }
    })
    expect(block).toMatchObject({
      kind: 'tool',
      toolKind: 'command_execution',
      meta: {
        command: 'npm run dev',
        session_id: 'bash_abc123',
        status: 'running',
        pid: 1234,
        shell: 'bash',
        cwd: '/tmp/app'
      }
    })
  })

  it('uses the explicit file_change kind and surfaces the path', () => {
    const block = chatBlockFromItem({
      id: 'item_file',
      turnId: 'turn_1',
      threadId: 'thr_1',
      role: 'tool',
      status: 'completed',
      createdAt: '2024-01-01T00:00:00.000Z',
      kind: 'tool_result',
      toolName: 'write_file',
      toolKind: 'file_change',
      callId: 'call_file',
      output: { path: '/tmp/demo.ts', bytes_written: 12 }
    })
    expect(block).toMatchObject({
      kind: 'tool',
      toolKind: 'file_change',
      filePath: '/tmp/demo.ts'
    })
  })

  it('maps office edits as file changes and retains their structured preview hashes', () => {
    const expectedSha256 = 'a'.repeat(64)
    const beforeSha256 = 'b'.repeat(64)
    const afterSha256 = 'c'.repeat(64)
    const call = chatBlockFromItem({
      id: 'item_office_call',
      turnId: 'turn_1',
      threadId: 'thr_1',
      role: 'tool',
      status: 'running',
      createdAt: '2024-01-01T00:00:00.000Z',
      kind: 'tool_call',
      toolName: 'office_edit',
      callId: 'call_office_edit',
      arguments: { path: 'reports/brief.docx', expectedSha256, operations: [] }
    })
    const result = chatBlockFromItem({
      id: 'item_office_result',
      turnId: 'turn_1',
      threadId: 'thr_1',
      role: 'tool',
      status: 'completed',
      createdAt: '2024-01-01T00:00:01.000Z',
      kind: 'tool_result',
      toolName: 'office_edit',
      callId: 'call_office_edit',
      output: {
        path: 'reports/brief.docx',
        before_sha256: beforeSha256,
        after_sha256: afterSha256,
        preview_invalidated: true
      }
    })

    expect(call).toMatchObject({
      toolKind: 'file_change',
      filePath: 'reports/brief.docx',
      meta: { toolName: 'office_edit', expectedSha256 }
    })
    expect(result).toMatchObject({
      toolKind: 'file_change',
      filePath: 'reports/brief.docx',
      meta: { toolName: 'office_edit', beforeSha256, afterSha256, previewInvalidated: true }
    })
    expect(mergeChatBlocks([call!, result!])[0]).toMatchObject({
      meta: { expectedSha256, beforeSha256, afterSha256, previewInvalidated: true }
    })
  })

  it('surfaces final output and destination path aliases for generated artifacts', () => {
    const ppt = chatBlockFromItem({
      id: 'item_ppt',
      turnId: 'turn_1',
      threadId: 'thr_1',
      role: 'tool',
      status: 'completed',
      createdAt: '2024-01-01T00:00:00.000Z',
      kind: 'tool_result',
      toolName: 'ppt_agent',
      toolKind: 'file_change',
      callId: 'call_ppt',
      output: {
        output_path: '/tmp/presentations/brief.pptx',
        generatedFiles: [{
          relativePath: 'presentations/brief.pptx',
          mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
        }]
      }
    })
    const htmlCopy = chatBlockFromItem({
      id: 'item_html_copy',
      turnId: 'turn_1',
      threadId: 'thr_1',
      role: 'tool',
      status: 'completed',
      createdAt: '2024-01-01T00:00:00.000Z',
      kind: 'tool_result',
      toolName: presentationStudioModelAlias('presentation-export-copy'),
      toolKind: 'file_change',
      callId: 'call_html_copy',
      output: {
        content: {
          sourcePath: 'brief.kun-ppt.html',
          destinationPath: 'brief-copy.kun-ppt.html',
          contentSha256: 'a'.repeat(64)
        },
        summary: 'Exported copy'
      }
    })

    expect(ppt).toMatchObject({
      filePath: '/tmp/presentations/brief.pptx',
      meta: {
        generatedFiles: [{
          relativePath: 'presentations/brief.pptx',
          mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
        }]
      }
    })
    expect(htmlCopy).toMatchObject({
      filePath: 'brief-copy.kun-ppt.html',
      meta: {
        canonicalToolId: presentationStudioCanonicalToolId('presentation-export-copy'),
        presentationArtifactProducer: PRESENTATION_STUDIO_EXTENSION_ID,
        presentationArtifactSha256: 'a'.repeat(64)
      }
    })
  })

  it('unwraps progressive extension gateway presentation writes with trusted provenance', () => {
    const block = chatBlockFromItem({
      id: 'item_gateway_html',
      turnId: 'turn_1',
      threadId: 'thr_1',
      role: 'tool',
      status: 'completed',
      createdAt: '2024-01-01T00:00:00.000Z',
      kind: 'tool_result',
      toolName: 'extension_tool_call',
      toolKind: 'tool_call',
      callId: 'call_gateway_html',
      output: {
        canonicalToolId: presentationStudioCanonicalToolId('presentation-apply'),
        result: {
          content: {
            path: 'brief.kun-ppt.html',
            resultingRevision: 2,
            contentSha256: 'b'.repeat(64)
          },
          summary: 'Applied operations'
        }
      }
    })

    expect(block).toMatchObject({
      toolKind: 'file_change',
      filePath: 'brief.kun-ppt.html',
      meta: {
        canonicalToolId: presentationStudioCanonicalToolId('presentation-apply'),
        presentationArtifactProducer: PRESENTATION_STUDIO_EXTENSION_ID,
        presentationArtifactSha256: 'b'.repeat(64)
      }
    })
  })

  it('preserves workspace-write semantics from a generic progressive extension gateway', () => {
    const block = chatBlockFromItem({
      id: 'item_gateway_ppt',
      turnId: 'turn_1',
      threadId: 'thr_1',
      role: 'tool',
      status: 'completed',
      createdAt: '2024-01-01T00:00:00.000Z',
      kind: 'tool_result',
      toolName: 'extension_tool_call',
      toolKind: 'tool_call',
      callId: 'call_gateway_ppt',
      output: {
        canonicalToolId: 'extension:example.exporter/export-ppt',
        sideEffect: 'workspace-write',
        result: { content: { destinationPath: 'presentations/brief.pptx' } }
      }
    })

    expect(block).toMatchObject({
      toolKind: 'file_change',
      filePath: 'presentations/brief.pptx'
    })
  })

  it('classifies built-in write/edit tools as file_change by name when toolKind is omitted', () => {
    const block = chatBlockFromItem({
      id: 'item_write_builtin',
      turnId: 'turn_1',
      threadId: 'thr_1',
      role: 'tool',
      status: 'completed',
      createdAt: '2024-01-01T00:00:00.000Z',
      kind: 'tool_result',
      toolName: 'write',
      callId: 'call_write',
      output: { path: '/tmp/demo.ts', bytes_written: 12 }
    })
    expect(block).toMatchObject({
      kind: 'tool',
      toolKind: 'file_change',
      filePath: '/tmp/demo.ts'
    })
  })

  it('classifies built-in bash by name as command_execution when toolKind is omitted', () => {
    const block = chatBlockFromItem({
      id: 'item_bash_builtin',
      turnId: 'turn_1',
      threadId: 'thr_1',
      role: 'tool',
      status: 'completed',
      createdAt: '2024-01-01T00:00:00.000Z',
      kind: 'tool_result',
      toolName: 'bash',
      callId: 'call_bash',
      output: { command: 'pwd', output: '/tmp' }
    })
    expect(block).toMatchObject({
      kind: 'tool',
      toolKind: 'command_execution',
      meta: { command: 'pwd', toolName: 'bash' }
    })
  })

  it('falls back to payload shape when legacy items omit toolKind', () => {
    const block = chatBlockFromItem({
      id: 'item_legacy',
      turnId: 'turn_1',
      threadId: 'thr_1',
      role: 'tool',
      status: 'completed',
      createdAt: '2024-01-01T00:00:00.000Z',
      kind: 'tool_result',
      toolName: 'future_tool',
      callId: 'call_legacy',
      output: { command: 'npm test', path: '/tmp/demo.ts' }
    })
    expect(block).toMatchObject({
      kind: 'tool',
      toolKind: 'command_execution',
      meta: { command: 'npm test' }
    })
  })

  it('keeps validated extension composer metadata on persisted user blocks', () => {
    const composerContext = {
      schemaVersion: 1 as const,
      id: 'video-selection',
      title: 'Interview selection',
      summary: 'Revision 4 with one selected clip',
      reference: { projectId: 'project-1', selectedItemIds: ['clip-1'] },
      revision: 4,
      generation: 7,
      attachmentId: `extension-context:${'a'.repeat(64)}`,
      provenance: {
        extensionId: 'acme.video-editor',
        extensionVersion: '1.1.0',
        viewContributionId: 'extension:acme.video-editor/editor',
        workspaceId: 'b'.repeat(64)
      }
    }
    const block = chatBlockFromItem({
      id: 'item-user-context',
      turnId: 'turn-1',
      threadId: 'thread-1',
      role: 'user',
      status: 'completed',
      createdAt: '2026-07-14T00:00:00.000Z',
      kind: 'user_message',
      text: 'Use the selection',
      composerContexts: [composerContext]
    })
    expect(block).toMatchObject({
      kind: 'user',
      meta: { composerContexts: [composerContext] }
    })
  })
})
