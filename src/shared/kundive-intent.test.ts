import { describe, expect, it } from 'vitest'
import { kundiveIntent } from './kundive-intent'

describe('KunDive request routing', () => {
  it.each([
    ['回看十五秒前的截图', 15], ['小鲲，新任务，回看１５秒前的截图', 15], ['请帮我查看四十五秒前的画面', 45],
    ['看看两分半前的窗口', 150], ['回看半分钟前的截图', 30], ['调出一分三十秒之前的截屏', 90],
    ['回看两百零五秒以前的截图', 205], ['回看五分钟前的截图', 300], ['New task: review the screen from 20 seconds ago', 20],
    ['回看刚才的截图', 'invalid'], ['查看之前的窗口', 'invalid'], ['看看几分钟前的截图', 'invalid'],
    ['回看0秒前的截图', 'invalid'], ['回看半前的截图', 'invalid'], ['新任务，回看六分钟前的截图', 'invalid'],
    ['小鲲；新任务；回看十五秒前的截图', 15], ['看看一百二十五秒之前的', 'invalid'],
    ['回看一百零秒前的截图', 'invalid'], ['回看一小时前的截图', 'invalid'], ['Show the window 1 hour ago', 'invalid']
  ])('recognizes a read-only request regardless of time validity: %s', (text, seconds) => {
    expect(kundiveIntent(text as string)).toMatchObject({ kind: 'review', seconds })
  })

  it.each(['查看当前窗口', '看看目前的屏幕', '帮我看看这个窗口', '输入回看两分钟前的截图', '把标题改成屏幕标注',
    'show the window from Zoom', 'Type screen caption: example', 'draw an arrow on slide.png'])(
    'leaves ordinary tasks and literals intact: %s', text => {
      expect(kundiveIntent(text)).toEqual({ kind: 'instruction', text, switched: false })
    })

  it('separates invalid from unrelated captions without normalizing their literal', () => {
    expect(kundiveIntent('KunDive, New task: Screen caption: “Ａbc · 1”')).toMatchObject({
      kind: 'annotation', mark: { shape: 'text', text: 'Ａbc · 1' }
    })
    for (const text of ['小鲲，新任务，屏幕标注：', '请你，在屏幕上标注：', 'Screen caption: ""', '新任务，屏幕标注：多\n行',
      '新任务、屏幕标注：', '麻烦你在屏幕上标注：', 'Please, screen  caption: ""']) {
      expect(kundiveIntent(text)).toMatchObject({ kind: 'annotation', mark: 'invalid' })
    }
  })
})
