// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, expect, it } from 'vitest'
import '../../i18n'
import { AssistantMarkdown } from './AssistantMarkdown'
import { PassiveAssistantMarkdown } from './PassiveAssistantMarkdown'
import { StreamdownAssistant } from './StreamdownAssistant'

// Check selector matching on the real renderers. jsdom does not measure line breaks.
const css = [
  'styles/base-shell/typography.css',
  'styles/markdown-code/chat-answer.css',
  'components/chat/translation/translation.css'
].map(path => readFileSync(`src/renderer/src/${path}`, 'utf8')).join('\n')
// jsdom exposes var() references verbatim. Check the referenced values as well.
const measure = 'var(--kun-reading-measure)'
const style = document.createElement('style')
const message = document.createElement('div')

beforeEach(() => {
  style.textContent = css
  document.head.append(style)
  document.body.append(message)
})

afterEach(() => {
  message.remove()
  style.remove()
})

function render(content: ReactElement, id = 'answer') {
  message.dataset.timelineBlockId = id
  message.innerHTML = renderToStaticMarkup(createElement('div', { className: 'ds-markdown ds-chat-answer' }, content))
  return (selector: string) => getComputedStyle(message.querySelector(selector)!)
}

it('keeps the answer wide for code and tables, with one narrower column for both Markdown renderers', () => {
  const text = ['# 标题', '正文与 `inline code`', '## 节', '- 列表', '### 示例', '> 引用',
    '```text\n' + 'long-command'.repeat(20) + '\n```', '| 标题 |\n| --- |\n| 内容 |'].join('\n\n')
  for (const answer of [
    createElement(StreamdownAssistant, { text, streaming: false }),
    createElement(PassiveAssistantMarkdown, { text })
  ]) {
    const cssOf = render(answer)
    const answerStyle = cssOf('.ds-chat-answer')
    expect(answerStyle.maxInlineSize).toBe('49.5rem')
    expect(answerStyle.fontSize).toBe('var(--kun-type-reading)')
    expect(answerStyle.lineHeight).toBe('var(--kun-leading-reading)')
    const tokens = getComputedStyle(document.documentElement)
    expect(tokens.getPropertyValue('--kun-type-reading')).toBe('1rem')
    expect(tokens.getPropertyValue('--kun-leading-reading')).toBe('1.7')
    expect(tokens.getPropertyValue('--kun-reading-measure')).toBe('43rem')
    expect(answerStyle.overflowWrap).toBe('anywhere')
    for (const tag of ['p', 'h1', 'h2', 'h3', 'ul', 'blockquote']) {
      expect(cssOf(tag).maxInlineSize).toBe(measure)
    }
    expect(['h1', 'h2', 'h3'].map(tag => cssOf(tag).fontSize)).toEqual(['1.625em', '1.3125em', '1.125em'])
    expect(cssOf('h1').marginBlockStart).toBe('0')
    expect(cssOf('p').marginBlock).toBe('0.875em')
    expect(cssOf('li').marginBlock).toBe('0.375em')
    expect(cssOf('p code').overflowWrap).toBe('anywhere')
    expect(cssOf('pre').whiteSpace).toBe('pre')
    for (const wide of message.querySelectorAll('pre, table')) {
      for (let el: Element | null = wide; el && el !== message; el = el.parentElement) {
        expect(getComputedStyle(el).maxInlineSize).not.toBe(measure)
      }
    }
    expect(message.querySelector('table')).not.toBeNull()
  }
})

it('aligns translations and adds space only after a visible process segment', () => {
  const cssOf = render(createElement(PassiveAssistantMarkdown, { text: '使用 TypeScript 处理 12 个文件。' }))
  message.querySelector('p')!.insertAdjacentHTML('afterend', '<span class="ds-reading-line">Process 12 files.</span>')
  expect(cssOf('.ds-reading-line').maxInlineSize).toBe(measure)
  const segment = document.createElement('div')
  segment.className = 'ds-process-segment'
  message.before(segment)
  try {
    expect(cssOf('.ds-chat-answer').marginBlockStart).not.toBe('0.5rem')
    segment.textContent = '已读取 12 个文件'
    expect(cssOf('.ds-chat-answer').marginBlockStart).toBe('0.5rem')
  } finally {
    segment.remove()
  }
})

it('keeps only the growing fragment on normal wrapping during streaming, catch-up and buffered reveal', () => {
  const text = '已完成的段落。\n\n正在写的段落。'
  const phases = [['live-assistant', true], ['live-assistant', false], ['answer', true], ['answer', false]] as const
  for (const [id, streaming] of phases) {
    const cssOf = render(createElement(StreamdownAssistant, { text, streaming }), id)
    expect(cssOf('p').textWrap).toBe('pretty')
    const tail = cssOf('.space-y-4:last-child p')
    expect(tail.textWrap === 'pretty').toBe(id === 'answer' && !streaming)
    expect(tail.lineBreak === 'strict').toBe(id === 'answer' && !streaming)
  }
})

it('does not restrict media, nested fences, or unrelated compact Markdown', () => {
  const cssOf = render(createElement(StreamdownAssistant, { text: '普通段落。', streaming: false }))
  const block = message.querySelector('.space-y-4')!
  block.insertAdjacentHTML('beforeend', '<p><a><img alt="示例"></a></p><ol><li><pre>code</pre></li></ol>')
  expect(cssOf('p:last-of-type').maxInlineSize).toBe('100%')
  expect(cssOf('ol').maxInlineSize).toBe('100%')
  message.firstElementChild!.classList.remove('ds-chat-answer')
  expect(cssOf('p').maxInlineSize).not.toBe(measure)
  expect(cssOf('p').textWrap).not.toBe('pretty')
})

it('keeps safe Markdown natural during reveal and preserves literal text and line breaks', () => {
  const text = '原文\n**不要解析**'
  const busy = render(createElement(PassiveAssistantMarkdown, { text, revealing: true }))
  expect(busy('p').textWrap).not.toBe('pretty')
  const settled = render(createElement(PassiveAssistantMarkdown, { text }))
  expect(settled('p').textWrap).toBe('pretty')
  const plain = render(createElement(AssistantMarkdown, { text, streaming: false, plainText: true }))
  expect(plain('[data-assistant-plain]').maxInlineSize).toBe(measure)
  expect(plain('[data-assistant-plain]').whiteSpace).toBe('pre-wrap')
  expect(message.textContent).toBe(text)
})

it('lets H2–H4 own the first gap through frozen fragments without tightening prose or lists', () => {
  const text = '前文。\n\n## 二级\n\n首段。\n\n次段。\n\n### 三级\n\n说明。\n\n#### 四级\n\n最后。\n\n## 列表\n\n- 列表项'
  for (const answer of [
    createElement(PassiveAssistantMarkdown, { text }),
    createElement(StreamdownAssistant, { text, streaming: true }),
    createElement(StreamdownAssistant, { text, streaming: false })
  ]) {
    render(answer)
    const paragraphs = [...message.querySelectorAll('p')]
    const start = (i: number) => getComputedStyle(paragraphs[i]).marginBlockStart
    expect([start(1), start(3), start(4)]).toEqual(['0', '0', '0'])
    expect(start(2)).not.toBe('0')
    expect(getComputedStyle(message.querySelector('ul')!).marginBlockStart).not.toBe('0')
  }
})
