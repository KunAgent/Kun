import { describe, expect, it } from 'vitest'
import type { CoreTurnItemJson } from './kun-contract'
import { projectFastContextSteps } from './fast-context-steps'

const call: CoreTurnItemJson = {
  id: 'call-item', kind: 'tool_call', callId: 'call_1', turnId: 'turn_1', threadId: 'child', role: 'tool',
  status: 'completed', createdAt: '2026-12-10T00:00:00.000Z', finishedAt: '2026-12-10T00:00:01.000Z', toolName: 'grep',
  arguments: { pattern: 'CommandPalette', path: 'src', task_indexes: [3, 1, 3] }
}
const result: CoreTurnItemJson = {
  id: 'result-item', kind: 'tool_result', callId: 'call_1', turnId: 'turn_1', threadId: 'child', role: 'tool',
  status: 'completed', createdAt: '2026-12-10T00:00:00.400Z', finishedAt: '2026-12-10T00:00:00.400Z', toolName: 'grep',
  output: { path: '/repo/src', relative_path: 'src', matches: [{ text: 'not part of the step projection' }] }
}

describe('projectFastContextSteps', () => {
  it('keeps arguments and result timing for each call without retaining full output', () => {
    expect(projectFastContextSteps([call, result, { ...call, toolName: 'bash', id: 'ignored' }])).toEqual([
      expect.objectContaining({ tool: 'grep', status: 'done', pattern: 'CommandPalette', path: 'src', fullPath: '/repo/src', taskIndexes: [0, 2], durationMs: 400 })
    ])
    expect(projectFastContextSteps([call, result])[0]).not.toHaveProperty('matches')
  })

  it('maps repaired owners to the same zero-based indexes as the evidence pack', () => {
    const indexes = (task_indexes: unknown) => projectFastContextSteps([{ ...call, arguments: { task_indexes } }, result])[0]?.taskIndexes
    expect(indexes('["4",1]')).toEqual([0, 3])
    expect(indexes([2, 0, 2, 9])).toEqual([])
  })

  it('does not count a suppressed, rejected or memoized request as another source operation', () => {
    for (const patch of [
      { isError: true, meta: { toolCallSuppressed: true } },
      { isError: true, id: 'item_call_1_storm' },
      { isError: true, output: { code: 'fast_context_task_indexes_required' } },
      { output: { reused_result: true, bytes_scanned: 400 } }
    ]) {
      expect(projectFastContextSteps([call, { ...result, ...patch }])).toEqual([])
    }
  })

  it('keeps calls scoped to their turns and handles split pages and incomplete results', () => {
    const steps = projectFastContextSteps([call, { ...result, turnId: 'turn_2', output: { path: '/repo/src', pattern: 'Other' } }])
    expect(steps).toHaveLength(2)
    expect(steps[0]).toMatchObject({ status: 'unknown' })
    expect(steps[1]).toMatchObject({ status: 'done', pattern: 'Other', durationMs: undefined })
    expect(projectFastContextSteps([{ ...call, status: 'running' }])[0]?.status).toBe('running')
  })

  it('distinguishes errors and explicit cancellation and shows returned line ranges', () => {
    expect(projectFastContextSteps([call, { ...result, isError: true, output: { code: 'fast_context_scope_required' } }])[0])
      .toMatchObject({ status: 'failed', errorCode: 'fast_context_scope_required', durationMs: undefined })
    expect(projectFastContextSteps([call, { ...result, isError: true, output: { code: 'tool_cancelled_by_user' } }])[0]?.status).toBe('cancelled')
    expect(projectFastContextSteps([{ ...call, toolName: 'read', arguments: { path: 'src/palette.ts' } }, {
      ...result, toolName: 'read', output: { relative_path: 'src/palette.ts', start_line: 10, end_line: 18 }
    }])[0]).toMatchObject({ tool: 'read', lines: [10, 18], path: 'src/palette.ts' })
    expect(projectFastContextSteps([{ ...call, status: 'running', arguments: { __timelineTruncated: true } }])[0]?.path).toBeUndefined()
  })

  it('infers retrieval rounds and aggregates include, match counts, bytes scanned, truncation, and evidenceId', () => {
    const steps = projectFastContextSteps([
      { ...call, id: 'c1', callId: 'call_1', arguments: { pattern: 'foo', path: 'src', glob: '*.ts' } },
      { ...call, id: 'c2', callId: 'call_2', toolName: 'glob', arguments: { pattern: '**/*.tsx', path: 'src' } },
      { ...result, id: 'r1', callId: 'call_1', output: { relative_path: 'src', matches: [{ path: 'src/a.ts', text: 'const foo = 1' }], truncated: true } },
      { ...result, id: 'r2', callId: 'call_2', toolName: 'glob', output: { relative_path: 'src', files: ['src/App.tsx', 'src/Card.tsx'] } },
      { ...call, id: 'c3', callId: 'call_3', toolName: 'read', arguments: { path: 'src/a.ts' } },
      { ...result, id: 'r3', callId: 'call_3', toolName: 'read', output: { relative_path: 'src/a.ts', start_line: 1, end_line: 5, content: 'hello world', evidence_id: 'ev_1' } },
      { ...call, id: 'c4', callId: 'call_4', turnId: 'turn_2', toolName: 'grep', arguments: { pattern: 'bar', path: 'src' } }
    ])
    expect(steps.map((step) => step.round)).toEqual([1, 1, 2, 3])
    expect(steps[0]).toMatchObject({ include: '*.ts', matchCount: 1, truncated: true })
    expect(steps[0]?.bytesScanned).toBe(21)
    expect(steps[0]).not.toHaveProperty('matches')
    expect(steps[1]).toMatchObject({ matchCount: 2 })
    expect(steps[2]).toMatchObject({ bytesScanned: 11, evidenceId: 'ev_1', lines: [1, 5] })
  })
})
