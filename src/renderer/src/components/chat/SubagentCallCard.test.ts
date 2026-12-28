import { createElement } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ToolBlock } from '../../agent/types'
import { UltraTurn } from './UltraRunStatus'
import { SubagentCallCard, SubagentGroup } from './SubagentCallCard'

const selectThread = vi.fn(async () => undefined)

vi.mock('../../agent/registry', () => ({
  getProvider: () => ({ getThreadDetail: async () => ({ fastContextSteps: [] }) })
}))

vi.mock('../../store/chat-store', () => ({
  useChatStore: (selector: (state: { selectThread: typeof selectThread }) => unknown) =>
    selector({ selectThread })
}))

vi.mock('react-i18next', () => {
  const labels: Record<string, string> = {
    subagentAgentLabel: 'Agent',
    subagentModelLabel: 'Model',
    subagentNotRecorded: 'Not recorded',
    subagentDefaultName: 'Subagent',
    subagentStatusQueued: 'Queued',
    subagentStatusRunning: 'Running',
    subagentStatusDone: 'Done',
    subagentStatusFailed: 'Failed',
    subagentStatusStopped: 'Stopped',
    subagentStatusAwaiting: 'Awaiting approval',
    subagentOpenSession: 'Open sub-session',
    subagentOpenSessionShort: 'Open',
    subagentGeneratedBadge: 'Generated',
    subagentResultExternalized: 'Externalized',
    exploreKindBadge: 'Explore',
    exploreTaskDefaultTitle: 'Explore task',
    exploreViewProcess: 'View explore process',
    exploreViewProcessShort: 'Open',
    exploreViewProcessSteps: 'View explore process · {{count}} steps',
    exploreExpandConclusion: 'Show conclusion',
    explorePeekPreview: 'Preview',
    subagentSwarmTitle: '{{count}} subagents',
    subagentSwarmRunning: '{{count}} running',
    subagentSwarmQueued: '{{count}} queued',
    subagentSwarmDone: '{{count}} done',
    'subagentsPanel.role.explore.name': 'Repository Explorer',
    'subagentsPanel.role.general.name': 'General Agent'
  }
  return {
    initReactI18next: { type: '3rdParty', init: () => undefined },
    useTranslation: () => ({
      t: (key: string, fallback?: string | { defaultValue?: string; count?: number }) => {
        if (typeof fallback === 'object' && fallback && 'count' in fallback && key === 'exploreViewProcessSteps') {
          return `View explore process · ${fallback.count} steps`
        }
        if (typeof fallback === 'object' && fallback && 'count' in fallback && key === 'subagentSteps') {
          return `${fallback.count} steps`
        }
        if (typeof fallback === 'object' && fallback?.count != null && labels[key]) {
          return labels[key].replace('{{count}}', String(fallback.count))
        }
        return labels[key] ?? (typeof fallback === 'string' ? fallback : fallback?.defaultValue) ?? key
      }
    })
  }
})

