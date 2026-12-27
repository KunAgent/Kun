import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentDirectActivity } from '@shared/rooms-api'
import i18n from '../../i18n'
import { RoomAgentBrowser, RoomAgentBrowserStatus } from './RoomAgentBrowser'

vi.mock('../AgentBrowserPanel', () => ({ AgentBrowserPanel: (props: Record<string, unknown>) => createElement('section', { ...props, 'data-browser-panel': true }) }))
let renderer: ReactTestRenderer | undefined
const execution = { roomId: 'room-a', requestId: 'request-a', runId: 'run-a', threadId: 'thread-a', turnId: 'turn-a' }
const activity = (patch = {}) => ({ execution, active: { id: 'request-a', runId: 'run-a', threadId: 'thread-a', turnId: 'turn-a', status: 'running' },
  requests: [], approvals: [], userInputs: [], ...patch }) as unknown as AgentDirectActivity
const props = () => ({ roomId: 'room-a', activity: activity(), active: true, onRefresh: vi.fn(), onCurrent: vi.fn() })
beforeEach(async () => { await i18n.changeLanguage('en') })
afterEach(() => { if (renderer) act(() => renderer?.unmount()); renderer = undefined; vi.unstubAllGlobals() })
it('binds only the authoritative current execution including exact turn identity', async () => {
  await act(async () => { renderer = create(createElement(RoomAgentBrowser, props())) })
  expect(renderer!.root.findByProps({ 'data-browser-panel': true }).props).toMatchObject({ threadId: 'thread-a', expectedTurnId: 'turn-a', active: true })
  await act(async () => renderer!.update(createElement(RoomAgentBrowser, { ...props(), roomId: 'room-b' })))
  expect(renderer!.root.findAllByProps({ 'data-browser-panel': true })).toHaveLength(0)
})
it('never supervises a historical selected run or a stale current request', async () => {
  const input = { ...props(), selectedRunId: 'old-run' }
  await act(async () => { renderer = create(createElement(RoomAgentBrowser, input)) })
  expect(renderer!.root.findAllByProps({ 'data-browser-panel': true })).toHaveLength(0)
  expect(JSON.stringify(renderer!.toJSON())).toContain('Historical sessions are read-only')
  const button = renderer!.root.findAllByType('button').find((node) => node.children.includes('Show current browser'))!
  act(() => button.props.onClick()); expect(input.onCurrent).toHaveBeenCalledOnce()
  await act(async () => renderer!.update(createElement(RoomAgentBrowser, { ...props(), activity: activity({ active: { id: 'other', status: 'running' } }) })))
  expect(renderer!.root.findAllByProps({ 'data-browser-panel': true })).toHaveLength(0)
})
it.each(['stopping', 'recovery_required', 'failed', 'cancelled', 'completed'])('removes live controls while %s', async (status) => {
  await act(async () => { renderer = create(createElement(RoomAgentBrowser, { ...props(), activity: activity({ active: { ...activity().active, status } }) })) })
  expect(renderer!.root.findAllByProps({ 'data-browser-panel': true })).toHaveLength(0)
})
it('fails closed on unavailable activity and has a working retry', async () => {
  const input = { ...props(), error: 'Runtime unavailable' }
  await act(async () => { renderer = create(createElement(RoomAgentBrowser, input)) })
  expect(renderer!.root.findAllByProps({ 'data-browser-panel': true })).toHaveLength(0)
  expect(JSON.stringify(renderer!.toJSON())).toContain('Runtime unavailable')
  act(() => renderer!.root.findByType('button').props.onClick()); expect(input.onRefresh).toHaveBeenCalledOnce()
})
it('reveals a first mount and new consent, not repeated updates or ordinary navigation after collapse', async () => {
  const onReveal = vi.fn(), onOpen = vi.fn()
  const state = { threadId: 'thread-a', turnId: 'turn-a', sessionId: 'browser-session-a', lifecycle: 'mount-required',
    capabilityStatus: 'available', controlOwner: 'agent', tabs: [] }
  let event!: (value: unknown) => void
  vi.stubGlobal('window', { kunGui: { getBrowserUseState: async () => state,
    onBrowserUseState: (listener: typeof event) => { event = listener; return vi.fn() } } })
  const input = { roomId: 'room-a', activity: activity(), onOpen, onReveal }
  await act(async () => { renderer = create(createElement(RoomAgentBrowserStatus, input)) })
  expect(onReveal).toHaveBeenCalledOnce()
  await act(async () => event({ ...state }))
  await act(async () => event({ ...state, lifecycle: 'ready', tabs: [{ id: 'one' }] }))
  expect(onReveal).toHaveBeenCalledOnce()
  const consent = { ...state, lifecycle: 'waiting-origin-consent', pendingOriginConsent: { id: 'origin' } }
  await act(async () => event(consent))
  await act(async () => event({ ...consent }))
  expect(onReveal).toHaveBeenCalledTimes(2)
  expect(onOpen).not.toHaveBeenCalled()
  await act(async () => event({ ...state, lifecycle: 'waiting-action-consent', pendingActionConsent: { id: 'click' } }))
  expect(onReveal).toHaveBeenCalledTimes(3)
})

