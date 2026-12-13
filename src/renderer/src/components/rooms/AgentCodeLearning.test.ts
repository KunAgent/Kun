import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { KUN_DEFAULT_AGENT_ID } from '@shared/rooms-api'
import i18n from '../../i18n'
import { AgentMemoryPanel } from './AgentMemoryPanel'

const api = vi.hoisted(() => ({ request: vi.fn(), updated: vi.fn() }))
vi.mock('./useRoomEvents', () => ({ subscribeRoomEvents: () => () => {} }))
vi.mock('./rooms-client', () => ({ roomsRequest: api.request, roomRequestId: () => 'request-one' }))
vi.mock('./RoomMessageBody', () => ({ RoomMessageBody: () => null }))
const base = '/v1/agents/agent-default-kun'
const roomId = 'room&1'
const source = { projects: [{ id: 'p', name: 'Project' }, { id: 'q', name: 'Other' }], threads: [
  { id: 't1', title: 'Selected session', projectId: 'p', updatedAt: '2026-01-01T00:00:00Z' },
  { id: 't2', title: 'Unrelated session', projectId: 'q', updatedAt: '2026-01-02T00:00:00Z' }
], imports: [{ id: 'import-1', projectId: 'p', status: 'review_ready', count: 2, revision: 3 }] }
let renderer: ReactTestRenderer
const button = (name: string) => renderer.root.findAllByType('button').find((node) => node.children.includes(name))!
const change = (index: number, value: string) => act(() => renderer.root.findAllByType('select')[index].props.onChange({ target: { value } }))
const thread = () => renderer.root.findByType('fieldset').findByType('input')
const mount = async (agentId: string, roomId?: string) => act(async () => {
  renderer = create(createElement(AgentMemoryPanel, { agentId, roomId, active: true, onSource: vi.fn(), onMemoriesChanged: api.updated }))
})

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.clearAllMocks(); await i18n.changeLanguage('en')
  let enabled = false
  api.request.mockImplementation(async (path: string, method: string, body?: { enabled?: boolean }) => {
    if (path.includes('/memory-imports?')) return source
    if (path.includes('/memory-maintenance?')) return { policies: enabled ? [
      { projectId: 'p', enabled, status: 'running', lastRunAt: '2026-01-01T00:00:00Z' }
    ] : [] }
    if (path.endsWith('/memory-maintenance') && method === 'POST') enabled = Boolean(body?.enabled)
    if (path.endsWith('/memory-imports')) return { operationId: 'import-1', count: 2, status: 'review_ready' }
    return { memories: [], available: true, jobs: [], candidates: [] }
  })
})
afterEach(() => { if (renderer) act(() => renderer.unmount()); vi.unstubAllGlobals() })

it.each([{ id: 'agent-custom', room: roomId }, { id: KUN_DEFAULT_AGENT_ID, room: undefined }])(
  'hides Code imports outside the built-in private conversation: $id / $room', async ({ id, room }) => {
    await mount(id, room)
    expect(button('Learn from Code')).toBeUndefined()
    expect(api.request.mock.calls.some(([path]) => path.includes('/memory-imports'))).toBe(false)
  })

