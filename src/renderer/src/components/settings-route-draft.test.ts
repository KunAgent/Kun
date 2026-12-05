/** @vitest-environment jsdom */
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { useValidatedTextDraft } from './settings-section-model-routes-support'

it('keeps IME confirmation local, commits once on Enter and resets a draft on route change', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const commit = vi.fn()
  function Field({ scope }: { scope: string }) {
    const field = useValidatedTextDraft({
      scopeId: scope, value: scope, validate: text => text ? undefined : 'Required', onCommit: commit
    })
    return createElement('input', {
      value: field.draft, onInput: event => field.onChange(event.currentTarget.value),
      onFocus: field.onFocus, onBlur: field.onBlur, onKeyDown: field.onKeyDown
    })
  }
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  try {
    act(() => root.render(createElement(Field, { scope: 'first' })))
    const input = host.querySelector('input')!
    const type = (value: string) => act(() => {
      input.focus()
      input.value = value
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const enter = (isComposing: boolean) => act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, isComposing }))
    })
    type('中文名称')
    enter(true)
    expect(document.activeElement).toBe(input)
    expect(commit).not.toHaveBeenCalled()
    enter(false)
    expect(commit).toHaveBeenCalledExactlyOnceWith('中文名称')
    type('')
    enter(false)
    expect(document.activeElement).toBe(input)
    act(() => root.render(createElement(Field, { scope: 'second' })))
    expect(input.value).toBe('second')
    expect(commit).toHaveBeenCalledTimes(1)
  } finally {
    act(() => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  }
})