it('only reveals the current private turn, including a public page without a mount request', async () => {
  const onReveal = vi.fn()
  const state = { threadId: 'thread-a', turnId: 'turn-a', sessionId: 'browser-session-a', lifecycle: 'loading',
    capabilityStatus: 'available', controlOwner: 'agent', tabs: [{ id: 'one' }] }
  let event!: (value: unknown) => void
  vi.stubGlobal('window', { kunGui: { getBrowserUseState: async () => state,
    onBrowserUseState: (listener: typeof event) => { event = listener; return vi.fn() } } })
  const input = { roomId: 'room-a', activity: activity(), onOpen: vi.fn(), onReveal }
  await act(async () => { renderer = create(createElement(RoomAgentBrowserStatus, { ...input, selectedRunId: 'old' })) })
  expect(onReveal).not.toHaveBeenCalled()
  await act(async () => event({ ...state, turnId: 'other' }))
  await act(async () => renderer!.update(createElement(RoomAgentBrowserStatus, input)))
  await act(async () => event({ ...state, controlOwner: 'manual' }))
  await act(async () => event({ ...state, lifecycle: 'stopped' }))
  expect(onReveal).not.toHaveBeenCalled()
  await act(async () => event(state))
  expect(onReveal).toHaveBeenCalledOnce()
  await act(async () => renderer!.update(createElement(RoomAgentBrowserStatus, { ...input, roomId: 'room-b' })))
  await act(async () => event({ ...state, sessionId: 'another' }))
  expect(onReveal).toHaveBeenCalledOnce()
})

it('clears the browser status immediately across conversations and ignores a late read', async () => {
  let resolve!: (value: unknown) => void
  const get = vi.fn(() => new Promise((done) => { resolve = done }))
  let event!: (value: unknown) => void
  vi.stubGlobal('window', { kunGui: { getBrowserUseState: get, onBrowserUseState: (listener: typeof event) => { event = listener; return vi.fn() } } })
  await act(async () => { renderer = create(createElement(RoomAgentBrowserStatus, { roomId: 'room-a', activity: activity(), onOpen: vi.fn() })) })
  expect(renderer!.toJSON()).toBeNull()
  await act(async () => event({ threadId: 'thread-a', turnId: 'turn-a', sessionId: 'browser-session-a', lifecycle: 'manual-control', controlOwner: 'manual', updatedAt: '2026-10-02T00:00:01Z' }))
  expect(JSON.stringify(renderer!.toJSON())).toContain('You have browser control')
  await act(async () => resolve({ threadId: 'thread-a', turnId: 'turn-a', sessionId: 'old-session', lifecycle: 'loading', updatedAt: '2026-10-02T00:00:00Z' }))
  expect(JSON.stringify(renderer!.toJSON())).toContain('You have browser control')
  await act(async () => renderer!.update(createElement(RoomAgentBrowserStatus, { roomId: 'room-b', activity: activity(), onOpen: vi.fn() })))
  expect(renderer!.toJSON()).toBeNull()
})
