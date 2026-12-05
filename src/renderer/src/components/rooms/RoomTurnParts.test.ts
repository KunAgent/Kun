// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RoomRunSteps } from '@shared/rooms-api'
import i18n from '../../i18n'
import { RoomTurnResult } from './RoomTurnParts'

const stepsState = vi.hoisted(() => ({ data: undefined as RoomRunSteps | undefined }))
vi.mock('./useRoomRunSteps', () => ({
  useRoomRunSteps: () => ({ data: stepsState.data })
}))

let host: HTMLDivElement
let root: Root

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  stepsState.data = undefined
  await i18n.changeLanguage('en')
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('RoomTurnResult', () => {
  it('folds a completed search/read turn into a clickable single-line meta pill', () => {
    stepsState.data = {
      run: { id: 'run-search', status: 'completed', elapsedMs: 72_000 },
      truncated: false,
      availability: { status: 'available' },
      steps: [
        { id: '1', kind: 'tool', toolName: 'web_search', toolKind: 'tool_call', target: 'orca bot', status: 'done', startedAt: '2026-12-04T03:41:00Z', endedAt: '2026-12-04T03:41:10Z' },
        { id: '2', kind: 'tool', toolName: 'web_fetch', toolKind: 'tool_call', target: 'https://docs.orca.dev', status: 'done', startedAt: '2026-12-04T03:41:11Z', endedAt: '2026-12-04T03:41:20Z' }
      ]
    }
    const onRun = vi.fn()
    act(() => root.render(createElement(RoomTurnResult, { roomId: 'room-1', runId: 'run-search', onRun })))
    const pill = host.querySelector<HTMLButtonElement>('.room-turn-compact-pill')
    expect(pill).not.toBeNull()
    expect(pill?.textContent).toContain('Done')
    expect(pill?.textContent).toContain('2 steps')
    expect(pill?.textContent).toContain('1m 12s')
    expect(pill?.textContent).toContain('View process')
    expect(pill?.getAttribute('aria-pressed')).toBe('false')
    act(() => pill?.click())
    expect(onRun).toHaveBeenCalledWith('run-search')

    act(() => root.render(createElement(RoomTurnResult, { roomId: 'room-1', runId: 'run-search', openRunId: 'run-search', onRun })))
    const activePill = host.querySelector<HTMLButtonElement>('.room-turn-compact-pill')
    expect(activePill?.className).toContain('is-active')
    expect(activePill?.getAttribute('aria-pressed')).toBe('true')
    expect(activePill?.textContent).toContain('Viewing')
  })

  it('stays hidden for a plain completed Q&A turn without tool steps', () => {
    stepsState.data = {
      run: { id: 'run-qa', status: 'completed', elapsedMs: 1200 },
      truncated: false,
      availability: { status: 'available' },
      steps: []
    }
    act(() => root.render(createElement(RoomTurnResult, { roomId: 'room-1', runId: 'run-qa', onRun: vi.fn() })))
    expect(host.innerHTML).toBe('')
  })

  it('renders the full result card when commands or file edits ran and reflects openRunId', () => {
    stepsState.data = {
      run: { id: 'run-edit', status: 'completed', elapsedMs: 15_000 },
      truncated: false,
      availability: { status: 'available' },
      steps: [
        { id: '1', kind: 'tool', toolName: 'bash', toolKind: 'command_execution', target: 'npm test', status: 'done', startedAt: '2026-12-04T03:41:00Z', endedAt: '2026-12-04T03:41:08Z' },
        { id: '2', kind: 'tool', toolName: 'write', toolKind: 'file_change', target: 'src/app.ts', status: 'done', startedAt: '2026-12-04T03:41:09Z', endedAt: '2026-12-04T03:41:10Z' }
      ]
    }
    const onRun = vi.fn()
    act(() => root.render(createElement(RoomTurnResult, { roomId: 'room-1', runId: 'run-edit', openRunId: 'run-edit', onRun })))
    expect(host.querySelector('.room-turn-result')).not.toBeNull()
    const button = host.querySelector<HTMLButtonElement>('.room-turn-result footer button')
    expect(button?.className).toContain('is-active')
    expect(button?.getAttribute('aria-pressed')).toBe('true')
    expect(button?.textContent).toContain('Viewing')
    act(() => button?.click())
    expect(onRun).toHaveBeenCalledWith('run-edit')
  })
})