describe('SubagentCallCard route metadata', () => {
  let renderer: ReactTestRenderer | undefined

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  })

  afterEach(async () => {
    if (renderer) await act(async () => renderer?.unmount())
    renderer = undefined
  })

  it('keeps one inline control when Ultra requests turn into identified children and then results', async () => {
    const update = async (...blocks: ToolBlock[]) => {
      const element = createElement(UltraTurn.Provider, { value: true }, createElement(SubagentGroup, { blocks, inTranscript: true }))
      await act(async () => { if (renderer) renderer.update(element); else renderer = create(element) })
      return renderer!.root.findByProps({ 'data-inline-agent-toggle': true })
    }
    const task = (label: string, status: string): ToolBlock => {
      const block = childBlock({ childLabel: label, childStatus: status }, { status }, label)
      if (status === 'starting') {
        block.meta = { toolName: 'delegate_task' }
        block.detail = JSON.stringify({ label, prompt: 'private' })
      }
      block.status = status === 'completed' ? 'success' : status === 'failed' ? 'error' : 'running'
      return block
    }
    const toggle = await update(task('Map', 'starting'))
    expect(instanceText(toggle)).toContain('inlineAgentStarting')
    expect(instanceText(toggle)).not.toMatch(/Running|private/)
    expect(toggle.props['aria-expanded']).toBe(false)
    expect(instanceText(await update(task('Map', 'running'), task('FX', 'queued')))).toContain('1 queued · 1 running')
    expect(instanceText(await update(task('Map', 'running'), task('FX', 'running')))).toContain('inlineAgentParallel')
    expect(instanceText(await update(task('Map', 'completed'), task('FX', 'failed')))).toContain('ultraChildFailed')
    const done = await update(task('Map', 'completed'), task('FX', 'completed'))
    expect(instanceText(done)).toMatch(/Map.*FX.*inlineAgentCompleted/)
    expect(done.findAllByProps({ 'data-active': true })).toHaveLength(0)
    await act(async () => done.props.onClick())
    expect(renderer!.root.findAllByProps({ 'data-testid': 'subagent-call-card' })).toHaveLength(2)
  })

  it('keeps delegated explore roles and their avatars together in an Ultra investigation', async () => {
    const blocks = ['Explore', 'Alternatives'].map(role => {
      const block = childBlock({ childStatus: 'running', childProfile: 'explore', childLauncher: 'delegate_task' }, { status: 'running' }, role)
      block.status = 'running'
      block.meta = { ...block.meta, callId: `call_kun_ultra_${role.toLowerCase()}_1`, ultraStage: `Ultra · ${role}` }
      return block
    })
    await act(async () => { renderer = create(createElement(SubagentGroup, { blocks })) })
    expect(instanceText(renderer!.root)).toContain('Ultra · ultraParallel')
    const toggle = renderer!.root.findByProps({ 'data-testid': 'subagent-group-toggle' })
    const roles = (root: ReactTestInstance) => root.findAll((node) => node.type === 'span' && !!node.props['data-subagent-role'])
      .map((node) => node.props['data-subagent-role'])
    expect(roles(toggle)).toEqual(['research', 'alternatives'])
    await act(async () => toggle.props.onClick())
    expect(roles(renderer!.root)).toEqual(['research', 'alternatives', 'research', 'alternatives'])
    expect(renderer!.root.findAllByProps({ 'data-testid': 'subagent-stop-button' })).toHaveLength(2)
    await act(async () => { renderer!.update(createElement(SubagentGroup, { blocks: [blocks[0]!] })) })
    expect(instanceText(renderer!.root)).toContain('Ultra · ultraExplore')
    expect(instanceText(renderer!.root)).not.toContain('ultraParallel')
  })

  it.each([0, 999, 1000])('labels a settled Ultra group only for actual overlap (second start: %i ms)', async (offset) => {
    const blocks = ['Explore', 'Alternatives'].map((role, i) => {
      const block = childBlock({ childProfile: 'explore', attemptStartedAt: new Date(i * offset).toISOString(),
        attemptDurationMs: 1000 }, {}, role)
      block.meta = { ...block.meta, callId: `call_kun_ultra_${role.toLowerCase()}_1`, ultraStage: `Ultra · ${role}` }
      return block
    })
    await act(async () => { renderer = create(createElement(SubagentGroup, { blocks })) })
    const text = instanceText(renderer!.root)
    expect(text.includes('ultraPeak')).toBe(offset < 1000)
    expect(text).not.toContain('ultraParallel')
  })

  it('keeps the adapter, route and role icons in their own slots across disclosure and history', async () => {
    const blocks = ['external', 'routed', 'local', 'duplicate'].map((id, index) => childBlock({
      childLabel: id, childModel: 'claude-model', childProfile: 'general', childSeq: index + 1
    }, {
      ...(id === 'local' ? {} : { route: { harnessId: 'codex' } }),
      summary: `Public ${id}`, durationMs: 1000 + index
    }, id))
    blocks[0]!.meta = { ...blocks[0]!.meta, bridgedHarnessId: 'opencode',
      externalSubagent: { source: 'claude-code', status: 'completed', label: 'external', summary: 'External report' } }
    await act(async () => { renderer = create(createElement(SubagentGroup, { blocks })) })
    const toggle = renderer!.root.findByProps({ 'data-testid': 'subagent-group-toggle' })
    const icons = (root: ReactTestInstance) => root.findAll(n => !!n.props['data-agent-icon']).map(n => n.props['data-agent-icon'])
    expect(icons(toggle)).toEqual(['opencode', 'claude-code', 'codex'])
    expect(instanceText(toggle)).toContain('+1')
    await act(async () => toggle.props.onClick())
    const rows = renderer!.root.findAllByProps({ 'data-testid': 'subagent-call-card' })
    expect(rows.map(icons)).toEqual([['claude-code'], ['codex'], [], ['codex']])
    rows.forEach((row, i) => expect(row.findAllByProps({ 'data-crew-portrait': i })).toHaveLength(1))
    const activity = renderer!.root.findByProps({ 'data-crew-activity': true })
    expect(instanceText(activity)).toContain('Public duplicate')
    expect(instanceText(activity)).not.toContain('External report')
    await act(async () => activity.findByType('button').props.onClick())
    expect(instanceText(activity)).toContain('External report')
    expect(instanceText(activity)).not.toContain('Public external')
    expect(icons(activity.findAllByProps({ 'data-crew-update': 'result' })[0])).toEqual(['codex', 'opencode'])
  })

  it('keeps the task title separate from the recorded built-in agent and model', async () => {
    await act(async () => {
      renderer = create(createElement(SubagentCallCard, {
        block: childBlock({
          childLabel: 'Greeting Agent 1',
          childProfile: 'general',
          childProfileName: 'General Agent',
          childModel: 'gpt-5.6-sol'
        }, {
          summary: 'Hello! How can I help?',
          model: 'older-result-model'
        })
      }))
    })

    const metadata = renderer!.root.findByProps({ 'data-testid': 'subagent-route-metadata' })
    expect(metadata.props['data-agent-id']).toBe('general')
    expect(metadata.props['data-model']).toBe('gpt-5.6-sol')
    expect(avatarGroupCount(renderer!.root)).toBe(1)
    expect(instanceText(metadata)).toContain('General Agent (general)')
    expect(instanceText(renderer!.root)).toContain('Greeting Agent 1')
    expect(instanceText(renderer!.root)).toContain('Hello! How can I help?')
  })

  it('renders generated identity and model from a replayed tool result', async () => {
    await act(async () => {
      renderer = create(createElement(SubagentCallCard, {
        block: childBlock(undefined, {
          profile: 'generated:ipc-investigator:12345678',
          profileName: 'IPC Investigator',
          model: 'gpt-5.6-terra',
          summary: 'IPC path verified.'
        })
      }))
    })

    const metadata = renderer!.root.findByProps({ 'data-testid': 'subagent-route-metadata' })
    expect(metadata.props['data-agent-id']).toBe('generated:ipc-investigator:12345678')
    expect(metadata.props['data-model']).toBe('gpt-5.6-terra')
    expect(instanceText(metadata)).toContain('IPC Investigator (generated:ipc-investigator:12345678)')
  })

  it('shows externalized result metadata without changing child-session navigation', async () => {
    selectThread.mockClear()
    await act(async () => {
      renderer = create(createElement(SubagentCallCard, {
        block: childBlock(undefined, {
          summary: 'bounded preview',
          summaryTruncated: true,
          resultRef: {
            artifactId: 'art_large_result',
            byteSize: 90_000,
            lineCount: 2_500,
            mimeType: 'text/markdown'
          }
        })
      }))
    })

    expect(renderer!.root.findByProps({
      'data-testid': 'subagent-result-externalized'
    })).toBeDefined()
    await act(async () => {
      renderer!.root.findByProps({ 'data-testid': 'explore-open-process-button' })
        .props.onClick({ stopPropagation: () => undefined })
    })
    expect(selectThread).toHaveBeenCalledWith('child_tool_delegate')
  })

  it('restores a persisted PPT agent result and opens its child session', async () => {
    selectThread.mockClear()
    await act(async () => {
      renderer = create(createElement(SubagentCallCard, {
        block: {
          kind: 'tool',
          id: 'tool_ppt_history',
          createdAt: '2026-08-07T00:00:00.000Z',
          summary: 'ppt_agent',
          status: 'success',
          toolKind: 'tool_call',
          detail: JSON.stringify({
            childId: 'child_ppt_history',
            status: 'completed',
            title: 'Product launch deck',
            summary: 'Created the PPT deck and exported it.',
            profile: 'ppt',
            profileName: 'PPT Agent',
            model: 'deepseek-v4-pro',
            toolInvocations: 4
          }),
          meta: { toolName: 'ppt_agent' }
        }
      }))
    })

    const metadata = renderer!.root.findByProps({ 'data-testid': 'subagent-route-metadata' })
    expect(metadata.props['data-agent-id']).toBe('ppt')
    expect(metadata.props['data-model']).toBe('deepseek-v4-pro')
    expect(instanceText(renderer!.root)).toContain('Product launch deck')
    expect(instanceText(renderer!.root)).toContain('Done')

    const open = renderer!.root.findByProps({ 'data-testid': 'explore-open-process-button' })
    await act(async () => {
      open.props.onClick({ stopPropagation() {} })
    })
    expect(selectThread).toHaveBeenCalledWith('child_ppt_history')
  })

  it('labels missing legacy identity and omits an empty model instead of showing Not recorded', async () => {
    await act(async () => {
      renderer = create(createElement(SubagentCallCard, {
        block: childBlock(undefined, { summary: 'Legacy result.' })
      }))
    })

    const metadata = renderer!.root.findByProps({ 'data-testid': 'subagent-route-metadata' })
    expect(metadata.props['data-agent-id']).toBe('')
    expect(metadata.props['data-model']).toBe('')
    expect(instanceText(metadata)).toContain('Not recorded')
    expect(instanceText(metadata)).not.toContain('Model')
  })

  it('times overlapping children by wall clock and separates failed and stopped outcomes', async () => {
    const blocks = [
      childBlock({ attemptDurationMs: 60_000 }, {}, 'first'),
      childBlock({ attemptStartedAt: '2026-07-22T00:00:10Z', attemptDurationMs: 58_000, childStatus: 'failed' }, {}, 'second'),
      childBlock({ childStatus: 'aborted', childTerminationReason: 'user_stop' }, {}, 'third')
    ]
    await act(async () => { renderer = create(createElement(SubagentGroup, { blocks })) })
    const toggle = renderer!.root.findByProps({ 'data-testid': 'subagent-group-toggle' })
    expect(instanceText(toggle)).toContain('1 done · 1 Failed · 1 Stopped')
    expect(instanceText(toggle)).toContain('1m 08s')
    await act(async () => renderer!.update(createElement(SubagentGroup, {
      blocks: [...blocks, childBlock({}, { durationMs: undefined }, 'unknown')]
    })))
    expect(instanceText(toggle)).not.toContain('1m 08s')
    expect(instanceText(toggle)).toContain('+1')
  })

  it('shows independently comparable route metadata for every grouped child row', async () => {
    await act(async () => {
      renderer = create(createElement(SubagentGroup, {
        blocks: [
          childBlock({
            childId: 'child_general',
            childLabel: 'Greeting Agent 1',
            childProfile: 'general',
            childProfileName: 'General Agent',
            childModel: 'gpt-5.6-sol',
            childSeq: 1
          }, { summary: 'Hello.' }, 'tool_general'),
          childBlock({
            childId: 'child_explore',
            childLabel: 'Greeting Agent 2',
            childProfile: 'explore',
            childProfileName: 'Repository Explorer',
            childModel: 'gpt-5.6-terra',
            childSeq: 2
          }, { summary: 'Hi.' }, 'tool_explore')
        ]
      }))
    })

    const toggle = renderer!.root.findByProps({ 'data-testid': 'subagent-group-toggle' })
    expect(toggle.props['aria-expanded']).toBe(false)
    expect(instanceText(toggle)).toContain('2 done')
    await act(async () => toggle.props.onClick())
    const rows = renderer!.root.findAllByProps({ 'data-testid': 'subagent-route-metadata' })
    expect(rows).toHaveLength(2)
    expect(rows.map((row) => row.props['data-agent-id'])).toEqual(['general', 'explore'])
    expect(rows.map((row) => row.props['data-model'])).toEqual(['gpt-5.6-sol', 'gpt-5.6-terra'])
    expect(avatarGroupCount(toggle)).toBe(1)
    const cards = renderer!.root.findAllByProps({ 'data-testid': 'subagent-call-card' })
    expect(cards.map(avatarGroupCount)).toEqual([1, 1])
    expect(cards.map((card) => card.props['data-explore'])).toEqual(['false', 'false'])
  })

  it('renders an all-explore cluster as independent full cards without a subagent swarm header', async () => {
    const onOpenChildThread = vi.fn()
    await act(async () => {
      renderer = create(createElement(SubagentGroup, {
        onOpenChildThread,
        blocks: [
          exploreChildBlock({
            id: 'tool_explore_a',
            childId: 'child_a',
            childSeq: 1,
            title: 'Packaging config',
            summary: 'Checked packaging scripts.'
          }),
          exploreChildBlock({
            id: 'tool_explore_b',
            childId: 'child_b',
            childSeq: 2,
            title: 'Release workflow',
            summary: 'Checked release.yml.'
          })
        ]
      }))
    })

    const text = instanceText(renderer!.root)
    expect(renderer!.root.findByProps({ 'data-testid': 'explore-independent-stack' })).toBeTruthy()
    expect(renderer!.root.findAllByProps({ 'data-testid': 'subagent-call-card' })).toHaveLength(2)
    expect(avatarGroupCount(renderer!.root)).toBe(0)
    expect(text).toContain('Packaging config')
    expect(text).toContain('Release workflow')
    expect(text).not.toContain('subagents')
    expect(text).not.toContain('{{count}} subagents')

    await openFastContext(renderer!.root)
    const openButtons = renderer!.root.findAllByProps({ 'data-testid': 'explore-open-process-button' })
    expect(openButtons.length).toBeGreaterThanOrEqual(1)
    await act(async () => {
      openButtons[0].props.onClick({ stopPropagation() {} })
    })
    expect(onOpenChildThread).toHaveBeenCalledWith('child_a')
  })

  it('expands one aggregate explore result into live independent cards', async () => {
    const onOpenChildThread = vi.fn()
    await act(async () => {
      renderer = create(createElement(SubagentGroup, {
        onOpenChildThread,
        blocks: [exploreBatchBlock()]
      }))
    })

    const cards = renderer!.root.findAllByProps({ 'data-testid': 'subagent-call-card' })
    const text = instanceText(renderer!.root)
    expect(renderer!.root.findByProps({ 'data-testid': 'explore-independent-stack' })).toBeTruthy()
    expect(cards).toHaveLength(3)
    expect(cards.map((card) => card.props['data-explore'])).toEqual(['true', 'true', 'true'])
    expect(text).toContain('Runtime wiring')
    expect(text).toContain('Renderer cards')
    expect(text).toContain('Failure path')
    expect(text).toContain('Done')
    expect(text).toContain('Running')
    expect(text).toContain('Failed')
    expect(text).not.toContain('4 steps')
    expect(text).not.toContain('subagents')
    await openFastContext(cards[0]!)
    await act(async () => cards[0]!.findByProps({ 'data-testid': 'fast-context-footer-toggle' }).props.onClick())
    expect(instanceText(cards[0]!)).toContain('4 steps')

    const openButtons = renderer!.root.findAllByProps({ 'data-testid': 'explore-open-process-button' })
    await act(async () => {
      openButtons[1].props.onClick({ stopPropagation() {} })
    })
    expect(onOpenChildThread).toHaveBeenCalledWith('child_renderer')
  })

  it('prefers explore title and live activity on a running fast_context card', async () => {
    await act(async () => {
      renderer = create(createElement(SubagentCallCard, {
        block: {
          kind: 'tool',
          id: 'tool_explore_live',
          createdAt: '2026-08-07T00:00:00.000Z',
          summary: 'fast_context',
          status: 'running',
          toolKind: 'tool_call',
          detail: JSON.stringify({
            childId: 'child_voice',
            status: 'running',
            title: 'Voice transcription flow',
            query: 'Trace speech transcription',
            profile: 'explore'
          }),
          meta: {
            toolName: 'fast_context',
            child: {
              parentThreadId: 'thread_parent',
              parentTurnId: 'turn_parent',
              childId: 'child_voice',
              childLabel: 'Voice transcription flow',
              childProfile: 'explore',
              childProfileName: 'Repository Explorer',
              childModel: 'deepseek-v4-flash',
              childStatus: 'running',
              childSeq: 1,
              activity: {
                phase: 'tool',
                label: 'Reading tool timeline UI',
                toolName: 'read',
                startedAt: '2026-08-07T00:00:00.000Z',
                updatedAt: '2026-08-07T00:00:02.000Z'
              }
            }
          }
        }
      }))
    })

    expect(instanceText(renderer!.root)).toContain('Fast Context')
    expect(instanceText(renderer!.root)).toContain('Voice transcription flow')
    expect(instanceText(renderer!.root)).toContain('Reading tool timeline UI · read')
    expect(instanceText(renderer!.root)).not.toContain('fast_context')
    expect(instanceText(renderer!.root)).not.toContain('Not recorded')
    const card = renderer!.root.findByProps({ 'data-testid': 'subagent-call-card' })
    expect(card.props['data-activity-label']).toBe('Reading tool timeline UI · read')
    expect(card.props['data-explore']).toBe('true')
  })

  it('shows a summary-only Fast Context result while keeping step history collapsed', async () => {
    selectThread.mockClear()
    const onOpenChildThread = vi.fn()
    const conclusion = [
      '已找到完整链路。结论如下:',
      '## 1) 设置定义',
      '- 类型定义: ProviderRetryConfig'
    ].join('\n')
    await act(async () => {
      renderer = create(createElement(SubagentCallCard, {
        onOpenChildThread,
        block: {
          kind: 'tool',
          id: 'tool_explore_done',
          createdAt: '2026-08-07T00:00:00.000Z',
          summary: 'fast_context',
          status: 'success',
          toolKind: 'tool_call',
          detail: JSON.stringify({
            childId: 'child_tokens',
            status: 'completed',
            title: 'Token save label',
            summary: conclusion,
            profile: 'explore',
            profileName: 'Repository Explorer',
            model: 'deepseek-v4-flash',
            toolInvocations: 5
          }),
          meta: {
            toolName: 'fast_context',
            child: {
              parentThreadId: 'thread_parent',
              parentTurnId: 'turn_parent',
              childId: 'child_tokens',
              childLabel: 'Token save label',
              childProfile: 'explore',
              childStatus: 'completed',
              childSeq: 1,
              toolInvocations: 5
            }
          }
        }
      }))
    })

    const card = renderer!.root.findByProps({ 'data-testid': 'subagent-call-card' })
    expect(instanceText(renderer!.root)).not.toContain('已找到完整链路')
    await openFastContext(renderer!.root)
    expect(instanceText(renderer!.root)).toContain('已找到完整链路')
    expect(instanceText(renderer!.root)).toContain('ProviderRetryConfig')
    const toggle = card.findByProps({ 'data-testid': 'fast-context-footer-toggle' })
    expect(toggle.props['aria-expanded']).toBe(false)
    await act(async () => toggle.props.onClick())
    expect(toggle.props['aria-expanded']).toBe(true)
    expect(instanceText(renderer!.root)).toContain('No retrieval steps recorded.')
    expect(onOpenChildThread).not.toHaveBeenCalled()

    const openProcess = renderer!.root.findByProps({ 'data-testid': 'explore-open-process-button' })
    await act(async () => {
      openProcess.props.onClick({ stopPropagation() {} })
    })
    expect(onOpenChildThread).toHaveBeenCalledWith('child_tokens')
    expect(selectThread).not.toHaveBeenCalled()
  })

  it('never titles a completed explore card with the raw tool name', async () => {
    await act(async () => {
      renderer = create(createElement(SubagentCallCard, {
        block: {
          kind: 'tool',
          id: 'tool_explore_legacy',
          createdAt: '2026-08-07T00:00:00.000Z',
          summary: 'fast_context',
          status: 'success',
          toolKind: 'tool_call',
          detail: JSON.stringify({
            childId: 'child_legacy',
            status: 'completed',
            summary: 'Located save-tokens rendering in FloatingComposer.tsx',
            toolInvocations: 5
          }),
          meta: { toolName: 'fast_context' }
        }
      }))
    })

    await openFastContext(renderer!.root)
    const text = instanceText(renderer!.root)
    expect(text).toContain('Fast Context')
    expect(text).toContain('Located save-tokens rendering in FloatingComposer.tsx')
    expect(text).not.toMatch(/(^|[^a-z_])fast_context([^a-z_]|$)/i)
    expect(text).not.toContain('Not recorded')
  })

  it('shows Done when the tool result settled even if a stale child snapshot says running', async () => {
    await act(async () => {
      renderer = create(createElement(SubagentCallCard, {
        block: {
          kind: 'tool',
          id: 'tool_explore_stale',
          createdAt: '2026-08-07T00:00:00.000Z',
          summary: 'fast_context',
          status: 'success',
          toolKind: 'tool_call',
          detail: JSON.stringify({
            childId: 'child_stale',
            status: 'completed',
            summary: 'Located the save-tokens wiring.',
            toolInvocations: 4
          }),
          meta: {
            toolName: 'fast_context',
            child: {
              parentThreadId: 'thread_parent',
              parentTurnId: 'turn_parent',
              childId: 'child_stale',
              childProfile: 'explore',
              childProfileName: 'Repository Explorer',
              childStatus: 'running',
              childSeq: 1
            }
          }
        }
      }))
    })

    const text = instanceText(renderer!.root)
    expect(text).toContain('Done')
    expect(text).not.toContain('Running')
    expect(text).toContain('Located the save-tokens wiring.')
    const card = renderer!.root.findByProps({ 'data-testid': 'subagent-call-card' })
    expect(card.props['data-conclusion-expanded']).toBe('false')
    expect(card.props['data-activity-label']).toBe('')
  })

  it('shows Failed for a settled error result even when the child snapshot still says running', async () => {
    await act(async () => {
      renderer = create(createElement(SubagentCallCard, {
        block: {
          kind: 'tool',
          id: 'tool_delegate_stale_failed',
          createdAt: '2026-08-07T00:00:00.000Z',
          summary: 'delegate_task',
          status: 'error',
          toolKind: 'tool_call',
          detail: JSON.stringify({
            childId: 'child_failed_stale',
            status: 'failed',
            error: 'Child run failed after provider timeout.',
            toolInvocations: 2
          }),
          meta: {
            toolName: 'delegate_task',
            child: {
              parentThreadId: 'thread_parent',
              parentTurnId: 'turn_parent',
              childId: 'child_failed_stale',
              childProfile: 'general',
              childProfileName: 'General Agent',
              childStatus: 'running',
              childSeq: 1
            }
          }
        }
      }))
    })

    const text = instanceText(renderer!.root)
    expect(text).toContain('Failed')
    expect(text).not.toContain('Running')
    // Error body is collapsed by default on non-explore cards; the expand
    // affordance proves the terminal payload survived the stale snapshot.
    expect(text).toContain('Show conclusion')
    const card = renderer!.root.findByProps({ 'data-testid': 'subagent-call-card' })
    expect(card.props['data-activity-label']).toBe('')
  })

  it('shows proactive retry progress on the existing child card', async () => {
    await act(async () => {
      renderer = create(createElement(SubagentCallCard, {
        block: childBlock({
          childId: 'child_retry',
          childProfile: 'general',
          childProfileName: 'General Agent',
          proactiveRetry: { enabled: true, eligible: false, count: 1, limit: 3, remaining: 2 }
        }, {
          summary: 'Completed after retry.',
          proactiveRetry: { enabled: true, eligible: false, count: 1, limit: 3, remaining: 2 }
        })
      }))
    })

    expect(renderer!.root.findByProps({
      'data-testid': 'subagent-proactive-retry-progress'
    })).toBeDefined()
  })

})

