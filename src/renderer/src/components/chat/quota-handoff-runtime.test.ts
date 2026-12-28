// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QuotaCommandSchema, type QuotaCommand } from '../../../../../kun/src/contracts/quota-coordination'
import type { ChatState, SendMessageOverrides } from '../../store/chat-store-types'
import type { QuotaTurn } from '../../store/quota-handoff-events'
import { resolveDirectSendComposerSelection } from '../../store/chat-store-send-composer-selection'
import { clearProviderQuotaListCache } from '../../hooks/provider-quota-list-cache'
import { sourceForGroup } from './use-composer-sources'
import { choiceFor, emptyOrder, eligible, orderKey, orderedBackups, readOrder, readSwitchHistory, writeOrder, type QuotaOrder } from './quota-handoff-order'
import { createQuotaRecovery, probeAllowance, type RecoveryNotice } from './quota-handoff-runtime'
import type { ComposerSource } from './composer-source-types'

const plan = (id: string, preset = 'minimax') => sourceForGroup({ providerId: id, accountId: `${id}-acct`, label: id,
  presetSource: preset, presetMode: 'token-plan', modelIds: [`${id}-model`] }, 'kun', 'Kun', [], '/repo', true)
const native = (id: string) => sourceForGroup({ providerId: 'ade-cred:native-login', label: id, modelIds: [`${id}-model`] }, id, id, [], '/repo', true)
const gpt = plan('ChatGPT', 'codex'), mini = plan('MiniMax'), kimi = plan('Kimi', 'kimi')
const codex = native('codex'), claude = native('claude-code'), devin = native('devin')
const named = (id: string, accountId = `owner-${id}`) => sourceForGroup({
  providerId: `ade-cred:native-login:${id}`, accountId, label: id, modelIds: ['sonnet']
}, 'claude-code', 'Claude Code', [], '/repo', true)
const work = named('work'), personal = named('personal'), spare = named('spare')
const sources = [gpt, mini, kimi, codex, claude, devin, work, personal, spare]
const asTurn = (source: ComposerSource, turnId = 'turn'): QuotaTurn => ({
  harnessId: source.harnessId, threadId: 't', turnId, mode: 'agent', model: source.models[0],
  providerId: source.quota.kind === 'subscription' ? source.quota.request.providerId || 'default' : source.groupId,
  accountId: source.quota.kind === 'provider' ? source.quota.accountId ?? ''
    : source.quota.kind === 'subscription' ? source.quota.request.accountId ?? '' : '',
  credentialMode: source.harnessId === 'kun' ? '' : 'native-login', execution: { sandboxMode: 'read-only' }
})
function harness(current: ComposerSource, patch: Partial<QuotaOrder> = {}, coordinated = false) {
  const order = { ...emptyOrder(), enabled: true, ...patch }
  writeOrder(orderKey(current), order)
  const thread = { id: 't', workspace: '/repo', title: 'Fix the search bar', agentSurface: 'code' }
  const state = {
    activeThreadId: thread.id, route: 'chat', runtimeConnection: 'ready', threads: [thread],
    blocks: [{ kind: 'user', text: 'DO NOT COPY TRANSCRIPT' }, { kind: 'tool', text: 'PRIVATE TOOL OUTPUT' }],
    activeThreadTodos: { threadId: thread.id, items: [{ content: 'Retest layout', status: 'pending' }] },
    clawChannels: [], queuedMessages: [], lastSettledTurnId: 't:turn', composerHarnessId: current.harnessId,
    composerModel: current.models[0], composerProviderId: asTurn(current).providerId, composerCredentialMode: asTurn(current).credentialMode,
    composerModelGroups: [], composerExecutionSettings: { sandboxMode: 'read-only' }
  } as unknown as ChatState
  const catalog = { sources, currentId: current.id, model: current.models[0], zh: true }
  const probe = vi.fn(async (_source: ComposerSource, _model: string): Promise<number | { left: number; updatedAt: number; resetsAt?: number } | undefined> => 51)
  const send = vi.fn(async (_text: string, _mode?: string, _options?: SendMessageOverrides) => true)
  const create = vi.fn(async (options?: Parameters<ChatState['createThread']>[0]) => {
    if (!options?.activationGuard?.()) return null
    state.activeThreadId = 'new'
    state.blocks = []
    state.threads.push({ ...state.threads[0], id: 'new' })
    controller.check()
    return 'new'
  })
  const select = vi.fn(async (id: string) => { state.activeThreadId = id })
  state.selectThread = select
  state.sendMessage = send
  state.createThread = create
  state.setComposerHarness = (id, mode) => { state.composerHarnessId = id; state.composerCredentialMode = mode ?? '' }
  state.setComposerModel = (id, provider) => { state.composerModel = id; state.composerProviderId = provider ?? '' }
  let notice: RecoveryNotice | null = null
  const controller = createQuotaRecovery({ get: () => state, catalog: () => catalog, notify: (n) => { notice = n }, probe: coordinated ? undefined : probe })
  return { state, catalog, probe, send, create, select, controller, notice: () => notice, order, start: () => controller.start(asTurn(current)) }
}

