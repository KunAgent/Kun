// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Room, RoomRunSteps } from '@shared/rooms-api'
import i18n from '../../i18n'
import { RoomAgentActivity, groupActivity } from './RoomAgentActivity'

const stepsState = vi.hoisted(() => ({ data: undefined as RoomRunSteps | undefined }))
vi.mock('./RoomAvatar', () => ({ RoomAvatar: () => null }))
vi.mock('./useRoomRunSteps', () => ({
  useRoomRunSteps: (_roomId: string, runId?: string) => ({ data: runId ? stepsState.data : undefined })
}))

const room = { id: 'room-1', members: [{ id: 'm1', displayName: 'Kun' }] } as unknown as Room
let root: Root
let host: HTMLDivElement
const render = (props: Partial<Parameters<typeof RoomAgentActivity>[0]> = {}) =>
  act(() => root.render(createElement(RoomAgentActivity, { room, label: 'Waiting for the model…', ...props })))
const sessionButton = () => host.querySelector<HTMLButtonElement>('.rooms-agent-activity-session')

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  stepsState.data = undefined
  await i18n.changeLanguage('en')
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove() })

it('offers no session button before a run exists', () => {
  render()
  expect(sessionButton()).toBeNull()
  expect(host.querySelector('.rooms-agent-activity-card')?.textContent).toContain('Waiting for the model…')
})

it('turns the whole activity strip into a clickable session toggle while running', () => {
  const onSession = vi.fn()
  render({ onSession })
  const button = sessionButton()
  expect(button?.textContent).toContain('Waiting for the model…')
  expect(button?.querySelector('.rooms-agent-activity-cta')?.textContent).toBe('View process')
  expect(button?.getAttribute('aria-pressed')).toBe('false')
  act(() => button?.click())
  expect(onSession).toHaveBeenCalledOnce()
})

it('marks the strip pressed and updates its CTA label while the session inspector is open', () => {
  render({ onSession: vi.fn(), sessionOpen: true })
  const button = sessionButton()
  expect(button?.getAttribute('aria-pressed')).toBe('true')
  expect(button?.className).toContain('is-active')
  expect(button?.querySelector('.rooms-agent-activity-cta')?.textContent).toBe('Viewing')
})

it('shows the active step detail, step count and recent completed chips without duplicating an above trail', () => {
  stepsState.data = {
    run: { id: 'run-1', status: 'running', startedAt: '2026-12-04T03:41:00Z' },
    truncated: false,
    availability: { status: 'available' },
    steps: [
      { id: 's1', kind: 'tool', toolName: 'web_search', toolKind: 'tool_call', target: 'orca bot', status: 'done', startedAt: '2026-12-04T03:41:02Z', endedAt: '2026-12-04T03:41:05Z' },
      { id: 's2', kind: 'tool', toolName: 'read', toolKind: 'tool_call', target: 'docs/memory/README.md', status: 'done', startedAt: '2026-12-04T03:41:06Z', endedAt: '2026-12-04T03:41:09Z' },
      { id: 's3', kind: 'tool', toolName: 'grep', toolKind: 'tool_call', target: 'recall', status: 'done', startedAt: '2026-12-04T03:41:10Z', endedAt: '2026-12-04T03:41:12Z' },
      { id: 's4', kind: 'tool', toolName: 'web_search', toolKind: 'tool_call', target: 'orca bot memory architecture', status: 'running', startedAt: '2026-12-04T03:41:13Z' }
    ]
  }
  render({ label: 'Searching…', runId: 'run-1', onSession: vi.fn() })
  expect(host.querySelector('.rooms-agent-activity-title')?.textContent).toBe('Searching')
  expect(host.querySelector('.rooms-agent-activity-detail')?.textContent).toBe('orca bot memory architecture')
  expect(host.querySelector('.rooms-agent-activity-meta')?.textContent).toContain('Step 4')
  const chips = [...host.querySelectorAll('.rooms-agent-activity-chip')].map((el) => el.textContent)
  expect(chips).toHaveLength(3)
  expect(chips[0]).toContain('memory/README.md')
  expect(chips[2]).toContain('+1 earlier')

  // When attached under a message that already owns a live RoomTurnTrail, avoid repeating the chips.
  render({ label: 'Searching…', runId: 'run-1', attached: true, latestRunMessageAt: '2026-12-04T03:41:01Z', onSession: vi.fn() })
  expect(host.querySelectorAll('.rooms-agent-activity-chip')).toHaveLength(0)
  expect(host.querySelector('.rooms-message-avatar-spacer')).not.toBeNull()
})

it('names a group of responders with a plural verb and counts only unnamed waiters', () => {
  const group = { members: ['a', 'b', 'c', 'd'].map((id) => ({ id, displayName: id.toUpperCase() })) } as unknown as Room
  const t = i18n.getFixedT('en', 'common')
  expect(groupActivity(group, ['a'], [], true, t)?.label).toBe('A is responding…')
  expect(groupActivity(group, ['a', 'b', 'c'], [], true, t)?.label).toBe('A, B and 1 more are responding…')
  expect(groupActivity(group, [], ['a', 'b', 'c', 'd'], true, t)?.label).toBe('Delivered · waiting for A, B and 2 more…')
})
