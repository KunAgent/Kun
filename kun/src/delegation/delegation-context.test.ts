import { describe, expect, it } from 'vitest'
import { createManagerToolProvider } from '../adapters/tool/manager-tool-provider.js'
import { createAdeManagerContext } from '../ade/manager-context.js'
import type { AgentRosterEntry, AgentRosterLaneStatus } from '../contracts/agent-roster.js'
import { TopicBriefDocumentSchema, TOPIC_BRIEF_DOCUMENT_VERSION } from '../contracts/topic-brief.js'
import { delegationContextBlock, planningTeamContextBlocks } from '../loop/model-step-preparation-helpers.js'
import { buildToolPreferenceInstruction } from '../prompt/kun-system-prompt.js'
import { createDelegationContext } from './delegation-context.js'

const ok: AgentRosterLaneStatus = { state: 'ok' }
const blocked: AgentRosterLaneStatus = { state: 'blocked', code: 'engine_not_ready', message: 'signed out' }

function entry(id: string, owns: string | undefined, lanes: Partial<AgentRosterEntry['lanes']> = {}): AgentRosterEntry {
  return {
    id, source: 'configured', name: id, description: '', ...(owns ? { owns } : {}), surfaces: ['shared'],
    mode: 'subagent', toolPolicy: 'readOnly', engine: { kind: 'lane-default' },
    facts: { writes: false, resumable: true, liveProgress: true, kunTools: true, userInput: true },
    lanes: { delegate: ok, worker: ok, graph: ok, conversation: ok, ...lanes }
  }
}

const context = (entries: AgentRosterEntry[], enabled = true) =>
  createDelegationContext({ roster: { list: async () => entries }, enabled: () => enabled })

async function codePrompt(enabled: boolean, everEnabled: boolean, owns: boolean, autopilot = false) {
  const provider = createManagerToolProvider({ manager: {} as never, harnessList: {} as never })
  const names = new Set(['delegate_task'])
  for (const tool of provider.tools) {
    if (tool.shouldAdvertise?.({
      threadId: 't1', turnId: 'turn', workspace: '/repo', workspaceMode: 'code',
      collaborationEnabled: enabled, collaborationEverEnabled: everEnabled,
      approvalPolicy: 'on-request', abortSignal: new AbortController().signal, awaitApproval: async () => 'deny'
    })) names.add(tool.name)
  }
  const manager = createAdeManagerContext({
    teams: { byManager: async () => null }, dispatches: { list: async () => [] },
    questions: { listOpen: async () => [] }, harnessSummary: async () => undefined,
    topicBriefs: { get: async () => TopicBriefDocumentSchema.parse({
      version: TOPIC_BRIEF_DOCUMENT_VERSION, threadId: 't1', revision: 0, autopilot, createdAt: '', updatedAt: ''
    }) }
  })
  const roles = context(owns ? [entry('reviewer', 'review diffs'), entry('builder', 'isolated edits', { delegate: blocked })] : [])
  const planning = await planningTeamContextBlocks({ orchestration: 'direct', agentSurface: 'code' }, false,
    { workspaceMode: 'code', relation: 'primary', collaboration: { enabled, everEnabled } },
    't1', undefined, manager, undefined, roles, names)
  const guidance = buildToolPreferenceInstruction([...names].map(name => ({ name, description: '' })), { dedicatedWorkflow: planning.autopilot })
  return [...planning.blocks.map(block => block.content), guidance].join('\n')
}

describe('delegation context block', () => {
  for (const owns of [true, false]) {
    it.each([[true, true], [false, false], [false, true]])(
      `uses one Code routing rule with owns=${owns}, enabled=%s, everEnabled=%s`, async (enabled, everEnabled) => {
        const prompt = await codePrompt(enabled, everEnabled, owns)
        expect(prompt.match(/Prefer `delegate_task`/g)).toHaveLength(1)
        expect(prompt).toContain('never dispatch the same deliverable twice')
        expect(prompt).not.toMatch(/worker_dispatch|parallel workstreams|create one worker per piece|Dispatch ladder/)
        expect(prompt.includes('reviewer: review diffs')).toBe(owns)
        expect(prompt.includes('builder: isolated edits')).toBe(owns && enabled)
        expect(prompt.includes('disabled for new work')).toBe(!enabled && everEnabled)
        if (enabled) {
          expect(prompt).toContain('isolation, independent progress tracking or separate acceptance')
          expect(prompt).toContain('`worker_send` for follow-up')
          expect(prompt).toContain('`worker_create` for one')
          expect(prompt).toContain('`worker_create_batch` for several')
        } else expect(prompt).not.toMatch(/worker_create|worker_send/)
      })
  }

  it('preserves Autopilot research and acceptance rules only with new work enabled', async () => {
    const prompt = await codePrompt(true, true, true, true)
    expect(prompt).toContain('Chief orchestrator')
    expect(prompt).toContain('taskKind: "research"')
    expect(prompt).toContain('worker_verdict')
    expect(prompt).not.toMatch(/Prefer `delegate_task`|Choose Workers/)
    expect(await codePrompt(false, true, true, true)).not.toMatch(/Chief orchestrator|worker_create/)
  })

  it('renders nothing without reachable owners or with delegation turned off', async () => {
    expect(await context([entry('explore', undefined), entry('offline', 'review', { delegate: blocked, worker: blocked })])({ threadId: 't1' })).toBeUndefined()
    expect(await context([entry('reviewer', 'owns review')], false)({ threadId: 't1' })).toBeUndefined()
  })

  it('reaches only top-level native conversations', async () => {
    const resolve = async () => 'roles'
    const top = { workspace: '/repo', relation: 'primary' as const }
    expect(await delegationContextBlock('direct', top, 't1', resolve)).toMatchObject({ kind: 'delegation', content: 'roles' })
    expect(await delegationContextBlock('graph', top, 't1', resolve)).toBeNull()
    expect(await delegationContextBlock('direct', { ...top, parentThreadId: 'parent' }, 't1', resolve)).toBeNull()
    expect(await delegationContextBlock('direct', { ...top, harnessId: 'codex' }, 't1', resolve)).toBeNull()
  })
})