/** Settled retrievals fold to one line; open the first folded card to inspect it. */
async function openFastContext(root: ReactTestInstance): Promise<void> {
  const toggle = root.findAllByProps({ 'data-testid': 'fast-context-card-toggle' })
    .find((node) => node.type === 'button' && node.props['aria-expanded'] === false)
  if (toggle) await act(async () => toggle.props.onClick())
}

function childBlock(
  child: Record<string, unknown> | undefined,
  detail: Record<string, unknown>,
  id = 'tool_delegate'
): ToolBlock {
  const childId = typeof child?.childId === 'string' ? child.childId : `child_${id}`
  return {
    kind: 'tool',
    id,
    createdAt: '2026-07-22T00:00:00.000Z',
    summary: typeof child?.childLabel === 'string' ? child.childLabel : 'Greeting Agent',
    status: 'success',
    toolKind: 'tool_call',
    detail: JSON.stringify({
      childId,
      status: 'completed',
      durationMs: 1_000,
      ...detail
    }),
    meta: {
      toolName: 'delegate_task',
      ...(child ? {
        child: {
          parentThreadId: 'thread_parent',
          parentTurnId: 'turn_parent',
          childId,
          childStatus: 'completed',
          childSeq: 1,
          ...child
        }
      } : {})
    }
  }
}

