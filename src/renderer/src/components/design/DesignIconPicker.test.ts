// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import DesignIconPicker from './DesignIconPicker'
import { copyTextWithFeedback } from '../../lib/copy-text-with-feedback'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('../../lib/copy-text-with-feedback', () => ({ copyTextWithFeedback: vi.fn() }))

it('switches libraries and passes the chosen SVG to the clipboard and composer', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  // jsdom has the dialog element, but not its native modal methods.
  const proto = HTMLDialogElement.prototype
  const original = { showModal: proto.showModal, close: proto.close }
  Object.assign(proto, { showModal: vi.fn(), close: vi.fn() })
  const root = createRoot(document.createElement('div'))
  const apply = vi.fn().mockResolvedValue(false)
  const ask = vi.fn()
  const close = vi.fn()
  const button = (key: string) => [...document.querySelectorAll('dialog button')]
    .find(node => node.textContent === key) as HTMLButtonElement
  const select = async (key: string, value: string) => {
    const input = document.querySelector<HTMLSelectElement>(`dialog select[aria-label="${key}"]`)!
    await act(async () => {
      input.value = value
      input.dispatchEvent(new Event('change', { bubbles: true }))
      await vi.dynamicImportSettled()
    })
  }
  try {
    await act(async () => root.render(createElement(DesignIconPicker, {
      label: 'Button', onAsk: ask, onClose: close, onApply: apply
    })))
    expect(document.querySelectorAll('button[aria-label^="kubai-line:"]')).toHaveLength(60)
    const search = document.querySelector<HTMLInputElement>('dialog input[type="search"]')!
    const enter = async (value: string) => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, value)
        search.dispatchEvent(new Event('input', { bubbles: true }))
      })
      await act(async () => { await vi.dynamicImportSettled() })
    }
    for (const id of ['tabler:home-filled', 'ph:magnifying-glass-duotone', 'bi:gear-fill']) {
      await enter(id)
      expect(document.querySelector<HTMLSelectElement>('dialog select')?.value).toBe(id.split(':')[0])
      await act(async () => button('designIconApply').click())
      expect(apply).toHaveBeenLastCalledWith(expect.stringContaining(`data-kun-icon="${id}"`), id, 16)
    }
    await enter('')
    await select('designIcons', 'heroicons')
    await act(async () => { await vi.dynamicImportSettled() })
    const target = document.querySelector<HTMLButtonElement>('button[aria-label="heroicons:academic-cap-16-solid"]')!
    await act(async () => target.click())
    await select('designIconSize', '24')
    await act(async () => button('designIconCopy').click())
    const svg = vi.mocked(copyTextWithFeedback).mock.calls[0][0]
    expect(svg).toContain('data-kun-icon="heroicons:academic-cap-16-solid"')
    expect(svg).toContain('width="24"')
    expect(svg).toContain('viewBox="0 0 16 16"')
    await act(async () => button('canvasElementAskKun').click())
    expect(ask).toHaveBeenCalledWith(expect.stringContaining('data-kun-icon="heroicons:academic-cap-16-solid"'))
    expect(close).toHaveBeenCalledOnce()
  } finally {
    await act(async () => root.unmount())
    Object.assign(proto, original)
    vi.unstubAllGlobals()
  }
})
