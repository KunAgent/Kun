import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CoreMemoryRecordJson } from '../../agent/kun-contract'
import type { MemoryTimelineResult } from '../../agent/kun-runtime-memory-timeline'
import i18n from '../../i18n'
import { MemoryRecordLifecycle } from './MemoryRecordLifecycle'
import { canUseTimeline } from './MemoryTimeline'
import { hiddenProposal } from '../../../../../kun/src/memory/memory-timeline-policy'

const start = '2026-04-01T00:00:00.000Z'
const now = '2026-04-12T00:00:00.000Z'
const record: CoreMemoryRecordJson = { id: 'mem_pm', scope: 'project', project: '/repo a', workspace: '/repo a/local',
  revision: 2, content: 'pnpm', createdAt: start, updatedAt: now, timelineManaged: true, timelinePending: 1 }
const result: MemoryTimelineResult = {
  memoryId: record.id, managed: true, revision: 3, status: 'resolved', content: 'pnpm', selectedRevision: 1,
  effectiveAt: now, knownAt: now, outcome: 'query',
  entries: [{ revision: 1, recordedAt: start, effectiveFrom: start, kind: 'base', content: 'pnpm', reason: 'original', source: 'original' }],
  proposals: [{ id: 'pending_1', base: 1, recordedAt: now, reason: 'New toolchain', source: 'stale',
    change: { kind: 'set', content: 'bun' } }]
}
const response = (patch: Partial<MemoryTimelineResult> = {}) => ({ ok: true, body: JSON.stringify({ ...result, ...patch }) })

