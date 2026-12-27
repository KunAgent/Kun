import { describe, expect, it } from 'vitest'
import { splitWorkFileName } from './WorkFileName'

describe('splitWorkFileName', () => {
  it('keeps the part that tells two long drafts apart', () => {
    expect(splitWorkFileName('教师组AI创新应用大赛_评分标准_精简版.docx').tail).toBe('标准_精简版.docx')
    expect(splitWorkFileName('教师组AI创新应用大赛_评分标准_细目版(1).docx').tail).toBe('细目版(1).docx')
  })

  it('leaves short names whole', () => {
    expect(splitWorkFileName('workbuddy.md')).toEqual({ head: 'workbuddy.md', tail: '' })
  })

  it('never loses or splits a character', () => {
    for (const name of ['no-extension-but-quite-long', '😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀.md', 'a.very-long-non-extension-suffix']) {
      const { head, tail } = splitWorkFileName(name)
      expect(head + tail).toBe(name)
      expect(tail).not.toBe('')
      expect(tail).not.toMatch(/^[\uDC00-\uDFFF]/)
    }
  })
})
