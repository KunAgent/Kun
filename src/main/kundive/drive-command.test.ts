import { describe, expect, it } from 'vitest'
import { driveCommand, stableClause, updatedInstruction } from './drive-command'

describe('Drive spoken controls', () => {
  it.each([
    ['停！', 'stop'], ['停止。', 'stop'], ['请，停一下。', 'pause'], ['诶，等一下！', 'pause'],
    ['请你立即停止。', 'stop'], ['稍等一下', 'pause'], ['继续执行', 'resume'],
    ['继续', 'resume'], ['停，停，停', 'stop'], ['STOP, please.', 'stop'], ['Hold on', 'pause'],
    ['先别操作', 'pause'], ['修改标题，等一下！', 'pause'], ['open the sidebar. Stop!', 'stop'],
    ['一時停止', 'pause'], ['계속', 'resume'], ['СТОП', 'stop'], ['ठहरो', 'pause'], ['ทำต่อ', 'resume']
  ])('handles %s locally', (text, action) => expect(driveCommand(text)).toBe(action))

  it.each(['停止计时器', '不要停止', '把标题改成暂停', '继续修改', 'stop the timer', 'do not stop', 'please do not pause'])(
    'does not treat %s as a standalone control', text => expect(driveCommand(text)).toBeUndefined())

  it('accepts a stable prefix with a clause boundary even without spaces, never an incomplete literal', () => {
    expect(stableClause('把标题改成周报', '把标题改成周报然后看下一页')).toBe('把标题改成周报')
    expect(stableClause('查找标题，先', '查找标题，先别点')).toBe('查找标题')
    expect(stableClause('Find the title', 'Find the title and then read it')).toBe('Find the title')
    expect(stableClause('把标题改成周报', '把标题改成月报，然后')).toBeUndefined()
    expect(stableClause('把标题改成周报', '把标题改成周报，不对，换成月报')).toBeUndefined()
    expect(stableClause('把标题改成', '把标题改成，等一下')).toBeUndefined()
    expect(stableClause('请输入', '请输入密码')).toBeUndefined()
    expect(stableClause('暂停一下', '暂停一下。')).toBeUndefined()
    expect(stableClause('Type 3', 'Type 3.1415')).toBeUndefined()
  })

  it('retains a correction target but removes its superseded text', () => {
    expect(updatedInstruction('把标题改成周报', '不对，改成月报')).toBe('把标题改成月报')
    expect(updatedInstruction('', '把标题改成周报，不对，改成月报')).toBe('把标题改成月报')
    expect(updatedInstruction('选中标题', '然后打开预览')).toBe('选中标题\n然后打开预览')
    expect(updatedInstruction('选择标题', '打开侧边栏')).toBe('打开侧边栏')
    expect(updatedInstruction('选择标题', '不对')).toBe('')
    expect(updatedInstruction('', '不对称图形')).toBe('不对称图形')
    expect(updatedInstruction('把标题改成周报', '我的意思是，改成月报')).toBe('把标题改成月报')
    expect(updatedInstruction('', '检查不对的地方')).toBe('检查不对的地方')
    expect(updatedInstruction('', 'Type actually in the field')).toBe('Type actually in the field')
  })
})
