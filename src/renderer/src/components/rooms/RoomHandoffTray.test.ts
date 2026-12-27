// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkbenchLinkEntry } from '@shared/rooms-api'
import i18n from '../../i18n'
import { RoomHandoffTray } from './RoomHandoffTray'

const mocks = vi.hoisted(() => ({ list: vi.fn(), open: vi.fn(), target: vi.fn(), emit: undefined as undefined | ((event: unknown) => void) }))
vi.mock('./workbench-client', () => ({ workbenchClient: { list: mocks.list } }))
vi.mock('./useRoomEvents', () => ({ subscribeRoomEvents: (listener: (event: unknown) => void) => { mocks.emit = listener; return () => undefined } }))
vi.mock('./workbench-navigation', () => ({ openWorkbenchLinkTarget: mocks.open, workbenchOpenTarget: mocks.target }))

const link = (id: string, status: string, extra: Partial<WorkbenchLinkEntry> = {}) => ({
  id, status, kind: 'code_task', messageId: `msg-${id}`, request: { title: `Task ${id}` }, ...extra
}) as unknown as WorkbenchLinkEntry

let host: HTMLDivElement, root: Root
const jump = vi.fn()
const render = async (roomId = 'room-1') => { await act(async () => { root.render(createElement(RoomHandoffTray, { roomId, onJumpMessage: jump })) }) }
const summary = () => host.querySelector<HTMLButtonElement>('.rooms-handoff-summary')!
const list = () => host.querySelector('ul')!

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  await i18n.changeLanguage('en')
  mocks.list.mockReset(); mocks.open.mockReset().mockResolvedValue(undefined); mocks.target.mockReset().mockReturnValue('code'); jump.mockReset()
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals() })

describe('RoomHandoffTray', () => {
  it('is absent without unsettled work', async () => {
    mocks.list.mockResolvedValue({ links: [link('w', 'running', { kind: 'watch' })] })
    await render()
    expect(host.childElementCount).toBe(0)
  })

  it('stays one line even when a decision arrives, and opens only for the user', async () => {
    mocks.list.mockResolvedValue({ links: [link('run', 'running')] })
    await render()
    expect(list().hidden).toBe(true)
    expect(summary().textContent).toContain('1 in progress')
    mocks.list.mockResolvedValue({ links: [link('run', 'running'), link('ask', 'awaiting_confirmation')] })
    await act(async () => { mocks.emit!({ roomId: 'room-1', kind: 'workbench.link.updated' }) })
    expect(summary().textContent).toContain('1 to confirm')
    expect(list().hidden).toBe(true)
    await act(async () => { summary().click() })
    expect(summary().getAttribute('aria-expanded')).toBe('true')
    expect(list().hidden).toBe(false)
    const [ask, run] = [...list().querySelectorAll('button')]
    await act(async () => { ask.click() })
    expect(jump).toHaveBeenCalledWith('msg-ask')
    expect(mocks.open).not.toHaveBeenCalled()
    await act(async () => { run.click() })
    expect(mocks.open).toHaveBeenCalledWith(expect.objectContaining({ id: 'run' }))
  })

  it('folds again in another conversation and drops the previous list', async () => {
    mocks.list.mockResolvedValue({ links: [link('run', 'running')] })
    await render()
    await act(async () => { summary().click() })
    mocks.list.mockResolvedValue({ links: [link('other', 'queued')] })
    await render('room-2')
    expect(list().hidden).toBe(true)
    expect(host.textContent).toContain('Task other')
    expect(host.textContent).not.toContain('Task run')
  })
})
