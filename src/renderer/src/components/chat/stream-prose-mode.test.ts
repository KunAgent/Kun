import { expect, it } from 'vitest'
import { proseUnitForRequest } from './stream-prose-mode'

it.each(['请帮我写一篇文章', '把这段译为中文', '总结下面的内容', 'Could you translate this?', 'Write an essay'])('groups explicit writing requests: %s', request => {
  expect(proseUnitForRequest(request)).toBe('phrase')
})

it.each(['你好', '帮我写一个脚本', '请总结这段代码', 'Write a SQL query', 'What is 3.14?', ''])('keeps chat and technical requests out of phrase mode: %s', request => {
  expect(proseUnitForRequest(request)).toBe('word')
})
