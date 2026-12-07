/** @vitest-environment jsdom */
import { act, createElement, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { ConfirmDialog, PluginModal } from './PluginDialogs'

function NestedDialogs() {
  const [open, setOpen] = useState(false)
  const [confirm, setConfirm] = useState(false)
  return createElement('div', null,
    createElement('button', { id: 'open', onClick: () => setOpen(true) }, 'Open'),
    open && createElement(PluginModal, {
      label: 'Edit',
      onClose: () => setOpen(false),
      children: createElement('button', { id: 'remove', onClick: () => setConfirm(true) }, 'Remove')
    }),
    confirm && createElement(ConfirmDialog, {
      t: key => key, title: 'Confirm', body: 'Remove?', confirmLabel: 'Remove',
      onCancel: () => setConfirm(false), onConfirm: vi.fn()
    })
  )
}

it('wraps focus in the active confirmation and returns one layer at a time, without consuming IME Escape', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const key = (value: string, options: KeyboardEventInit = {}) => act(() => {
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', {
      key: value, bubbles: true, cancelable: true, ...options
    }))
  })
  try {
    act(() => root.render(createElement(NestedDialogs)))
    const opener = host.querySelector<HTMLButtonElement>('#open')!
    opener.focus()
    act(() => opener.click())
    const remove = host.querySelector<HTMLButtonElement>('#remove')!
    expect(document.activeElement).toBe(remove)
    act(() => remove.click())
    const buttons = host.querySelectorAll('[role="alertdialog"] button')
    expect(document.activeElement).toBe(buttons[0])
    key('Tab', { shiftKey: true })
    expect(document.activeElement).toBe(buttons[1])
    key('Tab')
    expect(document.activeElement).toBe(buttons[0])
    key('Escape', { isComposing: true })
    expect(document.activeElement).toBe(buttons[0])
    key('Escape')
    expect(document.activeElement).toBe(remove)
    key('Escape')
    expect(document.activeElement).toBe(opener)
  } finally {
    act(() => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  }
})
