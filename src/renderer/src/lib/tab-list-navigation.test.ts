/** @vitest-environment jsdom */
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { focusTabByKey, selectTabByKey } from './tab-list-navigation'

it('skips unavailable tabs and close controls, and lets document strips defer opening until confirmation', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const select = vi.fn()
  function strip(manual: boolean) {
    return createElement('div', { role: 'tablist', onKeyDown: manual ? focusTabByKey : selectTabByKey },
      createElement('button', { role: 'tab', id: 'first' }),
      createElement('button', { role: 'tab', disabled: true }),
      createElement('button', { id: 'close' }),
      createElement('button', { role: 'tab', hidden: true }),
      createElement('button', { role: 'tab', id: 'last', onClick: select }))
  }
  const press = (id: string, key: string) => {
    const button = host.querySelector<HTMLButtonElement>('#' + id)!
    button.focus()
    button.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
    return document.activeElement?.id
  }
  try {
    await act(async () => root.render(strip(false)))
    expect(press('first', 'ArrowRight')).toBe('last')
    expect(press('last', 'ArrowRight')).toBe('first')
    expect(press('close', 'Home')).toBe('close')
    await act(async () => root.render(strip(true)))
    expect(press('first', 'End')).toBe('last')
    expect(select).toHaveBeenCalledOnce()
  } finally {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  }
})
