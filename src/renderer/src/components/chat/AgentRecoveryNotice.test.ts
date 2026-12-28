import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentRecoveryNotice } from './AgentRecoveryNotice'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
let view: ReactTestRenderer
const run = vi.fn(async (_action: string) => {})
beforeEach(() => {
  vi.useFakeTimers()
  run.mockClear()
  act(() => { view = create(createElement(AgentRecoveryNotice, { recovery: {
    sourceTurnId: 'failed', revision: 2, reason: 'rate_limit', readyAt: Date.now() + 3000
  }, onContinue: run })) })
})
afterEach(() => { act(() => view.unmount()); vi.useRealTimers() })
function click() { act(() => view.root.findByType('button').props.onClick()) }
async function expire() { await act(async () => { vi.advanceTimersByTime(5000) }) }
it('counts down without starting and prevents duplicate manual clicks', async () => {
  expect(view.root.findByProps({ role: 'timer' }).children).toEqual(['0:03'])
  await expire()
  expect(run).not.toHaveBeenCalled()
  const button = view.root.findByType('button')
  await act(async () => { button.props.onClick(); button.props.onClick() })
  expect(run.mock.calls).toEqual([['continue']])
})
it('only wakes once after an explicit choice', async () => {
  click()
  expect(view.root.findByType('button').props['aria-pressed']).toBe(true)
  await expire(); await expire()
  expect(run.mock.calls).toEqual([['when_ready']])
})
it('honors cancel', async () => {
  click(); click(); await expire()
  expect(run).not.toHaveBeenCalled()
})
it('forgets the choice on leaving the chat', async () => {
  click(); act(() => view.unmount()); await expire()
  expect(run).not.toHaveBeenCalled()
})
