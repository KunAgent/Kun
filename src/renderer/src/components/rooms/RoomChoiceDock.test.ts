// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../../i18n'
import { RoomChoiceDock, RoomChoiceReceipt } from './RoomChoiceDock'
import type { RoomUserInput } from './rooms-client'

const request = vi.hoisted(() => vi.fn())
vi.mock('./rooms-client', async original => ({ ...await original<typeof import('./rooms-client')>(), roomsRequest: request }))

const prompt = 'Remove the module cache?\n`~/Library/Cache Files`'
const input: RoomUserInput = { id: 'ask/1', prompt, questions: [{ id: 'cache', question: prompt, options: [
  { label: 'Delete cache', description: 'Rebuild on demand' }, { label: 'Keep', description: 'No changes', recommended: true }
] }] }
const onAnswered = vi.fn()
let host: HTMLDivElement, root: Root
const button = (label: string) => Array.from(host.querySelectorAll('section:not([hidden]) button')).find(el =>
  el.textContent?.includes(label) || el.getAttribute('aria-label') === label) as HTMLButtonElement
const click = async (el: HTMLElement) => { await act(async () => el.click()) }
const type = (value: string) => act(() => {
  const field = host.querySelector<HTMLTextAreaElement>('section:not([hidden]) textarea')!
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, value)
  field.dispatchEvent(new Event('input', { bubbles: true }))
})
const render = async (inputs = [input]) => {
  await act(async () => root.render(createElement(RoomChoiceDock, { inputs, onAnswered, discussionRoomId: 'kun' })))
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  await i18n.changeLanguage('en')
  request.mockReset().mockResolvedValue({})
  onAnswered.mockReset().mockResolvedValue(undefined)
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals() })

describe('desktop Kun choice dock', () => {
  it('requires explicit confirmation and records only one answer even on double click', async () => {
    await render()
    expect(host.querySelectorAll('.choice-path')).toHaveLength(1)
    expect(host.querySelector('code')?.textContent).toBe('~/Library/Cache Files')
    expect(host.querySelector('textarea')).toBeNull()
    expect(button('Submit selection').disabled).toBe(true)
    await click(button('Keep'))
    expect(button('Keep').getAttribute('aria-pressed')).toBe('true')
    act(() => { button('Keep').dispatchEvent(new KeyboardEvent('keydown', { key: '1', bubbles: true })) })
    expect(button('Keep').getAttribute('aria-pressed')).toBe('false')
    expect(request).not.toHaveBeenCalled()
    const confirm = button('Confirm deletion')
    expect(confirm.hasAttribute('data-danger')).toBe(true)
    await act(async () => { confirm.click(); confirm.click() })
    expect(request).toHaveBeenCalledExactlyOnceWith('/v1/user-inputs/ask%2F1', 'POST', {
      answers: [{ id: 'cache', label: 'Delete cache', value: 'Delete cache' }]
    })
    expect(onAnswered).toHaveBeenCalledExactlyOnceWith(input.id, { cancelled: false, summary: 'Delete cache' })
    expect(host.querySelector('section')).toBeNull()
  })

  it('keeps draft and selection separate, submits only the visible answer and lets the user retry', async () => {
    await render()
    await click(button('Delete cache'))
    await click(button('Write my own answer'))
    expect(host.querySelector('.choice-row')).toBeNull()
    type('  ')
    expect(button('Submit answers').disabled).toBe(true)
    type('  List sizes only  ')
    await click(button('Back to options'))
    expect(button('Delete cache').getAttribute('aria-pressed')).toBe('true')
    await click(button('Write my own answer'))
    expect(host.querySelector('textarea')?.value).toBe('  List sizes only  ')
    request.mockRejectedValueOnce(new Error('Offline'))
    await click(button('Submit answers'))
    expect(host.querySelector('[role=alert]')?.textContent).toBe('Offline')
    expect(onAnswered).not.toHaveBeenCalled()
    await click(button('Submit answers'))
    expect(request).toHaveBeenLastCalledWith('/v1/user-inputs/ask%2F1', 'POST', {
      answers: [{ id: 'cache', label: 'Other', value: 'List sizes only' }]
    })
    expect(onAnswered).toHaveBeenCalledTimes(1)
  })

  it('routes follow-ups to the explanation endpoint, not to the choice endpoint', async () => {
    request.mockResolvedValue({ answer: 'Rebuilding is safe.' })
    await render()
    await click(button('Keep'))
    await click(button('Ask first'))
    expect(host.querySelector('.choice-confirm')).toBeNull()
    type('Why?')
    await click(button('Ask a question'))
    expect(request).toHaveBeenCalledExactlyOnceWith('/v1/rooms/kun/project-inbox/kun/explain', 'POST',
      expect.objectContaining({ inputId: input.id, question: 'Why?' }), expect.any(AbortSignal))
    expect(host.textContent).toContain('Rebuilding is safe.')
    await click(button('Back to answer'))
    expect(button('Keep').getAttribute('aria-pressed')).toBe('true')
    expect(onAnswered).not.toHaveBeenCalled()
  })

  it('keeps concurrent requests isolated and handles free text with no structured questions', async () => {
    await render([input, { id: 'second', prompt: 'What next?', questions: [] }])
    await click(button('Keep'))
    await click(button('Next request'))
    expect(host.querySelectorAll('section:not([hidden])')).toHaveLength(1)
    type('Wait')
    await click(button('Previous request'))
    expect(button('Keep').getAttribute('aria-pressed')).toBe('true')
    await click(button('Next request'))
    await click(button('Submit answers'))
    expect(request).toHaveBeenCalledExactlyOnceWith('/v1/user-inputs/second', 'POST', {
      answers: [{ id: 'second', label: 'Other', value: 'Wait' }]
    })
    await render()
    await click(button('Dismiss question'))
    expect(request).toHaveBeenLastCalledWith('/v1/user-inputs/ask%2F1', 'POST', { cancelled: true })
    expect(onAnswered).toHaveBeenLastCalledWith(input.id, { cancelled: true, summary: '' })
  })

  it('validates each question and preserves the multiple-answer wire format', async () => {
    await render([{ ...input, questions: [{ ...input.questions[0], selectionMode: 'multiple', minSelections: 2, maxSelections: 2,
      options: ['A', 'B', 'C'].map(label => ({ label: `Option ${label}`, description: '' })) },
    { id: 'note', question: 'Anything else?', options: [] }] }])
    type('Nothing')
    await click(button('Option A'))
    expect(button('Submit answers').disabled).toBe(true)
    await click(button('Option B'))
    expect(button('Option C').disabled).toBe(true)
    await click(button('Submit answers'))
    expect(request.mock.calls[0][2].answers).toEqual([
      { id: 'cache', label: 'Option A, Option B', value: 'Option A\nOption B', labels: ['Option A', 'Option B'], values: ['Option A', 'Option B'] },
      { id: 'note', label: 'Other', value: 'Nothing' }
    ])
  })

  it('keeps a compact receipt with the original prompt accessible on expansion', async () => {
    await act(async () => root.render(createElement(RoomChoiceReceipt, { prompt, result: { cancelled: false, summary: 'Keep' } })))
    expect(host.querySelector('summary')?.textContent).toContain('Keep')
    expect(host.querySelector('details')?.open).toBe(false)
    await click(host.querySelector('summary')!)
    expect(host.querySelector('details')?.open).toBe(true)
    expect(host.querySelector('p')?.textContent).toBe(prompt)
  })
})
