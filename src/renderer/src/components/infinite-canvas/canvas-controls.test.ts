// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { EmptyCanvas, AddContent } from './canvas-controls'
import { InkToolbar } from './InkToolbar'
import { defaultInk } from './canvas-ink'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ i18n: { language: 'en' } }) }))
afterEach(() => vi.unstubAllGlobals())

it.each([true, false])('keeps the normal launchers and ink tools without study prompts (zh=%s)', async zh => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const props = { root: '/project', zh, add: vi.fn() }
  try {
    await act(async () => root.render(createElement(EmptyCanvas, props)))
    expect(Array.from(host.querySelectorAll<HTMLElement>('[data-launch]'), el => el.dataset.launch))
      .toEqual(['browser', 'terminal', 'agent', 'file'])
    expect(host.textContent).not.toMatch(/学习工作台|Study workspace|追问/)
    await act(async () => root.render(createElement(AddContent, { ...props, close: vi.fn() })))
    const choices = host.querySelectorAll<HTMLButtonElement>('.ic-kind')
    expect(Array.from(choices, el => el.getAttribute('aria-label')))
      .toEqual(zh ? ['浏览器', '终端', '会话', '文件'] : ['Browser', 'Terminal', 'Session', 'File'])
    expect(host.textContent).not.toMatch(/学习工作台|Study workspace|追问/)
    choices[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    expect(document.activeElement).toBe(choices[1])
    expect(props.add).not.toHaveBeenCalled()
    choices[2].click()
    expect(props.add).toHaveBeenCalledWith('agent')
    await act(async () => root.render(createElement(InkToolbar, {
      brush: defaultInk, setBrush: vi.fn(), zh, canUndo: true, canRedo: false, step: vi.fn(), done: vi.fn()
    })))
    expect(host.querySelector('[data-brush=pen]')).not.toBeNull()
    expect(host.querySelector('[data-ink-action=study]')).toBeNull()
  } finally { await act(async () => root.unmount()); host.remove() }
})
