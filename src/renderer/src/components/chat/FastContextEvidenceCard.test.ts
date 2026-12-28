import { createElement } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ToolBlock } from '../../agent/types'
import { SubagentCallCard, SubagentGroup } from './SubagentCallCard'

const selectThread = vi.fn(async () => undefined)
const sendMessage = vi.fn(async () => true)
const getThreadDetail = vi.fn()

vi.mock('../../agent/registry', () => ({
  getProvider: () => ({ getThreadDetail })
}))

vi.mock('../../store/chat-store', () => ({
  useChatStore: (selector: (state: {
    selectThread: typeof selectThread
    sendMessage: typeof sendMessage
    busy: boolean
  }) => unknown) => selector({ selectThread, sendMessage, busy: false })
}))

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, fallback?: string | { defaultValue?: string; count?: number; agent?: string; round?: number; size?: string; seconds?: string }) => {
      const labels: Record<string, string> = {
        subagentStatusQueued: 'Queued',
        subagentStatusRunning: 'Running',
        subagentStatusDone: 'Done',
        subagentStatusStopped: 'Stopped',
        subagentStatusFailed: 'Failed',
        subagentStatusAwaiting: 'Awaiting approval',
        exploreKindBadge: 'Explore',
        exploreTaskDefaultTitle: 'Explore task',
        exploreViewProcess: 'View explore process',
        exploreViewProcessShort: 'Open',
        exploreExpandConclusion: 'Show conclusion',
        'subagentsPanel.role.explore.name': 'Repository Explorer'
      }
      return (labels[key] ?? (typeof fallback === 'string' ? fallback : fallback?.defaultValue) ?? key)
        .replace('{{count}}', String(typeof fallback === 'object' ? fallback.count : ''))
        .replace('{{agent}}', String(typeof fallback === 'object' ? fallback.agent : ''))
        .replace('{{round}}', String(typeof fallback === 'object' ? fallback.round : ''))
        .replace('{{size}}', String(typeof fallback === 'object' ? fallback.size : ''))
        .replace('{{seconds}}', String(typeof fallback === 'object' ? fallback.seconds : ''))
    }
  })
}))

