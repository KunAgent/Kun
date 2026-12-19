import { expect, it } from 'vitest'
import { safeWindowTranscript } from './windows-image'

function words(...values: string[]) {
  return values.map((word, index) => ['5', 1, 1, 1, 1, index + 1, 10, 10, 80, 12, 93, word].join('\t')).join('\n')
}

it('requires some confidently recognized content from the requested window', () => {
  expect(safeWindowTranscript(words('Monthly', 'report'))).toBe(true)
  expect(safeWindowTranscript('')).toBe(false)
  expect(safeWindowTranscript(words('Title').replace('93', '18'))).toBe(false)
  expect(safeWindowTranscript(words('Title', 'X'.repeat(1025)))).toBe(false)
})

it.each([
  ['Password'], ['pass', 'word'], ['API', 'key'], ['Sign', 'in'], ['123456'], ['test@example.com'],
  ['一次性验证码'], ['密', '码'], ['登录'], ['••••••'], ['Private', 'browsing']
])('rejects a sensitive window with %s before sharing pixels', (...terms) => {
  expect(safeWindowTranscript(words('Menu', ...terms, 'File'))).toBe(false)
})