beforeEach(() => { localStorage.clear(); clearProviderQuotaListCache() })
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); localStorage.clear(); clearProviderQuotaListCache() })

describe('desktop quota coordination', () => {
  const version = '09c3f06a-090f-4f1a-beb9-1606527371a0'
  const lease = '09c3f06a-090f-4f1a-beb9-1606527371a1'
  function bridge(reply: (cmd: QuotaCommand) => unknown) {
    const commands: QuotaCommand[] = []
    const runtimeRequest = vi.fn(async (path: string, method: string, body: string) => {
      if (path !== '/v1/quota-coordination' || method !== 'POST') throw new Error('Unexpected request')
      const command = QuotaCommandSchema.parse(JSON.parse(body))
      commands.push(command)
      const result = reply(command)
      return { ok: !!result, body: JSON.stringify(result) }
    })
    vi.stubGlobal('kunGui', { runtimeRequest })
    return commands
  }
  const health = { version, confidence: 'live', left: 44, running: 0, reserved: false }
  it.each(['remaining', 'least-used', 'reset'] as const)('orders by %s, uses a lease, and releases after definite rejection', async strategy => {
    const commands = bridge(cmd => cmd.action === 'health' ? cmd.target.providerId === 'MiniMax'
      ? { ...health, left: 20, running: 2, resetsAt: 200 } : { ...health, resetsAt: 100 } : { lease })
    const h = harness(gpt, { plans: [choiceFor(mini), choiceFor(kimi)], strategy }, true)
    h.send.mockResolvedValueOnce(false)
    h.start()
    await vi.waitFor(() => expect(h.notice()?.kind).toBe('failed'))
    expect(commands.map(cmd => cmd.action)).toEqual(['health', 'health', 'reserve', 'release'])
    expect(commands[2]).toMatchObject({ target: { providerId: 'Kimi', accountId: 'Kimi-acct' }, turnId: 'turn', version })
    expect(h.send.mock.calls[0][2]?.quotaContinuation).toMatchObject({ lease, expectedLatestTurnId: 'turn' })
    expect(commands[3]).toEqual({ action: 'release', lease })
  })
  it('skips a lost reservation without reusing the previous review and never releases an uncertain admission', async () => {
    const commands = bridge(cmd => cmd.action === 'health' ? health
      : cmd.action === 'reserve' && cmd.target.accountId === 'owner-spare' ? { lease } : undefined)
    const h = harness(work, { agents: [choiceFor(personal), choiceFor(spare)] }, true)
    h.send.mockImplementationOnce(async (_text, _mode, opts) => { opts?.onQuotaAdmissionUnknown?.(); return false })
    h.start()
    await vi.waitFor(() => expect(h.notice()?.kind).toBe('confirm'))
    expect(commands.map(cmd => cmd.action)).toEqual(['health'])
    h.notice()!.confirm!('first only')
    await vi.waitFor(() => expect(h.notice()?.to).toContain('spare'))
    expect(h.send).not.toHaveBeenCalled()
    h.notice()!.confirm!('second only')
    await vi.waitFor(() => expect(h.notice()?.kind).toBe('unknown'))
    expect(h.send.mock.calls[0][0]).toBe('second only')
    expect(commands.map(cmd => cmd.action)).not.toContain('release')
  })
  it('watches only the failed account when explicitly enabled, without sending a prompt', async () => {
    const commands = bridge(cmd => cmd.action === 'health' ? { ...health, left: 0 } :
      { threadId: 't', turnId: 'turn', status: 'waiting', createdAt: 1, nextCheck: 60001 })
    const h = harness(work, { fallback: 'background' }, true)
    h.start()
    await vi.waitFor(() => expect(h.notice()?.kind).toBe('background'))
    expect(commands[1]).toMatchObject({ action: 'watch', threadId: 't', turnId: 'turn', version, target: { accountId: 'owner-work' } })
    expect(h.send).not.toHaveBeenCalled()
    expect(h.create).not.toHaveBeenCalled()
  })
})