describe('Fast Context evidence card', () => {
  let renderer: ReactTestRenderer | undefined

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    getThreadDetail.mockReset().mockResolvedValue({ fastContextSteps: [] })
  })

  afterEach(async () => {
    if (renderer) await act(async () => renderer?.unmount())
    renderer = undefined
    vi.useRealTimers()
  })

  it('renders a compact evidence list with details and process navigation on demand', async () => {
    const onOpenChildThread = vi.fn()
    await act(async () => {
      renderer = create(createElement(SubagentCallCard, {
        block: fastContextBlock('completed'),
        onOpenChildThread
      }))
    })

    expect(renderer!.root.findAllByProps({ 'data-testid': 'subagent-call-card' })).toHaveLength(1)
    expect(instanceText(renderer!.root)).toContain('Renderer card')
    expect(getThreadDetail).not.toHaveBeenCalled()
    expect(instanceText(renderer!.root)).toContain('Done')
    const root = renderer!.root
    expect(instanceText(root.findByProps({ 'data-testid': 'fast-context-file-count' }))).toBe('1 file')
    expect(root.findAllByProps({ 'data-testid': 'fast-context-evidence-detail' })).toHaveLength(0)
    await openFastContext(root)
    const list = root.findByProps({ 'data-testid': 'fast-context-evidence-detail' })
    expect(list.props['aria-label']).toBe('2 evidence')
    const entries = list.findAllByType('details')
    expect(entries).toHaveLength(2)
    expect(entries.every((entry) => !entry.props.open && entry.props.name === entries[0]!.props.name)).toBe(true)
    const row = entries[0]!.findByType('summary')
    expect(instanceText(row)).toBe('SubagentCallCard.tsxL42–44')
    expect(row.findByProps({ 'data-file-icon': 'ts' })).toBeTruthy()
    expect(instanceText(entries[0]!)).toContain('src/renderer/src/components/chat/SubagentCallCard.tsx:42-44')
    expect(instanceText(root)).not.toContain('The card handles child navigation.')
    expect(root.findAllByProps({ 'data-testid': 'fast-context-missing' })).toHaveLength(0)

    const footer = root.findByProps({ 'data-testid': 'fast-context-compact-footer' })
    await act(async () => footer.findByProps({ 'data-testid': 'explore-open-process-button' }).props.onClick())
    expect(onOpenChildThread).toHaveBeenCalledWith('child_fast_context')
    const detailsToggle = footer.findByProps({ 'data-testid': 'fast-context-footer-toggle' })
    expect(detailsToggle.props['aria-expanded']).toBe(false)
    await act(async () => detailsToggle.props.onClick())
    expect(instanceText(root)).toContain('The card handles child navigation.')
    await act(async () => root.findByProps({ 'data-testid': 'fast-context-card-toggle' }).props.onClick())
    expect(root.findAllByProps({ 'data-testid': 'fast-context-evidence-detail' })).toHaveLength(0)
    expect(root.findAllByProps({ 'data-testid': 'fast-context-compact-footer' })).toHaveLength(0)
  })

  it('polls steps while open and running, then collapses them and keeps the evidence on completion', async () => {
    vi.useFakeTimers()
    const step = { id: 'grep-1', tool: 'grep', pattern: 'SubagentCallCard', path: 'src/components/chat', taskIndexes: [0] }
    getThreadDetail.mockResolvedValueOnce({ fastContextSteps: [{ ...step, status: 'running' }] })
      .mockResolvedValue({ fastContextSteps: [{ ...step, status: 'done', durationMs: 400 }] })
    const group = (status: 'running' | 'completed') => createElement(SubagentGroup, { blocks: [fastContextBlock(status)] })
    await act(async () => { renderer = create(group('running')) })
    const root = renderer!.root
    expect(root.findAllByProps({ 'data-testid': 'subagent-call-card' })).toHaveLength(1)
    expect(instanceText(root.findByProps({ 'data-testid': 'fast-context-intent' }))).toContain('Trace SubagentCallCard')
    expect(instanceText(root.findByProps({ 'data-step-status': 'running' }))).toContain('Grepping')
    expect(getThreadDetail).toHaveBeenCalledWith('child_fast_context', expect.objectContaining({ includeFastContextSteps: true }))
    await act(async () => { await vi.advanceTimersByTimeAsync(1200) })
    expect(instanceText(root.findByProps({ 'data-step-status': 'done' }))).toContain('0.4s')
    await act(async () => { renderer!.update(group('completed')) })
    expect(root.findAllByProps({ 'data-testid': 'fast-context-steps' })).toHaveLength(0)
    expect(root.findAllByProps({ 'data-testid': 'fast-context-evidence-detail' })).toHaveLength(0)
    await openFastContext(root)
    expect(root.findByProps({ 'data-testid': 'fast-context-evidence-detail' })).toBeTruthy()
    await act(async () => { await vi.advanceTimersByTimeAsync(2400) })
    expect(getThreadDetail).toHaveBeenCalledTimes(2)
    const footer = root.findByProps({ 'data-testid': 'fast-context-footer-toggle' })
    await act(async () => { footer.props.onClick() })
    expect(root.findByProps({ 'data-step-status': 'done' })).toBeTruthy()
    await act(async () => { await vi.advanceTimersByTimeAsync(2400) })
    expect(getThreadDetail).toHaveBeenCalledTimes(3)
  })

  it('shows failed and cancelled steps without offering to resume a failed retrieval', async () => {
    getThreadDetail.mockResolvedValue({ fastContextSteps: [
      ...Array.from({ length: 12 }, (_, i) => ({ id: `read-${i}`, tool: 'read', status: 'done', path: `src/file-${i}.ts`, taskIndexes: [] })),
      { id: 'failed', tool: 'grep', status: 'failed', taskIndexes: [], errorCode: 'fast_context_scope_required' },
      { id: 'cancelled', tool: 'glob', status: 'cancelled', taskIndexes: [] }
    ] })
    const block = fastContextBlock('completed')
    await act(async () => {
      renderer = create(createElement(SubagentCallCard, {
        block: { ...block, status: 'error', detail: JSON.stringify({
          ...JSON.parse(block.detail!), status: 'failed', child: { childId: 'child_fast_context', status: 'failed' },
          error: 'Search scope is too broad.', resumable: true
        }) }
      }))
    })
    const root = renderer!.root
    expect(root.findByProps({ 'data-testid': 'fast-context-footer-toggle' }).props['aria-expanded']).toBe(true)
    expect(root.findAllByType('li').filter((row) => row.props['data-step-status'])).toHaveLength(12)
    const more = root.findAllByType('button').find((button) => instanceText(button) === '2 more steps')!
    await act(async () => more.props.onClick())
    expect(instanceText(root.findByProps({ 'data-step-status': 'failed' }))).toContain('fast_context_scope_required')
    expect(root.findByProps({ 'data-step-status': 'cancelled' })).toBeTruthy()
    expect(instanceText(root)).toContain('Start a new retrieval to try again.')
    expect(root.findAllByProps({ 'data-testid': 'subagent-resume-button' })).toHaveLength(0)
  })

  it('renders ACP fast_context lifecycle states: requesting, returning, completed, degraded, awaiting, rejected, and cancelled', async () => {
    const baseWrapper: ToolBlock = {
      kind: 'tool',
      id: 'acp_fc_1',
      turnId: 'turn_acp',
      createdAt: '2026-12-10T00:00:00.000Z',
      summary: 'acp:other',
      status: 'running',
      toolKind: 'tool_call',
      meta: {
        toolName: 'acp:other',
        bridgedHarnessId: 'antigravity',
        toolPresentation: {
          version: 1,
          source: 'acp',
          kind: 'other',
          state: 'running',
          canCancel: false,
          name: 'mcp_kun-tools_fast_context',
          input: {
            tasks: [
              { title: 'Wrapper fields', query: 'Inspect ToolPresentation' },
              { title: 'Render path', query: 'Inspect FastContextCallCard' }
            ]
          }
        }
      }
    }

    await act(async () => { renderer = create(createElement(SubagentCallCard, { block: baseWrapper })) })
    expect(instanceText(renderer!.root)).toContain('Wrapper fields · Render path')
    expect(instanceText(renderer!.root)).not.toContain('acp:other')
    expect(renderer!.root.findByProps({ 'data-testid': 'fast-context-acp-phase' }).props['data-acp-phase']).toBe('requesting')
    expect(renderer!.root.findByProps({ 'data-testid': 'fast-context-pending-tasks' })).toBeTruthy()
    expect(instanceText(renderer!.root)).toContain('Via MCP · kun-tools')

    const returningBlock: ToolBlock = {
      ...fastContextBlock('completed'),
      meta: { toolName: 'fast_context', bridgedHarnessId: 'antigravity', fastContextAcp: { harnessId: 'antigravity', phase: 'returning' } }
    }
    await act(async () => { renderer!.update(createElement(SubagentCallCard, { block: returningBlock })) })
    expect(renderer!.root.findByProps({ 'data-testid': 'fast-context-acp-phase' }).props['data-acp-phase']).toBe('returning')
    expect(renderer!.root.findAllByProps({ 'data-testid': 'subagent-stop-button' })).toHaveLength(0)

    const doneBlock: ToolBlock = {
      ...fastContextBlock('completed'),
      meta: { toolName: 'fast_context', bridgedHarnessId: 'antigravity', fastContextAcp: { harnessId: 'antigravity' } }
    }
    await act(async () => { renderer!.update(createElement(SubagentCallCard, { block: doneBlock })) })
    await openFastContext(renderer!.root)
    expect(renderer!.root.findByProps({ 'data-testid': 'fast-context-evidence-detail' })).toBeTruthy()
    expect(renderer!.root.findAllByProps({ 'data-testid': 'fast-context-copy-conclusion' })).toHaveLength(0)
    await act(async () => renderer!.root.findByProps({ 'data-testid': 'fast-context-footer-toggle' }).props.onClick())
    expect(instanceText(renderer!.root.findByProps({ 'data-testid': 'fast-context-acp-source' }))).toBe('Returned to antigravity')
    expect(renderer!.root.findByProps({ 'data-testid': 'fast-context-copy-conclusion' })).toBeTruthy()

    const degradedBlock: ToolBlock = {
      ...baseWrapper,
      id: 'acp_fc_degraded',
      status: 'success',
      meta: {
        ...baseWrapper.meta,
        toolPresentation: {
          ...(baseWrapper.meta!.toolPresentation as Record<string, unknown>),
          state: 'completed',
          text: '{"status":"completed","truncated":true}'
        }
      }
    }
    await act(async () => { renderer!.update(createElement(SubagentCallCard, { block: degradedBlock })) })
    expect(renderer!.root.findByProps({ 'data-testid': 'fast-context-acp-degraded' })).toBeTruthy()
    expect(instanceText(renderer!.root.findByProps({ 'data-testid': 'fast-context-raw-output' }))).toContain('truncated')
    expect(renderer!.root.findAllByProps({ 'data-testid': 'fast-context-evidence-detail' })).toHaveLength(0)

    const awaitingBlock: ToolBlock = {
      ...baseWrapper,
      id: 'acp_fc_wait',
      meta: { ...baseWrapper.meta, fastContextAcp: { harnessId: 'antigravity', awaitingApproval: true } }
    }
    await act(async () => { renderer!.update(createElement(SubagentCallCard, { block: awaitingBlock })) })
    expect(renderer!.root.findByProps({ 'data-testid': 'fast-context-acp-awaiting' })).toBeTruthy()
    expect(renderer!.root.findAllByProps({ 'data-testid': 'fast-context-acp-phase' })).toHaveLength(0)

    const rejectedBlock: ToolBlock = {
      ...baseWrapper,
      id: 'acp_fc_reject',
      status: 'error',
      meta: {
        ...baseWrapper.meta,
        toolPresentation: {
          ...(baseWrapper.meta!.toolPresentation as Record<string, unknown>),
          state: 'failed',
          error: 'fast_context_scope_required',
          text: 'raw rejection payload'
        }
      }
    }
    await act(async () => { renderer!.update(createElement(SubagentCallCard, { block: rejectedBlock })) })
    expect(instanceText(renderer!.root.findByProps({ 'data-testid': 'fast-context-status' }))).toBe('Call rejected')
    expect(instanceText(renderer!.root.findByProps({ 'data-testid': 'fast-context-acp-rejected' }))).toContain('fast_context_scope_required')
    expect(renderer!.root.findAllByProps({ 'data-testid': 'fast-context-raw-output' })).toHaveLength(0)
    await act(async () => { renderer!.root.findByProps({ 'data-testid': 'fast-context-raw-toggle' }).props.onClick() })
    expect(instanceText(renderer!.root.findByProps({ 'data-testid': 'fast-context-raw-output' }))).toContain('raw rejection payload')

    const cancelledBlock: ToolBlock = {
      ...fastContextBlock('completed'),
      id: 'acp_fc_cancel',
      status: 'error',
      detail: JSON.stringify({ ...JSON.parse(fastContextBlock('completed').detail!), status: 'aborted', child: { childId: 'child_fast_context', status: 'aborted' } }),
      meta: { toolName: 'fast_context', bridgedHarnessId: 'antigravity', fastContextAcp: { harnessId: 'antigravity', wrapperState: 'canceled' } }
    }
    await act(async () => { renderer!.update(createElement(SubagentCallCard, { block: cancelledBlock })) })
    expect(instanceText(renderer!.root.findByProps({ 'data-testid': 'fast-context-status' }))).toBe('Cancelled')
    expect(renderer!.root.findByProps({ 'data-testid': 'fast-context-acp-cancelled' })).toBeTruthy()

    const canonicalEmptyBlock: ToolBlock = {
      kind: 'tool',
      id: 'acp_fc_canonical_empty',
      turnId: 'turn_acp',
      createdAt: '2026-12-10T00:00:00.000Z',
      summary: 'fast_context',
      status: 'success',
      toolKind: 'tool_call',
      detail: JSON.stringify({ childId: 'child_fast_context', status: 'completed', launcher: 'fast_context' }),
      meta: { toolName: 'fast_context', bridgedHarnessId: 'antigravity', fastContextAcp: { harnessId: 'antigravity' } }
    }
    await act(async () => { renderer!.update(createElement(SubagentCallCard, { block: canonicalEmptyBlock })) })
    expect(renderer!.root.findByProps({ 'data-testid': 'fast-context-canonical-empty' })).toBeTruthy()
    expect(renderer!.root.findAllByProps({ 'data-testid': 'fast-context-acp-degraded' })).toHaveLength(0)
  })

  it('supports collapsing while running and renders push metadata batch header and metrics without redundant polling', async () => {
    const liveBlock: ToolBlock = {
      kind: 'tool',
      id: 'tool_fc_meta',
      turnId: 'turn_parent',
      createdAt: '2026-12-10T00:00:00.000Z',
      summary: 'fast_context',
      status: 'running',
      toolKind: 'tool_call',
      detail: JSON.stringify({
        childId: 'child_meta',
        status: 'running',
        query: 'Inspect live metadata batch rendering in full detail'
      }),
      meta: {
        toolName: 'fast_context',
        metadata: {
          batch: {
            round: 2,
            ops: [
              { id: 'op1', kind: 'grep', target: 'FastContextCallCard', scope: 'src/renderer', include: '*.tsx', status: 'done', hits: 4, evidenceId: 'ev_1' },
              { id: 'op2', kind: 'read', target: 'src/renderer/card.tsx', status: 'running' }
            ]
          },
          metrics: { summary: { bytesScanned: 4096, elapsedMs: 1200 } }
        }
      }
    }
    await act(async () => { renderer = create(createElement(SubagentCallCard, { block: liveBlock })) })
    const root = renderer!.root
    expect(getThreadDetail).not.toHaveBeenCalled()
    expect(instanceText(root.findByProps({ 'data-testid': 'fast-context-batch-header' }))).toContain('Round 2')
    expect(instanceText(root.findByProps({ 'data-testid': 'fast-context-batch-header' }))).toContain('2 ops')
    expect(instanceText(root.findByProps({ 'data-testid': 'fast-context-bytes-scanned' }))).toBe('4.0 KB')
    expect(instanceText(root.findByProps({ 'data-step-status': 'done' }))).toContain('4 hits')
    expect(instanceText(root.findByProps({ 'data-step-status': 'done' }))).toContain('ev_1')
    expect(root.findByProps({ 'data-subagent-name': true }).props.title)
      .toBe('Inspect live metadata batch rendering in full detail')

    const cardToggle = root.findByProps({ 'data-testid': 'fast-context-card-toggle' })
    expect(cardToggle.props['aria-expanded']).toBe(true)
    await act(async () => { cardToggle.props.onClick() })
    expect(root.findByProps({ 'data-testid': 'fast-context-card-toggle' }).props['aria-expanded']).toBe(false)
    expect(root.findAllByProps({ 'data-testid': 'fast-context-live-batch' })).toHaveLength(0)
    await act(async () => { root.findByProps({ 'data-testid': 'fast-context-card-toggle' }).props.onClick() })
    expect(root.findByProps({ 'data-testid': 'fast-context-live-batch' })).toBeTruthy()
  })

  it('renders latest round by default during multi-round polling and lets users reveal all rounds', async () => {
    getThreadDetail.mockResolvedValue({
      fastContextSteps: [
        { id: 's1', tool: 'glob', status: 'done', round: 1, pattern: '*.ts', path: 'src', matchCount: 5, taskIndexes: [0] },
        { id: 's2', tool: 'read', status: 'running', round: 2, path: 'src/entry.ts', taskIndexes: [0] }
      ]
    })
    await act(async () => { renderer = create(createElement(SubagentCallCard, { block: fastContextBlock('running') })) })
    const root = renderer!.root
    expect(root.findByProps({ 'data-testid': 'fast-context-live-batch' }).props['data-round']).toBe(2)
    expect(root.findAllByType('li').filter((row) => row.props['data-step-status'])).toHaveLength(1)
    await act(async () => { root.findByProps({ 'data-testid': 'fast-context-rounds-toggle' }).props.onClick() })
    expect(root.findAllByType('li').filter((row) => row.props['data-step-status'])).toHaveLength(2)
  })

  it('flattens multiple tasks and recognizes truncation reported by a source', async () => {
    const block = fastContextBlock('completed')
    const detail = JSON.parse(block.detail!)
    const [original] = detail.evidencePack.tasks
    const warning = 'Read result was truncated; more source data may be available.'
    detail.evidencePack.tasks.push({
      index: 1, title: 'Other task', query: 'Trace another card', uncertainties: [warning],
      evidence: [original.evidence[0], { path: 'src/legacy/SubagentCallCard.tsx', line: 1 }]
    })
    await act(async () => {
      renderer = create(createElement(SubagentCallCard, { block: { ...block, detail: JSON.stringify(detail) } }))
    })
    const root = renderer!.root
    await openFastContext(root)
    const rows = root.findByProps({ 'data-testid': 'fast-context-evidence-detail' }).findAllByType('summary')
    expect(rows.map(instanceText)).toEqual(['chat/SubagentCallCard.tsxL42–44', 'chat/SubagentCallCard.tsxL56–70', 'legacy/SubagentCallCard.tsxL1'])
    const notice = root.findByProps({ 'data-testid': 'fast-context-missing' })
    expect(instanceText(notice.findByType('summary'))).toBe('Some results were truncated')
    expect(instanceText(notice)).toContain(warning)
  })

  it('renders flat version "1" evidence as native details items with partial downgrade, notices, and raw fallback', async () => {
    const partialBlock: ToolBlock = {
      kind: 'tool',
      id: 'tool_fc_partial',
      turnId: 'turn_parent',
      createdAt: '2026-12-10T00:00:00.000Z',
      summary: 'fast_context',
      status: 'success',
      toolKind: 'tool_call',
      detail: JSON.stringify({
        version: '1',
        query: 'Find quota hooks',
        coverage: { truncated: true },
        error: 'Partial timeout in packages/ext',
        missing: ['Server billing handler'],
        evidence: [
          { id: 'e1', path: 'src/quota/useQuota.ts', ranges: [[10, 20]], reason: 'Reads current quota', excerpt: 'export function useQuota() {}' },
          { path: 'src/quota/useQuota.ts', startLine: 10, endLine: 20 },
          { path: 'src/invalid.ts', ranges: [] }
        ]
      }),
      meta: { toolName: 'fast_context' }
    }
    await act(async () => { renderer = create(createElement(SubagentCallCard, { block: partialBlock })) })
    const root = renderer!.root
    expect(instanceText(root.findByProps({ 'data-testid': 'fast-context-status' }))).toBe('Partial')
    const items = root.findByProps({ 'data-testid': 'fast-context-evidence-detail' }).findAllByType('details')
    expect(items).toHaveLength(1)
    expect(instanceText(items[0]!.findByType('summary'))).toBe('useQuota.tsL10–20')
    expect(instanceText(items[0]!.findByType('summary'))).not.toContain('Reads current quota')
    expect(instanceText(items[0]!)).toContain('src/quota/useQuota.ts:10-20')
    expect(instanceText(items[0]!)).toContain('Reads current quota')
    expect(instanceText(items[0]!)).toContain('export function useQuota() {}')
    expect(instanceText(root.findByProps({ 'data-testid': 'fast-context-output-error' }))).toContain('Partial timeout')
    const notice = root.findByProps({ 'data-testid': 'fast-context-missing' })
    expect(notice.type).toBe('details')
    expect(notice.props.open).toBeFalsy()
    expect(instanceText(notice.findByType('summary'))).toBe('Some results were truncated')
    expect(instanceText(notice)).toContain('Server billing handler')
    expect(instanceText(notice)).toContain('Skipped 1 invalid evidence items.')

    const fallbackBlock: ToolBlock = {
      ...partialBlock,
      id: 'tool_fc_fallback',
      detail: 'legacy unparsed output'
    }
    await act(async () => { renderer!.update(createElement(SubagentCallCard, { block: fallbackBlock })) })
    expect(renderer!.root.findByProps({ 'data-testid': 'fast-context-fallback' })).toBeTruthy()
    expect(instanceText(renderer!.root.findByProps({ 'data-testid': 'fast-context-raw-output' }))).toBe('legacy unparsed output')
  })

  it('surfaces distinct file counts, partial header badge when collapsed, no-matches state, and formatted durations', async () => {
    const partialMultiBlock: ToolBlock = {
      ...fastContextBlock('completed'),
      id: 'tool_fc_partial_collapse',
      detail: JSON.stringify({
        status: 'completed',
        durationMs: 5000,
        child: { childId: 'child_partial', status: 'completed', durationMs: 5000 },
        evidencePack: {
          version: 1,
          tasks: [{
            index: 0,
            title: 'MCP client entry',
            query: 'Locate MCP client creation and config',
            evidence: [
              { path: 'kun/src/mcp-transport.ts', ranges: [[72, 108]] },
              { path: 'kun/src/mcp-transport.ts', ranges: [[120, 140]] },
              { path: 'kun/src/mcp-types.ts', ranges: [[67, 94]] }
            ],
            uncertainties: ['Read result was truncated; more source data may be available.']
          }],
          uncertainties: []
        }
      })
    }
    await act(async () => { renderer = create(createElement(SubagentCallCard, { block: partialMultiBlock })) })
    const root = renderer!.root
    expect(instanceText(root.findByProps({ 'data-testid': 'fast-context-file-count' }))).toBe('2 files')
    expect(instanceText(root.findByProps({ 'data-subagent-trailing': true }))).toBe('5.00s')

    // A folded partial result keeps its file count, a visible "Partial" badge and the duration on one line.
    expect(root.findByProps({ 'data-testid': 'fast-context-card-toggle' }).props['aria-expanded']).toBe(false)
    expect(instanceText(root.findByProps({ 'data-testid': 'fast-context-status' }))).toBe('Partial')
    expect(instanceText(root.findByProps({ 'data-subagent-trailing': true }))).toBe('5.00s')

    // No-matches structured result stays visually distinct from failure.
    const emptyBlock: ToolBlock = {
      kind: 'tool',
      id: 'tool_fc_no_matches',
      turnId: 'turn_parent',
      createdAt: '2026-12-10T00:00:00.000Z',
      summary: 'fast_context',
      status: 'success',
      toolKind: 'tool_call',
      detail: JSON.stringify({
        version: '1',
        query: 'Find createSdkMcpClient in renderer',
        durationMs: 1200,
        evidence: []
      }),
      meta: { toolName: 'fast_context' }
    }
    await act(async () => { renderer!.update(createElement(SubagentCallCard, { block: emptyBlock })) })
    expect(instanceText(renderer!.root.findByProps({ 'data-testid': 'fast-context-no-matches-badge' }))).toBe('No matches')
    expect(instanceText(renderer!.root.findByProps({ 'data-subagent-trailing': true }))).toBe('1.20s')
    await openFastContext(renderer!.root)
    expect(instanceText(renderer!.root.findByProps({ 'data-testid': 'fast-context-empty' }))).toBe('No file evidence was returned.')
  })

  it('shows live Searching status when a running retrieval is collapsed', async () => {
    const runningBlock: ToolBlock = {
      ...fastContextBlock('running'),
      id: 'tool_fc_running_collapse',
      meta: {
        toolName: 'fast_context',
        metadata: {
          batch: { round: 1, ops: [{ id: 'op1', kind: 'read', target: 'mcp-transport.ts', status: 'running' }] },
          metrics: { summary: { elapsedMs: 3400 } }
        }
      }
    }
    await act(async () => { renderer = create(createElement(SubagentCallCard, { block: runningBlock })) })
    const root = renderer!.root
    expect(instanceText(root.findByProps({ 'data-subagent-trailing': true }))).toBe('3.4s')
    await act(async () => { root.findByProps({ 'data-testid': 'fast-context-card-toggle' }).props.onClick() })
    expect(instanceText(root.findByProps({ 'data-testid': 'fast-context-status' }))).toBe('Searching')
    expect(root.findByProps({ 'data-testid': 'subagent-stop-button' })).toBeTruthy()
  })
})