describe('memory detail timeline', () => {
  let view: ReactTestRenderer
  const runtimeRequest = vi.fn(), onChanged = vi.fn()
  const text = () => JSON.stringify(view.toJSON())
  const open = () => view.root.findByProps({ className: 'memory-history memory-timeline' }).props.onToggle({ currentTarget: { open: true } })
  const button = (label: string) => view.root.findAllByType('button').find(node => node.children.includes(label))!
  const fill = (type: 'input' | 'textarea' | 'select', index: number, value: string) =>
    act(() => view.root.findAllByType(type)[index].props.onChange({ target: { value } }))
  beforeEach(async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('window', { kunGui: { runtimeRequest } })
    runtimeRequest.mockReset().mockResolvedValue(response()); onChanged.mockReset()
    await i18n.changeLanguage('en')
    await act(async () => { view = create(createElement(MemoryRecordLifecycle, { record, onChanged })) })
  })
  afterEach(() => { act(() => view.unmount()); vi.unstubAllGlobals() })

  it('keeps confirmed management actions for an unavailable body without opening or restoring it', async () => {
    const damaged = { ...record, content: '[unresolved]', timelineUnresolved: true, timelineBodyUnavailable: true } as const
    await act(async () => view.update(createElement(MemoryRecordLifecycle, { record: damaged, onChanged })))
    expect(text()).toContain('excluded from answers')
    expect(text()).not.toContain('[unresolved]')
    expect(canUseTimeline(damaged)).toBe(false)
    for (const action of ['Disable', 'Forget', 'Permanently erase']) expect(button(action).props.disabled).toBeFalsy()
    await act(async () => button('Permanently erase').props.onClick())
    expect(button('Erase permanently').props.disabled).toBe(true)
    expect(runtimeRequest).not.toHaveBeenCalled()
    await fill('input', 0, record.id)
    await act(async () => button('Erase permanently').props.onClick())
    expect(JSON.parse(runtimeRequest.mock.calls[0][2])).toEqual({ action: 'erase', expectedRevision: record.revision,
      confirmation: { memoryId: record.id, irreversible: true } })
    await act(async () => view.update(createElement(MemoryRecordLifecycle, { record: { ...damaged, disabledAt: now }, onChanged })))
    expect(button('Restore').props.disabled).toBe(true)
  })

  it('loads only on expansion, sends both local dates as instants and makes dated results read-only', async () => {
    expect(runtimeRequest).not.toHaveBeenCalled()
    await act(async () => { open(); open() })
    expect(runtimeRequest).toHaveBeenCalledOnce()
    expect(runtimeRequest).toHaveBeenCalledWith('/v1/memory/mem_pm/timeline?workspace=%2Frepo+a%2Flocal&project=%2Frepo+a',
      'POST', JSON.stringify({ action: 'query' }))
    expect(text()).toContain('New toolchain')
    fill('input', 0, '2026-04-09T09:00'); fill('input', 1, '2026-04-10T13:30')
    runtimeRequest.mockResolvedValueOnce(response({ proposals: [] }))
    await act(async () => button('Look up').props.onClick())
    expect(JSON.parse(runtimeRequest.mock.calls[1][2])).toEqual({ action: 'query',
      effectiveAt: new Date('2026-04-09T09:00').toISOString(), knownAt: new Date('2026-04-10T13:30').toISOString() })
    expect(text()).toContain('read-only')
    expect(text()).not.toMatch(/New toolchain|Accept and record|Confirm change/)
    await act(async () => button('Back to now').props.onClick())
    expect(button('Accept and record')).toBeDefined()
    expect(onChanged).not.toHaveBeenCalled()
  })

  it.each([['Accept and record', 'accept'], ['Reject proposal', 'reject']])('uses the inspected revision for %s and fences double clicks', async (label, action) => {
    await act(async () => open())
    runtimeRequest.mockResolvedValueOnce(response({ revision: 4, outcome: action === 'accept' ? 'committed' : 'rejected', proposals: [] }))
    const click = button(label).props.onClick
    await act(async () => { click(); click() })
    expect(runtimeRequest).toHaveBeenCalledTimes(2)
    expect(JSON.parse(runtimeRequest.mock.calls[1][2])).toEqual({ action, expectedRevision: 3, proposalId: 'pending_1', operationId: expect.any(String) })
    expect(onChanged).toHaveBeenCalledOnce()
  })

  it('shows only a rejection action for a hidden proposal, using the returned ID and revision', async () => {
    runtimeRequest.mockResolvedValueOnce(response({ proposals: [{ ...result.proposals[0], ...hiddenProposal }] }))
    await act(async () => open())
    expect(text()).toContain('Proposal pending_1 contains forgotten information')
    expect(text()).not.toMatch(/Accept and record|New toolchain|\[unavailable\]|kun:memory-timeline/)
    expect(text()).toContain('pnpm')
    runtimeRequest.mockResolvedValueOnce(response({ outcome: 'rejected', revision: 4, proposals: [] }))
    await act(async () => button('Reject proposal').props.onClick())
    expect(JSON.parse(runtimeRequest.mock.calls[1][2])).toEqual({ action: 'reject', expectedRevision: 3,
      operationId: expect.any(String), proposalId: 'pending_1' })
    expect(onChanged).toHaveBeenCalledOnce()
  })

  it.each(['en', 'zh'])('distinguishes extracted facts from summaries and explains ineligibility (%s)', async lang => {
    await act(async () => { await i18n.changeLanguage(lang) })
    const consolidation = { sourceMemoryIds: [], sourceSessionIds: ['session'], reason: 'extracted', evidenceStatus: 'user-stated' as const }
    const fact: CoreMemoryRecordJson = { ...record, type: 'fact', authority: 'reference', consolidation,
      timelineManaged: undefined, timelinePending: undefined }
    expect(canUseTimeline(fact)).toBe(true)
    expect(canUseTimeline({ ...fact, type: 'insight' })).toBe(false)
    expect(canUseTimeline({ ...fact, authority: 'directive' })).toBe(false)
    await act(async () => view.update(createElement(MemoryRecordLifecycle, { record: fact, onChanged })))
    expect(text()).toContain(lang === 'zh' ? '直接从证据中提炼' : 'Extracted directly')
    expect(text()).toContain('memory-history memory-timeline')
    const summary = { ...fact, consolidation: { ...consolidation, sourceMemoryIds: ['mem_source'] } }
    expect(canUseTimeline(summary)).toBe(false)
    await act(async () => view.update(createElement(MemoryRecordLifecycle, { record: summary, onChanged })))
    expect(text()).not.toContain('memory-history memory-timeline')
    expect(text()).toContain(lang === 'zh' ? '不能使用时间线' : 'Timelines are unavailable')
    expect(runtimeRequest).not.toHaveBeenCalled()
  })

  it('keeps an empty knowledge window read-only even if the clock precedes the first entry', async () => {
    runtimeRequest.mockResolvedValueOnce(response({ entries: [], proposals: [], status: 'unknown',
      selectedRevision: undefined, content: undefined }))
    await act(async () => open())
    expect(text()).toContain('read-only')
    expect(text()).not.toMatch(/New toolchain|Accept and record|Confirm change/)
  })

  it('allows withdrawal by event ID after redaction, even when the record revision did not change', async () => {
    const base = result.entries[0]
    const plan = { ...base, revision: 2, kind: 'set', source: 'user', content: 'yarn' } as const
    runtimeRequest.mockResolvedValueOnce(response({ entries: [base, plan], proposals: [] }))
    await act(async () => open())
    fill('select', 0, 'correct'); fill('select', 1, '2')
    expect(text()).toContain('yarn')
    runtimeRequest.mockResolvedValueOnce(response({ entries: [base, { ...plan, content: undefined, reason: '[unavailable]' }], proposals: [] }))
    await act(async () => button('Back to now').props.onClick())
    expect(text()).not.toMatch(/yarn|\[unavailable\]/)
    const options = () => view.root.findAllByType('select')[1].findAllByType('option').map(o => o.props.value)
    fill('select', 0, 'revert'); expect(options()).toEqual(['', 1])
    fill('select', 0, 'correct'); expect(options()).toEqual([''])
    fill('select', 0, 'cancel'); expect(options()).toEqual(['', 2])
    expect(text()).toContain('Text hidden')
    fill('select', 1, '2'); fill('input', 2, 'Withdraw plan')
    await act(async () => button('Confirm change').props.onClick())
    expect(JSON.parse(runtimeRequest.mock.calls[2][2])).toEqual({ action: 'commit', operationId: expect.any(String),
      expectedRevision: 3, change: { kind: 'cancel', target: 2 }, reason: 'Withdraw plan' })
  })

  it('requires a fresh restore instead of approving a retired proposal target', async () => {
    const base = result.entries[0]
    runtimeRequest.mockResolvedValueOnce(response({ revision: 4, entries: [base,
      { ...base, revision: 2, kind: 'set', content: 'yarn' },
      { ...base, revision: 4, kind: 'cancel', target: 2, content: undefined }
    ], proposals: [{ ...result.proposals[0], base: 2, change: { kind: 'revert', target: 2 } }] }))
    await act(async () => open())
    expect(text()).toContain('target was withdrawn')
    expect(button('Accept and record')).toBeUndefined()
    expect(button('Reject proposal')).toBeDefined()
    fill('select', 0, 'revert')
    expect(view.root.findAllByType('select')[1].findAllByType('option').map(o => o.props.value)).toEqual(['', 1, 2])
  })

  it('offers only the live tip of a correction chain for another correction', async () => {
    const base = result.entries[0]
    runtimeRequest.mockResolvedValueOnce(response({ revision: 4, proposals: [], entries: [base,
      { ...base, revision: 2, kind: 'set', content: 'v2' },
      { ...base, revision: 3, kind: 'correct', target: 2, content: 'v3' },
      { ...base, revision: 4, kind: 'correct', target: 3, content: 'v4' }
    ] }))
    await act(async () => open())
    fill('select', 0, 'correct')
    const targets = view.root.findAllByType('select')[1].findAllByType('option')
    expect(targets.map(option => option.props.value)).toEqual(['', 4])
  })

  it('validates half-open ranges and never reports a concurrent edit as committed', async () => {
    await act(async () => open())
    fill('select', 0, 'override')
    fill('input', 2, '2026-04-15T08:00'); fill('input', 3, '2026-04-15T08:00')
    fill('textarea', 0, '**npm**'); fill('input', 4, 'One day')
    await act(async () => button('Confirm change').props.onClick())
    expect(text()).toContain('Check the times')
    expect(runtimeRequest).toHaveBeenCalledOnce()
    fill('input', 3, '2026-04-16T08:00')
    runtimeRequest.mockResolvedValueOnce(response({ revision: 5, outcome: 'pending' }))
    await act(async () => button('Confirm change').props.onClick())
    expect(JSON.parse(runtimeRequest.mock.calls[1][2])).toMatchObject({ action: 'commit', expectedRevision: 3, reason: 'One day',
      change: { kind: 'override', content: '**npm**', effectiveFrom: new Date('2026-04-15T08:00').toISOString(),
        effectiveTo: new Date('2026-04-16T08:00').toISOString() } })
    expect(text()).toContain('not applied')
    expect(onChanged).not.toHaveBeenCalled()
  })

  it('hides out-of-scope data on failure and rejects mismatched responses', async () => {
    for (const patch of [{ disabledAt: now }, { deletedAt: now }, { supersededAt: now }, { validFrom: start }, { authority: 'directive' as const }]) {
      expect(canUseTimeline({ ...record, ...patch })).toBe(false)
    }
    runtimeRequest.mockResolvedValueOnce(response({ memoryId: 'different' }))
    await act(async () => open())
    expect(text()).not.toContain('New toolchain')
    expect(view.root.findByProps({ role: 'alert' })).toBeDefined()
    await act(async () => button('Back to now').props.onClick())
    runtimeRequest.mockResolvedValueOnce({ ok: false, body: '{}' })
    await act(async () => button('Accept and record').props.onClick())
    expect(text()).not.toContain('New toolchain')
    expect(runtimeRequest).toHaveBeenCalledTimes(3)
    expect(onChanged).not.toHaveBeenCalled()
  })
})
