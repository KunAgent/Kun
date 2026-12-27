// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import i18n from '../../i18n'
import { highlightCodeHtml } from '../../lib/code-highlighting'
import { LiveAssistantStreamingProvider } from './live-assistant-streaming'
import { StreamdownAssistant } from './StreamdownAssistant'
import { StreamdownCode } from './StreamdownCode'

const example = [
  '不推荐：', '',
  '[ 取消 ] [ 保存更改 ]     点击前',
  '[ 取消 ] [  ◌  ]        加载中，布局发生变化', '',
  '推荐：', '',
  '[ 取消 ] [ 保存更改 ]     点击前',
  '[ 取消 ] [    ◌    ]     加载中，保持原有尺寸',
  '[ 取消 ] [  已保存  ]     完成'
].join('\n')

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  host.className = 'ds-markdown ds-chat-answer'
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  await i18n.changeLanguage('en')
})

it('renders all ten lines in the conversation, with actions outside the scrolling text', async () => {
  const style = document.createElement('style')
  style.textContent = readFileSync('src/renderer/src/styles/markdown-code/prose-and-code-blocks.css', 'utf8')
  document.head.append(style)
  try {
    const text = ['例如：', '', '```text', example, '```', '', '下一段。'].join('\n')
    await act(async () => root.render(createElement(StreamdownAssistant, { text, streaming: false })))
    const block = host.querySelector('.ds-code-block')!
    expect(block.querySelector('.ds-code-block-header, [aria-expanded]')).toBeNull()
    expect(block.querySelectorAll('.line')).toHaveLength(10)
    expect(block.querySelector('.line:last-child')?.textContent).toContain('完成')
    expect(block.querySelectorAll('.ds-code-block-body > .ds-code-block-actions button')).toHaveLength(2)
    expect(getComputedStyle(block).width).toBe('fit-content')
    const pre = getComputedStyle(block.querySelector('pre')!)
    expect(pre.fontSize).toBe('13.5px')
    expect(pre.lineHeight).toBe('20px')
    expect(pre.overflowX).toBe('auto')
  } finally {
    style.remove()
  }
})

it('counts hidden lines as the source grows, preserving expansion until replacement', async () => {
  await i18n.changeLanguage('zh')
  const render = (code: string) => act(async () => root.render(createElement(StreamdownCode,
    { 'data-block': true, className: 'language-text' }, code)))
  await render(`${example}\n第十一行`)
  const toggle = host.querySelector<HTMLButtonElement>('[aria-expanded]')!
  expect(toggle.textContent).toBe('展开剩余 1 行')
  expect(toggle.getAttribute('aria-controls')).toBe(host.querySelector('.ds-code-block-body')!.id)
  expect(host.textContent).not.toContain('第十一行')
  await render(`${example}\n第十一行\n第十二行`)
  expect(toggle.textContent).toBe('展开剩余 2 行')
  await act(async () => toggle.click())
  expect(toggle.getAttribute('aria-expanded')).toBe('true')
  expect(toggle.textContent).toBe('收起至 10 行')
  await render(`${example}\n第十一行\n第十二行\n第十三行`)
  expect(host.textContent).toContain('第十三行')
  await act(async () => toggle.click())
  expect(host.querySelectorAll('.line')).toHaveLength(10)
  expect(toggle.textContent).toBe('展开剩余 3 行')
  await act(async () => toggle.click())
  await render(`替换\n${example}`)
  expect(toggle.getAttribute('aria-expanded')).toBe('false')
})

it('keeps light and dark Shiki tokens across a fold ending on a blank line', async () => {
  const preview = [...Array.from({ length: 9 }, (_, i) => `const n${i} = ${i}`), ''].join('\n')
  const full = `${preview}\nconst last = 10`
  // Cache both Shiki results so act() can flush each highlight without a timer.
  await highlightCodeHtml(preview, 'ts')
  await highlightCodeHtml(full, 'ts')
  await act(async () => root.render(createElement(LiveAssistantStreamingProvider, {
    streaming: false,
    children: createElement(StreamdownCode, { 'data-block': true, className: 'language-ts' }, full)
  })))
  expect(host.querySelectorAll('pre .line')).toHaveLength(10)
  expect(host.querySelector('pre .line:last-child')?.textContent).toBe('')
  const toggle = host.querySelector<HTMLButtonElement>('[aria-expanded]')!
  await act(async () => toggle.click())
  expect(host.querySelectorAll('pre .line')).toHaveLength(11)
  const token = host.querySelector<HTMLElement>('pre .line:last-child span')!
  expect(token.textContent).toBe('const')
  expect(token.style.color).toBeTruthy()
  expect(token.style.getPropertyValue('--shiki-dark')).toBeTruthy()
  await act(async () => toggle.click())
  expect(host.querySelectorAll('pre .line')).toHaveLength(10)
  expect(host.querySelector('pre .line span[style]')).not.toBeNull()
})

it('copies and downloads the entire collapsed source, with in-place copy feedback', async () => {
  const code = `${example}\n  <last line>`
  const writeText = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal('navigator', { clipboard: { writeText } })
  const createObjectURL = vi.fn((_blob: Blob) => 'blob:example')
  const revokeObjectURL = vi.fn()
  vi.stubGlobal('URL', { createObjectURL, revokeObjectURL })
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  await act(async () => root.render(createElement(LiveAssistantStreamingProvider, {
    streaming: false,
    children: createElement(StreamdownCode, { 'data-block': true, className: 'language-plain' }, code + '\n')
  })))
  expect(host.querySelector('[aria-expanded]')?.textContent).toBe('Show 1 more line')
  expect(host.textContent).not.toContain('last line')
  const [download, copy] = host.querySelectorAll<HTMLButtonElement>('.ds-code-block-action')
  await act(async () => download.click())
  expect(click.mock.contexts[0]).toHaveProperty('download', 'code.txt')
  expect(revokeObjectURL).toHaveBeenCalledWith('blob:example')
  const reader = new FileReader()
  const downloaded = new Promise((resolve) => { reader.onload = () => resolve(reader.result) })
  reader.readAsText(createObjectURL.mock.calls[0][0])
  expect(await downloaded).toBe(code)
  vi.useFakeTimers()
  await act(async () => copy.click())
  expect(writeText).toHaveBeenCalledWith(code)
  expect(copy.getAttribute('aria-label')).toBe('Copied')
  await act(async () => { vi.advanceTimersByTime(2000) })
  expect(copy.getAttribute('aria-label')).toBe('Copy text')
})
