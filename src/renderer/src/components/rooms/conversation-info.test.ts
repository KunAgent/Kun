// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentDirectActivity, AgentIdentity, Room, RoomMember } from '@shared/rooms-api'

const mocks = vi.hoisted(() => ({ models: {} as Record<string, unknown>, runtimeRequest: vi.fn() }))
vi.mock('../../agent/runtime-client', async (importActual) => ({
  ...await importActual<typeof import('../../agent/runtime-client')>(),
  rendererRuntimeClient: { runtimeRequest: mocks.runtimeRequest }
}))
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) => values ? `${key}:${JSON.stringify(values)}` : key,
    i18n: { language: 'en-US' }
  }),
  initReactI18next: { type: '3rdParty', init: () => undefined }
}))
vi.mock('./RoomAvatar', () => ({
  RoomAvatar: ({ label }: { label: string }) => createElement('span', { className: 'avatar' }, label),
  RoomAvatarGroup: ({ label }: { label: string }) => createElement('span', { className: 'avatar-group' }, label)
}))
vi.mock('./agent-client', async (importActual) => ({
  ...await importActual<typeof import('./agent-client')>(),
  useAgentResource: (path: string | null) => ({ data: path ? mocks.models[path.split('/')[3]] ?? null : null, error: '', refresh: () => undefined })
}))
import { KUN_DEFAULT_AGENT_ID } from '@shared/rooms-api'
import { PhoneImContext } from '../chat/PhoneImContext'
import { AgentInfoBoard } from './AgentInfoBoard'
import { GroupInfoBoard } from './GroupInfoBoard'
import {
  agentConversationStatus, memberConversationStatus, modelAccountLabel, modelProviderLabel, workspaceName
} from './conversation-info'
import { directFailureText } from './RoomDirectChat'

const member = (id: string, values: Partial<RoomMember> = {}): RoomMember => ({
  id, participantAgentId: id, displayName: id.toUpperCase(), role: 'developer', presetId: 'general', roleNotes: '',
  enabled: true, revision: 0, allowedRepositoryIds: [], ...values
} as RoomMember)
const agent = (values: Partial<AgentIdentity> = {}): AgentIdentity => ({
  schemaVersion: 1, id: 'alpha', name: 'Alpha', title: 'Research partner', instructions: 'Answer briefly.',
  defaultRole: 'reviewer', presetId: 'general', memory: { readEnabled: true, captureEnabled: false },
  revision: 2, createdAt: '2026-10-01T08:00:00.000Z', updatedAt: '2026-10-01T08:00:00.000Z', ...values
} as AgentIdentity)
const activity = (values: Record<string, unknown> = {}): AgentDirectActivity => ({
  requests: [], pendingCount: 0, approvals: [], userInputs: [], workspace: { path: '/work/alpha-notes', id: 'w' }, ...values
} as unknown as AgentDirectActivity)
const options = [{ model: 'deepseek-flash', providerId: 'deepseek', accountId: 'account:deepseek', providerLabel: 'DeepSeek',
  label: 'deepseek-flash', available: true, groupAvailable: true, fastAvailable: true }]

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals() })

describe('conversation info helpers', () => {
  it('ranks the user decisions above activity and setup', () => {
    expect(agentConversationStatus(agent(), activity())).toBe('idle')
    expect(agentConversationStatus(agent({ setup: { status: 'pending', startedAt: '2026-10-01T08:00:00.000Z' } }), null)).toBe('setup')
    expect(agentConversationStatus(agent(), activity({ active: { status: 'pending' } }))).toBe('queued')
    expect(agentConversationStatus(agent(), activity({ active: { status: 'running' } }))).toBe('working')
    expect(agentConversationStatus(agent(), activity({ active: { status: 'running' }, userInputs: [{}] }))).toBe('input')
    expect(agentConversationStatus(agent(), activity({ approvals: [{}], userInputs: [{}] }))).toBe('approval')
    expect(agentConversationStatus(agent({ archivedAt: '2026-10-02T08:00:00.000Z' }), activity({ approvals: [{}] }))).toBe('archived')
    expect(memberConversationStatus(member('a', { enabled: false }), ['a'], [])).toBe('paused')
    expect(memberConversationStatus(member('a'), ['a'], ['a'])).toBe('working')
    expect(memberConversationStatus(member('a'), [], ['a'])).toBe('waiting')
  })

  it('names providers from options and hides accounts that repeat the provider', () => {
    const binding = { model: 'deepseek-flash', providerId: 'deepseek', accountId: 'account:deepseek' }
    expect(modelProviderLabel(binding, options)).toBe('DeepSeek')
    expect(modelProviderLabel({ ...binding, accountId: undefined }, options)).toBe('DeepSeek')
    expect(modelProviderLabel({ model: 'm', providerId: 'local' }, options)).toBe('local')
    expect(modelAccountLabel(binding)).toBe('')
    expect(modelAccountLabel({ ...binding, accountId: 'account:work' })).toBe('work')
    expect(workspaceName('C:\\Users\\me\\notes\\')).toBe('notes')
  })

  it('localizes the generic runtime failure and keeps specific errors', () => {
    const t = (key: string) => 't:' + key
    expect(directFailureText({ status: 'failed', error: 'The response failed. Its partial output is retained; inspect the run or retry.' }, t))
      .toBe('t:directFailedPartial')
    expect(directFailureText({ status: 'failed' }, t)).toBe('t:directFailed')
    expect(directFailureText({ status: 'failed', error: 'Choose another model' }, t)).toBe('Choose another model')
    expect(directFailureText({ status: 'cancelled' }, t)).toBe('t:directStopped')
  })
})

