/** @vitest-environment jsdom */
import { act, createElement, createRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { EditorView } from '@codemirror/view'
import type { DailyNotesApi } from '@shared/daily-notes'
import { expect, it, vi } from 'vitest'
import { dailyNotesCopy } from './copy'
import { convertSelectedNoteLine } from './original-editing'
import { OriginalNote } from './original-view'
import { parseTasks } from './tasks'

it('keeps the converted task in the editor across completion and source toggles, without displaying its identity', async () => {
  const initial = '# Exhibition\n\nSend the layout'
  const id = '2ee2348d-ffa1-4001-aadd-5cc9dcdfe0d1'
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const editor = createRef<EditorView>()
  const copy = dailyNotesCopy('en')
  const api = {} as DailyNotesApi
  const onShowList = vi.fn()
  const latest = vi.fn<(markdown: string) => void>()
  const noop = () => {}

  function Harness() {
    const [markdown, setMarkdown] = useState(initial)
    return createElement(OriginalNote, {
      day: '2026-12-12', dayTitle: 'Today', markdown, copy, locale: 'en',
      api, summaries: {}, disabled: false, hidden: false, editor, initialLine: 2,
      onEdit: (_, value) => { latest(value); setMarkdown(value) }, onOpenTask: noop,
      onBack: noop, onShowList, onSendTask: noop, onStartSession: noop, onOpenLink: noop
    })
  }

  // CodeMirror measures DOM ranges during the initial scroll and subsequent updates.
  const rangeStubs = {
    getClientRects: () => [],
    getBoundingClientRect: () => new DOMRect()
  }
  const descriptors = Object.keys(rangeStubs).map(method =>
    [method, Object.getOwnPropertyDescriptor(Range.prototype, method)] as const
  )
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  try {
    for (const [method, value] of Object.entries(rangeStubs)) {
      Object.defineProperty(Range.prototype, method, { configurable: true, value })
    }
    await act(async () => root.render(createElement(Harness)))
    const view = editor.current!
    expect(view.state.doc.lineAt(view.state.selection.main.head).number).toBe(3)
    await act(async () => { expect(convertSelectedNoteLine(view, () => id)).toBe(true) })
    const checkbox = host.querySelector<HTMLInputElement>('.note-original input[type="checkbox"]')!
    expect(checkbox.checked).toBe(false)
    await act(async () => checkbox.click())
    expect(parseTasks(latest.mock.lastCall![0])[0].done).toBe(true)
    expect(host.querySelector('.note-completed')?.textContent).toContain('Send the layout')

    const source = host.querySelector<HTMLButtonElement>('.note-original-source')!
    await act(async () => source.click())
    expect(editor.current).toBe(view)
    expect(view.contentDOM.textContent).toContain('[x]')
    expect(view.contentDOM.textContent).not.toContain(id)
    await act(async () => source.click())
    expect(host.querySelector<HTMLInputElement>('.note-original input[type="checkbox"]')?.checked).toBe(true)
    const actions = [...host.querySelectorAll<HTMLButtonElement>('.note-original-toast button')]
    await act(async () => actions[0].click())
    expect(onShowList).toHaveBeenCalledOnce()
    await act(async () => actions[1].click())
    expect(view.state.doc.toString()).toBe(initial)
    // Let CodeMirror's queued animation-frame measurement run under the stubs.
    await act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())) })
  } finally {
    try {
      await act(async () => root.unmount())
    } finally {
      host.remove()
      for (const [method, descriptor] of descriptors) {
        if (descriptor) Object.defineProperty(Range.prototype, method, descriptor)
        else Reflect.deleteProperty(Range.prototype, method)
      }
      vi.unstubAllGlobals()
    }
  }
})