it('loads only on demand, clears hidden selections and submits the selected session for review', async () => {
  await mount(KUN_DEFAULT_AGENT_ID, roomId)
  expect(api.request.mock.calls.some(([path]) => path.includes('/memory-imports'))).toBe(false)
  await act(async () => button('Learn from Code').props.onClick())
  expect(api.request).toHaveBeenCalledWith(`${base}/memory-imports?conversationId=room%261&days=7`, 'GET', undefined, expect.anything())
  expect(JSON.stringify(renderer.toJSON())).toContain('redacted')
  change(0, 'p')
  expect(JSON.stringify(renderer.toJSON())).not.toContain('Unrelated session')
  expect(button('Propose changes (0)').props.disabled).toBe(true)
  act(() => thread().props.onChange({ target: { checked: true } }))
  change(0, 'q')
  expect(thread().props.checked).toBe(false)
  change(0, 'p')
  expect(thread().props.checked).toBe(false)
  act(() => thread().props.onChange({ target: { checked: true } }))
  await act(async () => { renderer.root.findAllByType('select')[1].props.onChange({ target: { value: '30' } }) })
  expect(api.request).toHaveBeenCalledWith(`${base}/memory-imports?conversationId=room%261&days=30`, 'GET', undefined, expect.anything())
  expect(thread().props.checked).toBe(false)
  act(() => thread().props.onChange({ target: { checked: true } }))
  const click = button('Propose changes (1)').props.onClick
  await act(async () => { click(); click() })
  expect(api.request.mock.calls.filter(([, method]) => method === 'POST')).toEqual([
    [`${base}/memory-imports`, 'POST', { clientRequestId: 'request-one', conversationId: roomId, projectId: 'p', threadIds: ['t1'], mode: 'review' }]
  ])
  expect(api.updated).toHaveBeenCalledOnce()
  expect(thread().props.checked).toBe(false)
  await act(async () => button('Pending review').props.onClick())
  expect(api.request).toHaveBeenCalledWith(`${base}/memory-candidates`, 'GET', undefined, expect.anything())
})

it('keeps the IPC diagnostic collapsed, reloads the catalog and never replays a write', async () => {
  await mount(KUN_DEFAULT_AGENT_ID, roomId)
  const original = api.request.getMockImplementation()!
  let denied = true
  api.request.mockImplementation(async (path: string, method: string) => {
    if (denied && path.includes('/memory-imports?')) throw new Error('runtime request path is not allowed')
    return original(path, method)
  })
  await act(async () => button('Learn from Code').props.onClick())
  const alert = renderer.root.findByProps({ role: 'alert' })
  expect(alert.findByType('strong').children).toContain('Could not load projects and sessions')
  const details = alert.findByType('details')
  expect(details.props.open).toBeFalsy()
  expect(details.findByType('code').children.join('')).toBe('Error: runtime request path is not allowed')
  expect(renderer.root.findAllByType('select')).toHaveLength(0)
  denied = false
  await act(async () => button('Reload').props.onClick())
  expect(renderer.root.findAllByProps({ role: 'alert' })).toHaveLength(0)
  expect(renderer.root.findAllByType('select')).toHaveLength(2)
  expect(api.request.mock.calls.some(([, method]) => method === 'POST')).toBe(false)
})

it('makes maintenance opt-in per project, reloads status and revokes with the displayed revision', async () => {
  await mount(KUN_DEFAULT_AGENT_ID, roomId)
  await act(async () => button('Learn from Code').props.onClick())
  expect(api.request).toHaveBeenCalledWith(`${base}/memory-maintenance?conversationId=room%261`, 'GET', undefined, expect.anything())
  change(0, 'p')
  const toggle = () => renderer.root.findByProps({ role: 'switch' })
  expect(toggle().props.checked).toBe(false)
  expect(api.request.mock.calls.some(([, method]) => method === 'POST')).toBe(false)
  await act(async () => toggle().props.onChange({ target: { checked: true } }))
  expect(api.request).toHaveBeenCalledWith(`${base}/memory-maintenance`, 'POST', {
    conversationId: roomId, projectId: 'p', enabled: true, clientRequestId: 'request-one'
  })
  expect(toggle().props.checked).toBe(true)
  expect(JSON.stringify(renderer.toJSON())).toContain('Scanning')
  expect(JSON.stringify(renderer.toJSON())).toContain('Last scan:')
  change(0, 'q')
  expect(toggle().props.checked).toBe(false)
  change(0, 'p')
  await act(async () => toggle().props.onChange({ target: { checked: false } }))
  expect(toggle().props.checked).toBe(false)
  await act(async () => button('Confirm revocation').props.onClick())
  expect(api.request).toHaveBeenCalledWith(`${base}/memory-imports/import-1/revoke`, 'POST', {
    conversationId: roomId, expectedRevision: 3, clientRequestId: 'request-one'
  })
})
