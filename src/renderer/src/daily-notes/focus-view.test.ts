/** @vitest-environment jsdom */
import { act, createElement, useState, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { dailyNotesCopy } from './copy'
import { FocusTaskView } from './focus-view'
import { applyNoteChange, findTaskTarget, parseTasks, type TaskEdit } from './tasks'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const day = '2026-12-03'
const copy = dailyNotesCopy('en')
const attachment = '<!--kun:attachment=12345678-1234-1234-1234-123456789abc-->'
const parent = '- [ ] <!--kun:todo=12345678-1234-1234-1234-123456789abd--> Parent !1'

describe('FocusTaskView', () => {
  let host: HTMLDivElement
  let root: Root
  let markdown: string
  let replace: (next: string) => void

  beforeEach(() => {
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
  })

  type Props = ComponentProps<typeof FocusTaskView>
  async function mount(initial: string, overrides: Partial<Props> = {}) {
    const onBack = vi.fn()
    const onOpenTask = vi.fn()
    const onSendTask = vi.fn()
    const onStartSession = vi.fn()
    function Harness() {
      const [text, setText] = useState(initial)
      markdown = text
      replace = setText
      const tasks = parseTasks(text)
      const onEditTask: TaskEdit = (target, getChange) => {
        const current = findTaskTarget(parseTasks(markdown), target)
        if (!current) return false
        const next = applyNoteChange(markdown, getChange(current, markdown))
        if (next === markdown) return false
        markdown = next
        setText(next)
        return true
      }
      return createElement(FocusTaskView, {
        day, dayTitle: 'Dec 3', backLabel: 'Back', copy, markdown: text, tasks, task: tasks[0],
        disabled: false, canSend: true, canStartSession: true, summaries: {}, api: {} as Props['api'],
        onBack, onOpenTask, onSendTask, onStartSession, onOpenLink: vi.fn(), onEditTask, ...overrides
      })
    }
    await act(async () => root.render(createElement(Harness)))
    return { onBack, onOpenTask, onSendTask, onStartSession }
  }

  function get<T extends HTMLElement>(selector: string): T {
    const element = host.querySelector<T>(selector)
    expect(element).not.toBeNull()
    return element!
  }

  async function click(selector: string) {
    await act(async () => get(selector).click())
  }

  it('edits only the task remarks and keeps attachment and nested-task bytes intact', async () => {
    const children = '    - [x] First child\r\n      First child notes\r\n      - [ ] Grandchild\r\n  - [ ] Second child'
    await mount(`${parent}\r\n  Old description\r\n  ${attachment}\r\n${children}\r\n- [ ] Next`)
    await click('.note-detail-description button')
    const input = get<HTMLTextAreaElement>('textarea')
    expect(input.value).toBe('Old description')
    await act(async () => {
      input.value = 'New description\n\n- [ ] A literal example'
      input.blur()
    })
    const tasks = parseTasks(markdown)
    expect(tasks.map(task => task.text)).toEqual(['Parent', 'First child', 'Grandchild', 'Second child', 'Next'])
    expect(tasks[0].attachmentIds).toEqual(['12345678-1234-1234-1234-123456789abc'])
    expect(tasks[0].notes).toEqual(['New description', '', '- [ ] A literal example'])
    expect(markdown).toContain(`  ${attachment}\r\n${children}\r\n- [ ] Next`)
  })

  it('keeps a draft visible when saving would overwrite a concurrent change', async () => {
    const { onBack } = await mount(`${parent}\n  Original`)
    await click('.note-detail-description button')
    get<HTMLTextAreaElement>('textarea').value = 'My draft'
    await act(async () => replace(`${parent}\n  Changed elsewhere`))
    await click('.note-crumb-back')
    expect(onBack).not.toHaveBeenCalled()
    expect(markdown).toBe(`${parent}\n  Changed elsewhere`)
    expect(get<HTMLTextAreaElement>('textarea').value).toBe('My draft')
    expect(get('[role="alert"]').textContent).toBe(copy.saveFailed)
  })

  it('adds a direct subtask and tracks direct-child completion only', async () => {
    await mount(`${parent}\n  - [x] Direct child\n    - [x] Grandchild\n- [ ] Next`)
    const progress = () => get<HTMLProgressElement>('progress')
    expect([progress().value, progress().max]).toEqual([1, 1])
    await click('.note-detail-section .note-task-add')
    const input = get<HTMLInputElement>('input[name="title"]')
    const submit = () => input.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await act(async () => { input.value = '  '; submit() })
    expect(progress().max).toBe(1)
    await act(async () => { input.value = 'New child !2'; submit() })
    expect(parseTasks(markdown).find(task => task.text === 'New child !2')).toMatchObject({ parentLine: 0, quadrant: null })
    expect([progress().value, progress().max]).toEqual([1, 2])
    await click('input[aria-label="New child !2"]')
    expect([progress().value, progress().max]).toEqual([2, 2])
  })

  it('locates the renamed legacy task without turning a blank title into a deletion', async () => {
    const onLocateNote = vi.fn()
    await mount('- [ ] Parent !1', { onLocateNote })
    await click('h1 button')
    await act(async () => {
      const input = get<HTMLTextAreaElement>('textarea')
      input.value = '  '
      input.blur()
    })
    expect(markdown).toBe('- [ ] Parent !1')
    await click('h1 button')
    get<HTMLTextAreaElement>('textarea').value = 'Renamed'
    await click('.note-focus-locate')
    expect(parseTasks(markdown)[0]).toMatchObject({ text: 'Renamed', quadrant: 1 })
    expect(onLocateNote).toHaveBeenCalledWith(expect.objectContaining({ text: 'Renamed', line: 0 }))
  })

  it('changes quadrant metadata without rewriting the title or remarks', async () => {
    await mount(`${parent}\n  Original`)
    const select = get<HTMLSelectElement>('select')
    await act(async () => {
      select.value = '3'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(parseTasks(markdown)[0]).toMatchObject({ text: 'Parent', quadrant: 3, notes: ['Original'] })
  })

  it('passes the real task to Kun and preserves Alt-click draft mode', async () => {
    const { onSendTask, onStartSession } = await mount(parent)
    await act(async () => get('.note-send-kun').dispatchEvent(new MouseEvent('click', { bubbles: true, altKey: true })))
    expect(onSendTask).toHaveBeenCalledWith(expect.objectContaining({ text: 'Parent', quadrant: 1 }), true)
    await click('.note-start-session')
    expect(onStartSession).toHaveBeenCalledWith(expect.objectContaining({ text: 'Parent', quadrant: 1 }))
  })

  it('does not offer optional controls without handlers', async () => {
    await mount(parent, { canSend: false, canStartSession: false })
    expect(get('time').getAttribute('datetime')).toBe(day)
    expect(host.querySelector('input[type="date"]')).toBeNull()
    expect(host.querySelector('footer')).toBeNull()
  })

  it('keeps the original date and offers retry after a rejected move', async () => {
    let settle!: (ok: boolean) => void
    const onMoveDate = vi.fn(() => new Promise<boolean>(resolve => { settle = resolve }))
    await mount(parent, { locale: 'zh-CN', onMoveDate })
    const input = get<HTMLInputElement>('input[aria-label="调整日期"]')
    const changeDate = async (next: string) => await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, next)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await changeDate('')
    expect(onMoveDate).not.toHaveBeenCalled()
    await changeDate('2026-12-04')
    expect(onMoveDate).toHaveBeenCalledOnce()
    expect(onMoveDate).toHaveBeenCalledWith(expect.objectContaining({ text: 'Parent' }), '2026-12-04')
    expect(input.disabled).toBe(true)
    await act(async () => settle(false))
    expect(get('[role="alert"]').textContent).toBe('未能调整任务日期。')
    expect(input.value).toBe(day)
    expect(input.disabled).toBe(false)
    await changeDate('2026-12-04')
    expect(onMoveDate).toHaveBeenCalledTimes(2)
    await act(async () => settle(true))
    expect(host.querySelector('[role="alert"]')).toBeNull()
  })
})