describe('authorized subscription order', () => {
  it('keeps Kun plans together in the Agent queue, excluding shared, missing and paid routes', () => {
    const api = { ...plan('paid'), billing: 'api' as const }
    const pool = { ...plan('pool'), failoverQuotaModelIds: ['pool-model'] }
    const order: QuotaOrder = { ...emptyOrder(), enabled: true, agents: [choiceFor(devin), 'kun', choiceFor(claude)],
      plans: [choiceFor(gpt), choiceFor(api), choiceFor(pool), choiceFor(kimi, 'gone'), choiceFor(mini)] }
    expect(orderedBackups(codex, [...sources, api, pool], order)).toEqual([choiceFor(devin), choiceFor(mini), choiceFor(claude)])
    expect(orderedBackups(gpt, sources, { ...order, agents: [choiceFor(codex)] })).toEqual([choiceFor(mini)])
    expect(eligible(native('antigravity'), 'antigravity-model')).toBe(false)
    expect(orderedBackups(codex, sources, { ...order, enabled: false })).toEqual([])
    expect(orderedBackups(codex, sources, { ...order, policy: 'notify' })).toEqual([])
    expect(orderedBackups(gpt, sources, { ...order, policy: 'notify' })).toEqual([choiceFor(mini)])
  })
  it('rejects named SDK slots without an account owner and unverified Go aliases', () => {
    const cursor = (accountId?: string) => sourceForGroup({
      providerId: 'ade-cred:provider:office', accountId, label: 'Office', modelIds: ['main']
    }, 'cursor', 'Cursor', [], '/repo', true)
    expect(eligible(named('office', ''), 'sonnet')).toBe(false)
    expect(eligible(cursor(), 'main')).toBe(false)
    expect(eligible(cursor('owner'), 'main')).toBe(true)
    expect(eligible(plan('go-alias', 'OpenCode-Go'), 'go-alias-model')).toBe(false)
  })
  it('does not turn a malformed preference into permission', () => {
    localStorage.setItem(orderKey(gpt), JSON.stringify({ ...emptyOrder(), enabled: true, agents: [null] }))
    expect(readOrder(orderKey(gpt))).toEqual(emptyOrder())
  })
  it('requires a fresh matching account and uses remaining, not used percentage', async () => {
    const read = vi.fn()
    vi.stubGlobal('kunGui', { listProviderQuotas: read })
    const entry = { providerId: 'MiniMax', accountId: 'MiniMax-acct', status: 'available',
      metrics: [{ id: '5h', label: '5h', usedPercent: 12, unit: 'percent' }] }
    for (const [change, result] of [[{}, 88], [{ stale: true }, undefined], [{ accountId: 'other' }, undefined],
      [{ metrics: [] }, undefined], [{ status: 'error' }, undefined]] as const) {
      clearProviderQuotaListCache()
      read.mockResolvedValueOnce({ entries: [{ ...entry, ...change }] })
      expect(await probeAllowance(mini, mini.models[0])).toBe(result)
    }
    expect(read).toHaveBeenCalledWith({ providerId: 'MiniMax', forceRefresh: true })
  })
})

