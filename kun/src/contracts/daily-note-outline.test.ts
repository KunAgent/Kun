import { describe, expect, it } from 'vitest'
import { moveDailyNoteOutline, replaceDailyNoteTaskNotes } from './daily-note-outline.js'
import { parseDailyNoteTasks } from './daily-notes-markdown.js'

describe('agent daily note outline edits', () => {
  it('keeps headings and plain group labels, link-only tasks and literal fenced text', () => {
    const source = ['# 计划', '发布准备', '  - [ ] [会话](kun://thread/t)', '  - [x] 归档',
      '- [ ] ', '', '    ```md', '    - [ ] 代码示例', '    ```', '- [ ]', '', '正文'].join('\n')
    const result = moveDailyNoteOutline(source, '', { pruneEmpty: true })
    expect(result).toMatchObject({ movedCount: 2, prunedCount: 1 })
    expect(parseDailyNoteTasks(result.nextTo).map(t => t.link?.url)).toEqual(['kun://thread/t', undefined])
    expect(result.nextTo).toContain('# 计划\n发布准备\n  - [ ] [会话]')
    expect(result.nextTo).toContain('    ```md\n    - [ ] 代码示例\n    ```')
    expect(result.nextFrom).toBe('# 计划\n发布准备\n  - [x] 归档\n\n正文')
  })
  it('normalizes an orphaned indent and keeps appended tasks outside an unclosed destination fence', () => {
    const moved = moveDailyNoteOutline('    - [ ] 旧任务\r\n      备注', '- [ ] 今天\r\n~~~md\r\n- [ ] 示例', {})
    expect(moved.nextTo).toBe('- [ ] 今天\r\n- [ ] 旧任务\r\n  备注\r\n~~~md\r\n- [ ] 示例')
    expect(parseDailyNoteTasks(moved.nextTo).map(t => t.parentLine)).toEqual([null, null])
  })
  it('stops on duplicate stable identities and keeps a nested heading inside its list item', () => {
    const source = '- [ ] 开放\n  # 细节\n  说明\n独立正文'
    expect(moveDailyNoteOutline(source, '', {}).nextTo).toBe('- [ ] 开放\n  # 细节\n  说明\n')
    const duplicate = '- [ ] <!--kun:todo=00000000-0000-0000-0000-000000000001--> 开放'
    expect(() => moveDailyNoteOutline(duplicate, duplicate, {})).toThrow(/Duplicate/)
  })
  it('edits direct notes without detaching a nested group or rewriting code', () => {
    const md = '- [ ] 父项\n  旧备注\n  - 分组\n    - [ ] 子项\n    ~~~\n    - [ ] 示例\n    ~~~'
    const tasks = parseDailyNoteTasks(md)
    expect(tasks.map(t => t.text)).toEqual(['父项', '子项'])
    expect(replaceDailyNoteTaskNotes(md, tasks[0], ['新一', '新二'])).toBe(md.replace('旧备注', '新一\n  新二'))
    expect(replaceDailyNoteTaskNotes(md, tasks[1], ['新备注'])).toContain('    ~~~\n    - [ ] 示例\n    ~~~')
  })
})