function exploreChildBlock(input: {
  id: string
  childId: string
  childSeq: number
  title: string
  summary: string
}): ToolBlock {
  return {
    kind: 'tool',
    id: input.id,
    createdAt: '2026-08-07T00:00:00.000Z',
    summary: 'fast_context',
    status: 'success',
    toolKind: 'tool_call',
    detail: JSON.stringify({
      childId: input.childId,
      status: 'completed',
      title: input.title,
      summary: input.summary,
      profile: 'explore',
      profileName: 'Repository Explorer',
      toolInvocations: 3
    }),
    meta: {
      toolName: 'fast_context',
      child: {
        parentThreadId: 'thread_parent',
        parentTurnId: 'turn_parent',
        childId: input.childId,
        childLabel: input.title,
        childProfile: 'explore',
        childProfileName: 'Repository Explorer',
        childModel: 'deepseek-v4-flash',
        childStatus: 'completed',
        childSeq: input.childSeq
      }
    }
  }
}

function exploreBatchBlock(): ToolBlock {
  return {
    kind: 'tool',
    id: 'tool_explore_batch',
    turnId: 'turn_parent',
    createdAt: '2026-08-07T00:00:00.000Z',
    summary: 'fast_context',
    status: 'running',
    toolKind: 'tool_call',
    detail: JSON.stringify({
      status: 'running',
      total: 3,
      completed: 1,
      failed: 1,
      children: [
        {
          index: 0,
          childId: 'child_runtime',
          title: 'Runtime wiring',
          query: 'Trace the runtime path',
          status: 'completed',
          summary: 'Runtime path located.',
          model: 'gpt-5.6-sol',
          profile: 'explore',
          profileName: 'Repository Explorer',
          toolInvocations: 4,
          durationMs: 2_000,
          usage: { totalTokens: 120 }
        },
        {
          index: 1,
          childId: 'child_renderer',
          title: 'Renderer cards',
          query: 'Inspect renderer cards',
          status: 'running',
          model: 'gpt-5.6-sol',
          profile: 'explore',
          profileName: 'Repository Explorer',
          toolInvocations: 2
        },
        {
          index: 2,
          childId: 'child_failure',
          title: 'Failure path',
          query: 'Inspect failure behavior',
          status: 'failed',
          error: 'Provider timeout',
          profile: 'explore',
          profileName: 'Repository Explorer',
          toolInvocations: 1
        }
      ]
    }),
    meta: { toolName: 'fast_context' }
  }
}

function instanceText(instance: ReactTestInstance): string {
  return instance.children
    .map((child) => typeof child === 'string' ? child : instanceText(child))
    .join('')
}

function avatarGroupCount(instance: ReactTestInstance): number {
  return instance.findAll((node) =>
    typeof node.props.className === 'string' && node.props.className.includes('ds-subagent-avatars')
  ).length
}
