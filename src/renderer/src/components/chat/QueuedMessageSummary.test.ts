/** @vitest-environment jsdom */
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { QueuedMessageSummary } from './QueuedMessageSummary'

it('moves the same message from its current painted position and leaves reduced motion still', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  let reduced = false
  vi.stubGlobal('matchMedia', () => ({ matches: reduced }))
  const host = document.createElement('div')
  const root = createRoot(host)
  const render = async (index: number) => act(() => root.render(
    createElement(QueuedMessageSummary, { index, message: { id: 'test', text: 'Review' }, text: 'Review', status: null })
  ))
  try {
    await render(0)
    const label = host.querySelector<HTMLSpanElement>('[title="Review"]')!
    const cancel = vi.fn()
    const animate = vi.fn(() => ({ cancel }))
    Object.defineProperty(label, 'animate', { value: animate })
    // Before and after each DOM move. At 114 the label is between its two slots.
    const rect = vi.spyOn(label, 'getBoundingClientRect')
    for (const top of [100, 136, 114, 100]) rect.mockReturnValueOnce({ top } as DOMRect)
    await render(1)
    await render(0)
    expect(animate.mock.calls).toHaveLength(2)
    expect(animate).toHaveBeenNthCalledWith(1, [
      { transform: 'translateY(-36px)' }, { transform: 'translateY(0)' }
    ], expect.anything())
    expect(animate).toHaveBeenNthCalledWith(2, [
      { transform: 'translateY(14px)' }, { transform: 'translateY(0)' }
    ], expect.anything())
    expect(cancel).toHaveBeenCalledOnce()
    expect(host.querySelector('[title="Review"]')).toBe(label)
    reduced = true
    await render(1)
    expect(animate).toHaveBeenCalledTimes(2)
    expect(rect).toHaveBeenCalledTimes(4)
  } finally {
    await act(() => root.unmount())
    vi.unstubAllGlobals()
  }
})
