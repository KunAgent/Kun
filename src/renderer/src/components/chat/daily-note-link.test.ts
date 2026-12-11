// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { closeDockedDailyNotes, getDailyNotesDockState } from '../../daily-notes/dock-state'
import { StreamdownAssistant } from './StreamdownAssistant'

it('opens the referenced date beside the conversation and leaves malformed and remote links passive', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('kunGui', { dailyNotes: {} })
  const host = document.createElement('div')
  const root = createRoot(host)
  const text = [
    '[今天的笔记](kun://daily-note/2026-12-11)',
    '[无效日期](kun://daily-note/2026-02-30)',
    '[附带参数](kun://daily-note/2026-12-11?file=a)',
    '[其他地址](kun://unknown/2026-12-11)',
    '`[示例](kun://daily-note/2000-01-01)`'
  ].join('\n\n')
  try {
    await act(async () => root.render(createElement(StreamdownAssistant, { text, streaming: false })))
    const buttons = host.querySelectorAll<HTMLButtonElement>('button[data-daily-note-day]')
    expect(buttons).toHaveLength(1)
    expect(buttons[0].textContent).toBe('今天的笔记')
    expect(host.querySelector('a[href^="kun:"]')).toBeNull()
    await act(async () => buttons[0].click())
    expect(getDailyNotesDockState()).toMatchObject({ open: true, targetDay: '2026-12-11', targetViewMode: 'page' })
    vi.stubGlobal('kunGui', { isRemoteWeb: true })
    await act(async () => root.render(createElement(StreamdownAssistant, { text: text + ' ', streaming: false, key: 'web' })))
    expect(host.querySelector('button[data-daily-note-day]')).toBeNull()
    expect(host.textContent).toContain('今天的笔记')
  } finally {
    await act(async () => root.unmount())
    closeDockedDailyNotes()
    vi.unstubAllGlobals()
  }
})