describe('conversation info boards', () => {
  it('only exposes desktop phones and the existing IM action on the active Kun board', async () => {
    const openIm = vi.fn(), pair = vi.fn()
    const status = vi.fn(async () => ({ ready: true, grants: [{ id: 'g', name: 'Fixture phone', online: false }] }))
    const bridge = { isRemoteWeb: false, mobileLink: { direct: { status, pair } } }
    vi.stubGlobal('kunGui', bridge)
    const render = async (id: string, active = true) => act(async () => root.render(createElement(PhoneImContext.Provider, { value: openIm },
      createElement(AgentInfoBoard, { active, agent: agent({ id }), models: null, activity: null,
        room: { id: 'dm', conversationKind: 'user_agent', members: [member(id)], repositories: [] } as unknown as Room,
        onEditProfile: vi.fn(), onModels: vi.fn(), onNewContext: vi.fn(), onWorkspace: vi.fn(), onRemove: vi.fn() }))))
    await render('alpha'); await render(KUN_DEFAULT_AGENT_ID, false)
    expect(status).not.toHaveBeenCalled()
    await render(KUN_DEFAULT_AGENT_ID)
    expect(host.textContent).toContain('Fixture phone')
    host.querySelector<HTMLButtonElement>('[data-phone-im]')!.click()
    expect(openIm).toHaveBeenCalledOnce()
    expect(pair).not.toHaveBeenCalled()
    bridge.isRemoteWeb = true
    await render(KUN_DEFAULT_AGENT_ID)
    expect(host.querySelector('[data-phone-im]')).toBeNull()
  })

  it('manages stored memory using the scoped desktop requests, and resets on reopen', async () => {
    const room = { id: 'dm', conversationKind: 'user_agent', members: [member('alpha')], repositories: [] } as unknown as Room
    const props = { room, agent: agent(), models: null, activity: null, onEditProfile: vi.fn(), onModels: vi.fn(),
      onNewContext: vi.fn(), onWorkspace: vi.fn(), onRemove: vi.fn() }
    const path = '/v1/rooms/dm/agents/alpha/memories'
    const reply = (value: unknown, status = 200) => ({ ok: status === 200, status, body: JSON.stringify(value) })
    let entry = { id: 'memory-1', content: 'Synthetic preference', fingerprint: 'first',
      sources: [{ locator: 'room:dm/message:m', excerpt: 'Synthetic source' }, null] }
    let removed = false
    mocks.runtimeRequest.mockReset().mockResolvedValueOnce(reply({}, 503)).mockImplementation(async (url, method, body) => {
      if (method === 'GET') return reply({ entries: removed ? [] : [entry] })
      const patch = JSON.parse(body)
      if (method === 'POST') {
        if (url === '/v1/agents/alpha/memories/memory-1/impact-preview') {
          expect(patch).toEqual({ conversationId: 'dm', action: 'forget', extent: 'record_and_descendants' })
          return reply({ previewToken: 'token', affectedIds: [entry.id], affectedCount: 1 })
        }
        expect(url).toBe('/v1/agents/alpha/memory-operations/confirm')
        expect(patch).toEqual({ conversationId: 'dm', previewToken: 'token', clientRequestId: expect.any(String),
          confirmation: { memoryId: entry.id, irreversible: true } })
        removed = true
        return reply({ ok: true })
      }
      expect(url).toBe(path + '/memory-1')
      expect(patch.expectedFingerprint).toBe(entry.fingerprint)
      entry = { ...entry, content: patch.content, fingerprint: 'second' }
      return reply({ ok: true })
    })
    const click = async (key: string) => act(async () => {
      const button = [...host.querySelectorAll('button')].find((item) => item.textContent === key)
      expect(button, key).toBeDefined()
      button!.click()
    })
    const expand = async () => act(async () => host.querySelector('summary')!.click())
    await act(async () => root.render(createElement(AgentInfoBoard, props)))
    expect(host.textContent).toContain('conversationMemoryTitle')
    expect(mocks.runtimeRequest).not.toHaveBeenCalled()
    await click('conversationMemoryManage')
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('conversationMemoryLoadError')
    await click('conversationMemoryRetry')
    expect(mocks.runtimeRequest.mock.calls[1].slice(0, 2)).toEqual([`${path}?limit=20`, 'GET'])
    await expand()
    expect(host.querySelector('.conversation-memory-detail')?.textContent).toContain('Synthetic source')
    expect(host.textContent).toContain('conversationMemoryNoSource')
    await click('conversationMemoryEdit')
    const editor = host.querySelector('textarea')!
    expect(document.activeElement).toBe(editor)
    await act(async () => editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    expect(host.querySelector('textarea')).toBeNull()
    expect(document.activeElement).toBe(host.querySelector('summary'))
    expect(mocks.runtimeRequest.mock.calls.filter((call) => call[1] === 'PATCH')).toHaveLength(0)
    await click('conversationMemoryEdit')
    await act(async () => {
      const input = host.querySelector('textarea')!
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, 'Corrected fixture')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await click('conversationMemorySave')
    expect(host.textContent).toContain('conversationMemorySaved')
    await click('conversationMemoryClose')
    await click('conversationMemoryManage')
    expect(host.querySelector('summary')?.textContent).toBe('Corrected fixture')
    await expand()
    await click('conversationMemoryDelete')
    expect(document.activeElement?.textContent).toBe('roomsCancel')
    await click('roomsCancel')
    expect(removed).toBe(false)
    await click('conversationMemoryDelete')
    await click('memoryImpactPreviewForget')
    expect(removed).toBe(false)
    await click('memoryForgetConfirm')
    expect(removed).toBe(true)
    expect(host.textContent).toContain('conversationMemoryEmpty')
  })

  it('discards a late memory response when the conversation changes', async () => {
    const room = (id: string, agentId: string) => ({ id, conversationKind: 'user_agent', members: [member(agentId)], repositories: [] }) as unknown as Room
    const render = async (current: Room) => act(async () => root.render(createElement(AgentInfoBoard, {
      room: current, agent: null, models: null, activity: null, onEditProfile: vi.fn(), onModels: vi.fn(),
      onNewContext: vi.fn(), onWorkspace: vi.fn(), onRemove: vi.fn()
    })))
    const open = () => [...host.querySelectorAll('button')].find((item) => item.textContent === 'conversationMemoryManage')!.click()
    type Reply = { ok: boolean; status: number; body: string }
    let resolveLate!: (reply: Reply) => void
    const late = new Promise<Reply>((resolve) => { resolveLate = resolve })
    mocks.runtimeRequest.mockReset().mockReturnValueOnce(late).mockResolvedValueOnce({ ok: true, status: 200, body: '{"entries":[]}' })
    await render(room('dm-old', 'alpha'))
    await act(async () => open())
    expect(host.textContent).toContain('conversationMemoryLoading')
    await render(room('dm-new', 'beta'))
    expect(mocks.runtimeRequest.mock.calls[0][3].signal.aborted).toBe(true)
    await act(async () => open())
    await act(async () => resolveLate({ ok: true, status: 200, body: JSON.stringify({ entries: [{ id: 'old',
      content: 'Old room fixture', fingerprint: 'ignored', sources: [] }] }) }))
    expect(mocks.runtimeRequest.mock.calls[1][0]).toContain('/dm-new/agents/beta/')
    expect(host.textContent).not.toContain('Old room fixture')
    expect(host.textContent).toContain('conversationMemoryEmpty')
  })

  it('offers coding Agent model settings and displays the private conversation model override', async () => {
    const onModels = vi.fn()
    const external = agent({ executor: { kind: 'harness', harnessId: 'codex', credentialMode: 'native-login', model: 'gpt-default' } })
    const room = { id: 'dm', conversationKind: 'user_agent', members: [member('alpha')], repositories: [] } as unknown as Room
    await act(async () => root.render(createElement(AgentInfoBoard, { room, agent: external,
      models: { agent: external, roomOverride: { model: 'gpt-override' }, options: [] } as never,
      activity: activity(), onEditProfile: vi.fn(), onModels, onNewContext: vi.fn(), onWorkspace: vi.fn(), onRemove: vi.fn() })))
    expect(host.querySelector('.conversation-info-engine strong')?.textContent).toBe('gpt-override')
    expect(host.querySelector('.conversation-info-models')).toBeNull()
    act(() => host.querySelector<HTMLButtonElement>('[data-info-action="models"]')!.click())
    expect(onModels).toHaveBeenCalledOnce()
  })

  it('shows the private Agent identity, resolved models, workspace and removals', async () => {
    const onRemove = vi.fn(), onModels = vi.fn()
    const room = { id: 'dm', name: 'Alpha', conversationKind: 'user_agent', members: [member('alpha')],
      repositories: [], privateWorkspace: '/work/alpha-notes' } as unknown as Room
    const models = { agent: agent(), options, main: { model: 'deepseek-flash', providerId: 'deepseek', accountId: 'account:deepseek' },
      mainAvailable: true, mainSource: 'room', fast: { model: 'deepseek-flash', providerId: 'deepseek' }, fastAvailable: false,
      fastSource: 'main', inheritedMain: { model: 'x' } }
    await act(async () => root.render(createElement(AgentInfoBoard, { room, agent: agent(), models: models as never,
      activity: activity({ active: { status: 'running' } }), onEditProfile: vi.fn(), onModels, onNewContext: vi.fn(),
      onWorkspace: vi.fn(), onRemove })))
    expect(host.querySelector('h2')?.textContent).toBe('Alpha')
    expect(host.querySelector('.conversation-info-status')?.textContent).toBe('conversationStatus_working')
    const cards = [...host.querySelectorAll('.conversation-info-model')]
    expect(cards.map((card) => card.querySelector('strong')?.textContent)).toEqual(['deepseek-flash', 'deepseek-flash'])
    expect(cards[0].textContent).toContain('DeepSeek')
    expect(cards[0].textContent).toContain('conversationInfoSource_room')
    expect(cards[1].getAttribute('data-available')).toBe('false')
    expect(host.querySelector('.conversation-info-workspace strong')?.textContent).toBe('alpha-notes')
    expect(host.querySelector('.conversation-info-facts')?.textContent).toContain('roomsReviewer')
    expect(host.querySelector('.conversation-info-facts')?.textContent).toContain('conversationInfoOff')
    act(() => host.querySelector<HTMLButtonElement>('[data-info-action="models"]')!.click())
    expect(onModels).toHaveBeenCalledOnce()
    act(() => host.querySelector<HTMLButtonElement>('[data-info-danger="agent"]')!.click())
    act(() => host.querySelector<HTMLButtonElement>('[data-info-danger="conversation"]')!.click())
    expect(onRemove.mock.calls).toEqual([['agent'], ['conversation']])
  })

  it('lists group members with their models and activity and removes the group', async () => {
    mocks.models = { alpha: { agent: agent(), main: { model: 'deepseek-flash', providerId: 'deepseek' }, mainAvailable: true, options },
      beta: { agent: agent({ id: 'beta', archivedAt: '2026-10-02T08:00:00.000Z' }), main: { model: 'kimi-k2', providerId: 'kimi' }, mainAvailable: true } }
    const onMemberDetails = vi.fn(), onMessageAgent = vi.fn(), onRemove = vi.fn()
    const room = { id: 'team', name: 'Team', collaborationMode: 'peer', members: [member('alpha'), member('beta'),
      member('gone', { removedAt: '2026-10-02T08:00:00.000Z' })],
    repositories: [{ id: 'r', displayName: 'Source', canonicalRoot: '/src', availability: 'available' }]
    } as unknown as Room
    await act(async () => root.render(createElement(GroupInfoBoard, { room, responding: ['alpha'], waiting: [],
      onSettings: vi.fn(), onMembers: vi.fn(), onMemberDetails, onMessageAgent, onRemove })))
    const rows = [...host.querySelectorAll('.conversation-info-members > li')]
    expect(rows.map((row) => row.getAttribute('data-member-status'))).toEqual(['working', 'archived'])
    expect(rows[1].textContent).toContain('conversationStatus_archived')
    expect(rows[1].querySelector('button.conversation-info-member-chat')).toBeNull()
    expect(rows.map((row) => row.querySelector('.conversation-info-member-model')?.textContent)).toEqual(['deepseek-flash', 'kimi-k2'])
    expect(rows[0].querySelector('.conversation-info-member-model')?.getAttribute('data-available')).toBe('true')
    expect(rows[1].querySelector('.conversation-info-member-model')?.hasAttribute('data-available')).toBe(false)
    expect(host.querySelector('.conversation-info-repositories')?.textContent).toContain('Source')
    act(() => rows[0].querySelector<HTMLButtonElement>('.conversation-info-member')!.click())
    act(() => rows[0].querySelector<HTMLButtonElement>('button.conversation-info-member-chat')!.click())
    act(() => host.querySelector<HTMLButtonElement>('[data-info-danger="group"]')!.click())
    expect(onMemberDetails).toHaveBeenCalledWith('alpha')
    expect(onMessageAgent).toHaveBeenCalledWith('alpha')
    expect(onRemove).toHaveBeenCalledOnce()
  })
})