describe('live quota continuation', () => {
  it('recovers once from a missing first reading after two independent positive samples', async () => {
    vi.useFakeTimers()
    const h = harness(work, { fallback: 'wait' })
    h.probe.mockResolvedValueOnce(undefined).mockResolvedValue(80)
    h.start(); await vi.advanceTimersByTimeAsync(60000)
    expect(h.send).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(240000)
    expect(h.send).toHaveBeenCalledTimes(1)
    expect(h.send.mock.calls[0][2]?.quotaContinuation?.recovered).toBe(true)
  })
  it.each(['empty', 'removed', 'error'])('continues past a %s recipient without transferring consent or edits', async reason => {
    const h = harness(work, { agents: [choiceFor(personal), choiceFor(spare)] })
    h.start(); await vi.waitFor(() => expect(h.notice()?.to).toContain('personal'))
    const old = h.notice()!
    if (reason === 'removed') h.catalog.sources = sources.filter(s => s !== personal)
    else if (reason === 'empty') h.probe.mockResolvedValueOnce(0)
    else h.probe.mockRejectedValueOnce(new Error('offline'))
    old.confirm!('only for personal')
    await vi.waitFor(() => expect(h.notice()?.to).toContain('spare'))
    expect(h.notice()?.kind).toBe('confirm')
    expect(h.notice()?.summary).not.toContain('only for personal')
    expect(h.create).not.toHaveBeenCalled()
    old.confirm!('stale'); old.dismiss()
    h.notice()!.confirm!('only for spare')
    await vi.waitFor(() => expect(h.notice()?.kind).toBe('sent'))
    expect(h.send).toHaveBeenCalledExactlyOnceWith('only for spare', 'agent', expect.objectContaining({ accountId: 'owner-spare' }))
  })
  it('rolls a rejected handoff back to the original task and account', async () => {
    const h = harness(work, { agents: [choiceFor(personal)] })
    h.send.mockResolvedValueOnce(false)
    h.start(); await vi.waitFor(() => expect(h.notice()?.kind).toBe('confirm'))
    h.notice()!.confirm!('reviewed')
    await vi.waitFor(() => expect(h.notice()?.kind).toBe('failed'))
    expect(h.state).toMatchObject({ activeThreadId: 't', composerProviderId: 'work', composerModel: 'sonnet' })
    expect(h.state.threads.map(t => t.id)).toEqual(['t', 'new'])
    expect(h.send).toHaveBeenCalledTimes(1)
  })
  it.each(['navigate', 'uncertain'])('does not roll back or replay after %s', async reason => {
    const h = harness(work, { agents: [choiceFor(personal)] })
    h.send.mockImplementationOnce(async (_text, _mode, opts) => {
      if (reason === 'navigate') h.state.activeThreadId = 'other'
      else opts?.onQuotaAdmissionUnknown?.()
      return false
    })
    h.start(); await vi.waitFor(() => expect(h.notice()?.kind).toBe('confirm'))
    h.notice()!.confirm!('reviewed')
    await vi.waitFor(() => expect(h.send).toHaveBeenCalledTimes(1))
    if (reason === 'uncertain') expect(h.notice()?.kind).toBe('unknown')
    expect(h.select).not.toHaveBeenCalled()
    expect(h.state.activeThreadId).toBe(reason === 'navigate' ? 'other' : 'new')
  })
  it('selects named accounts separately, never reuses the SDK session, and records the exact recipient', async () => {
    const h = harness(work, { agents: [choiceFor(personal), choiceFor(spare), choiceFor(devin)] })
    expect(readOrder(orderKey(work))).toEqual(h.order)
    expect(readOrder(orderKey(named('work', 'new-owner'))).enabled).toBe(false)
    expect(orderedBackups(work, [work, named('personal', 'changed'), spare], h.order)).toEqual([choiceFor(spare)])
    expect(eligible(plan('go-two', 'opencode-go'), 'go-two-model')).toBe(false)
    h.probe.mockResolvedValueOnce(0)
    h.start()
    await vi.waitFor(() => expect(h.notice()?.kind).toBe('confirm'))
    expect(h.probe.mock.calls.map(([s]) => s.label)).toEqual(['personal', 'spare'])
    expect(h.notice()).toMatchObject({ from: 'Claude Code · work · sonnet', to: 'Claude Code · spare', model: 'sonnet' })
    expect(h.create).not.toHaveBeenCalled()
    h.notice()!.confirm!('Only this summary')
    await vi.waitFor(() => expect(h.notice()?.kind).toBe('sent'))
    expect(h.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ forceNew: true, providerId: 'spare' }))
    const opts = h.send.mock.calls[0][2]!
    expect(opts).toMatchObject({ expectedThreadId: 'new', quotaContinuation: { summaryOnly: true, remaining: [choiceFor(devin)] } })
    expect(resolveDirectSendComposerSelection({ state: h.state, queued: undefined, overrides: opts, adeEligible: true, adeDraft: undefined }))
      .toMatchObject({ composerHarnessId: 'claude-code', composerProviderId: 'spare', composerAccountId: 'owner-spare' })
    expect(readSwitchHistory()[0]).toMatchObject({ from: 'Claude Code · work · sonnet', to: 'Claude Code · spare · sonnet', action: 'handoff' })
  })
  it('cancels on any execution setting change during a probe or a confirmation and guards admission', async () => {
    const execution = { sandboxMode: 'workspace-write', approvalPolicy: 'never', approvalReviewer: 'agent' } as const
    for (const change of [{ sandboxMode: 'read-only' }, { approvalPolicy: 'on-request' }, { approvalReviewer: 'user' }] as const) {
      const h = harness(gpt, { plans: [choiceFor(mini)] })
      h.state.composerExecutionSettings = execution
      h.controller.start({ ...asTurn(gpt), execution })
      expect(h.probe).toHaveBeenCalledTimes(1)
      h.state.composerExecutionSettings = { ...execution, ...change }
      await Promise.resolve()
      expect(h.notice()).toBeNull()
      expect(h.send).not.toHaveBeenCalled()
    }
    const cross = harness(work, { agents: [choiceFor(personal)] })
    cross.start()
    await vi.waitFor(() => expect(cross.notice()?.kind).toBe('confirm'))
    const confirm = cross.notice()!.confirm!
    cross.state.composerExecutionSettings = execution
    cross.controller.check()
    confirm('revoked')
    expect(cross.notice()).toBeNull()
    expect(cross.create).not.toHaveBeenCalled()
    const h = harness(gpt, { plans: [choiceFor(mini)] })
    h.send.mockImplementationOnce(async (_text, _mode, options) => {
      h.state.composerExecutionSettings = execution
      return options!.submissionGuard!()
    })
    h.start()
    await vi.waitFor(() => expect(h.notice()?.kind).toBe('failed'))
    expect(h.state.composerProviderId).toBe('ChatGPT')
  })
  it('still waits for the original account under notify-only with configured targets', async () => {
    vi.useFakeTimers()
    const h = harness(work, { policy: 'notify', fallback: 'wait', agents: [choiceFor(personal), choiceFor(codex)] })
    h.probe.mockResolvedValueOnce(0).mockResolvedValueOnce(60)
    h.start(); await vi.advanceTimersByTimeAsync(0)
    expect(h.notice()?.kind).toBe('waiting')
    await vi.advanceTimersByTimeAsync(60000)
    expect(h.probe.mock.calls.map(([s]) => s.label)).toEqual(['work', 'work'])
    expect(h.send.mock.calls[0][2]).toMatchObject({ providerId: 'work', accountId: 'owner-work', expectedThreadId: 't' })
    expect(h.create).not.toHaveBeenCalled()
  })
  it('skips unavailable plans, resumes the same thread once, then walks only the untried tail', async () => {
    const h = harness(gpt, { plans: [choiceFor(mini), choiceFor(kimi)], agents: [choiceFor(claude)] })
    h.probe.mockResolvedValueOnce(undefined)
    h.start(); h.start()
    await vi.waitFor(() => expect(h.notice()?.kind).toBe('sent'))
    expect(h.send).toHaveBeenCalledTimes(1)
    const opts = h.send.mock.calls[0][2]!
    expect(opts).toMatchObject({ expectedThreadId: 't', sandboxMode: 'read-only', orchestration: 'direct',
      quotaContinuation: { expectedLatestTurnId: 'turn', remaining: [choiceFor(claude)] } })
    expect(resolveDirectSendComposerSelection({ state: h.state, queued: undefined, overrides: opts, adeEligible: true, adeDraft: undefined }))
      .toMatchObject({ composerHarnessId: 'kun', composerProviderId: 'Kimi', composerAccountId: 'Kimi-acct', composerModel: 'Kimi-model' })
    expect(h.create).not.toHaveBeenCalled()
    h.catalog.currentId = kimi.id; h.catalog.model = kimi.models[0]; h.state.lastSettledTurnId = 't:second'
    h.controller.start({ ...asTurn(kimi, 'second'), continuation: opts.quotaContinuation })
    await vi.waitFor(() => expect(h.notice()?.kind).toBe('confirm'))
    expect(h.probe.mock.calls.map(([s]) => s.id)).toEqual([mini.id, kimi.id, claude.id])
    expect(h.send).toHaveBeenCalledTimes(1)
  })
  it('requires explicit confirmation and sends just the reviewed text to a new session, once', async () => {
    const h = harness(codex, { agents: ['kun'], plans: [choiceFor(mini)] })
    h.start()
    await vi.waitFor(() => expect(h.notice()?.kind).toBe('confirm'))
    const notice = h.notice()!
    expect(notice.summary).toContain('Retest layout')
    expect(notice.summary).not.toMatch(/TRANSCRIPT|TOOL OUTPUT/)
    expect(h.create).not.toHaveBeenCalled(); expect(h.send).not.toHaveBeenCalled()
    notice.confirm!('   '); notice.confirm!('Edited handoff'); notice.confirm!('duplicate')
    await vi.waitFor(() => expect(h.notice()?.kind).toBe('sent'))
    expect(h.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ forceNew: true, workspaceRoot: '/repo', harnessId: 'kun' }))
    expect(h.send).toHaveBeenCalledExactlyOnceWith('Edited handoff', 'agent', expect.objectContaining({
      expectedThreadId: 'new', providerId: 'MiniMax', model: 'MiniMax-model', accountId: 'MiniMax-acct', harnessId: 'kun'
    }))
    expect(readSwitchHistory()[0].action).toBe('handoff')
    expect(JSON.stringify(readSwitchHistory())).not.toContain('Edited handoff')
  })
  it('does not send after dismissal, revoked settings, or invalidation of the suggested model', async () => {
    for (const invalidate of ['dismiss', 'disable', 'remove', 'quota'] as const) {
      const h = harness(gpt, { agents: [choiceFor(claude)] })
      h.start(); await vi.waitFor(() => expect(h.notice()?.kind).toBe('confirm'))
      const before = h.notice()!
      if (invalidate === 'dismiss') before.dismiss()
      if (invalidate === 'disable') writeOrder(orderKey(gpt), emptyOrder())
      if (invalidate === 'remove') h.catalog.sources = [gpt]
      if (invalidate === 'quota') h.probe.mockResolvedValueOnce(0)
      before.confirm!('no longer current')
      await Promise.resolve(); await Promise.resolve()
      expect(h.create).not.toHaveBeenCalled(); expect(h.send).not.toHaveBeenCalled()
    }
  })
  it('invalidates pending reads on a new send, queue or thread switch', async () => {
    for (const changes of [{ busy: true }, { activeThreadId: 'other' }, { queuedMessages: [{}] }, { lastSettledTurnId: 't:new' }]) {
      const h = harness(gpt, { plans: [choiceFor(mini)] })
      h.start(); Object.assign(h.state, changes); h.controller.check()
      await Promise.resolve()
      expect(h.notice()).toBeNull(); expect(h.send).not.toHaveBeenCalled()
    }
  })
  it('never crosses agents under notify-only, even with a configured backup', () => {
    const h = harness(gpt, { agents: [choiceFor(claude)], policy: 'notify' })
    h.start(); expect(h.notice()?.kind).toBe('paused')
    expect(h.probe).not.toHaveBeenCalled(); expect(h.send).not.toHaveBeenCalled()
  })
  it('stops polling stale readings at the deadline and allows only one manual attempt', async () => {
    vi.useFakeTimers()
    const h = harness(work, { fallback: 'wait' })
    h.probe.mockResolvedValue({ left: 70, updatedAt: Date.now() })
    h.start()
    await vi.advanceTimersByTimeAsync(31 * 60000)
    expect(h.notice()?.kind).toBe('manual')
    expect(h.send).not.toHaveBeenCalled()
    const count = h.probe.mock.calls.length
    await vi.advanceTimersByTimeAsync(10 * 60000)
    expect(h.probe).toHaveBeenCalledTimes(count)
    const resume = h.notice()!.resume!
    resume(); resume()
    await vi.advanceTimersByTimeAsync(1)
    expect(h.send).toHaveBeenCalledTimes(1)
    expect(h.send.mock.calls[0][2]?.quotaContinuation).toMatchObject({ recovered: true, expectedLatestTurnId: 'turn' })
  })

  it('does not count a pre-reset sample or an old timestamp as evidence', async () => {
    vi.useFakeTimers()
    const h = harness(work, { fallback: 'wait' })
    const now = Date.now()
    h.probe.mockResolvedValueOnce({ left: 0, updatedAt: now, resetsAt: now + 6 * 60000 })
      .mockResolvedValueOnce({ left: 80, updatedAt: now + 5 * 60000 })
      .mockResolvedValueOnce({ left: 80, updatedAt: now - 1 })
      .mockImplementation(async () => ({ left: 80, updatedAt: Date.now() }))
    h.start()
    await vi.advanceTimersByTimeAsync(6 * 60000)
    expect(h.send).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(60000)
    expect(h.send).toHaveBeenCalledTimes(1)
  })

  it('removes credentials from both the preview and edited cross-account text', async () => {
    const h = harness(work, { agents: [choiceFor(personal)] })
    h.state.threads[0].title = 'Retest token=test_sensitive_data'
    h.start(); await vi.waitFor(() => expect(h.notice()?.kind).toBe('confirm'))
    expect(h.notice()?.summary).not.toContain('test_sensitive_data')
    h.notice()!.confirm!('Check API_KEY=mock_credential')
    await vi.waitFor(() => expect(h.notice()?.kind).toBe('sent'))
    expect(h.send.mock.calls[0][0]).toBe('Check API_KEY=<redacted>')
    expect(h.send.mock.calls[0][2]?.quotaContinuation).toMatchObject({ summaryOnly: true, expectedLatestTurnId: null })
  })

  it('waits for a verified reset, never retries an initial positive sample, and resumes once', async () => {
    vi.useFakeTimers()
    const h = harness(gpt, { fallback: 'wait' })
    h.probe.mockResolvedValueOnce(20).mockResolvedValueOnce(0).mockResolvedValueOnce(32)
    h.start(); await vi.advanceTimersByTimeAsync(60000)
    expect(h.notice()?.kind).toBe('waiting'); expect(h.send).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(60000)
    expect(h.send).toHaveBeenCalledTimes(1)
    const continuation = h.send.mock.calls[0][2]!.quotaContinuation!
    expect(continuation.recovered).toBe(true)
    h.state.lastSettledTurnId = 't:second'
    h.controller.start({ ...asTurn(gpt, 'second'), continuation })
    await vi.advanceTimersByTimeAsync(180000)
    expect(h.send).toHaveBeenCalledTimes(1); expect(h.notice()?.kind).toBe('paused')
  })
})