/** Settled retrievals fold to one line; open the first folded card to inspect it. */
async function openFastContext(root: ReactTestInstance): Promise<void> {
  const toggle = root.findAllByProps({ 'data-testid': 'fast-context-card-toggle' })
    .find((node) => node.type === 'button' && node.props['aria-expanded'] === false)
  if (toggle) await act(async () => toggle.props.onClick())
}

function fastContextBlock(status: 'running' | 'completed'): ToolBlock {
  return {
    kind: 'tool',
    id: 'tool_fast_context',
    turnId: 'turn_parent',
    createdAt: '2026-08-13T00:00:00.000Z',
    summary: 'fast_context',
    status: status === 'completed' ? 'success' : 'running',
    toolKind: 'tool_call',
    detail: JSON.stringify({
      status,
      label: 'Fast Context retrieval',
      child: {
        childId: 'child_fast_context',
        status,
        profile: 'explore',
        profileName: 'Repository Explorer',
        model: 'gpt-5.6-mini'
      },
      evidencePack: {
        version: 1,
        tasks: [{
          index: 0,
          title: 'Renderer card',
          query: 'Trace SubagentCallCard',
          evidence: [
            {
              path: 'src/renderer/src/components/chat/SubagentCallCard.tsx',
              ranges: [[42, 44]],
              reason: 'Imports the card dependencies'
            },
            {
              path: 'src/renderer/src/components/chat/SubagentCallCard.tsx',
              ranges: [[56, 70]],
              excerpt: 'export function SubagentCallCard'
            }
          ],
          conclusion: 'The card handles child navigation.',
          uncertainties: []
        }],
        uncertainties: []
      }
    }),
    meta: { toolName: 'fast_context' }
  }
}

function instanceText(instance: ReactTestInstance): string {
  return instance.children.map((child) => typeof child === 'string' ? child : instanceText(child)).join('')
}
