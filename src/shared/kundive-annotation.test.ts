import { describe, expect, it } from 'vitest'
import { parseAnnotation, type KundiveAnnotation } from './kundive-annotation'

describe('parseAnnotation', () => {
  it.each<[string, KundiveAnnotation]>([
    ['帮我画个圆', { shape: 'circle' }],
    ['在屏幕左边用蓝色标注“这里是 API Key 栏”。', { shape: 'text', text: '这里是 API Key 栏', position: 'left', color: 'blue' }],
    ['屏幕标注：请看这里', { shape: 'text', text: '请看这里' }],
    ['Screen caption: Hello, Kun!', { shape: 'text', text: 'Hello, Kun!' }],
    ['在屏幕左边画红色圆圈', { shape: 'circle', position: 'left', color: 'red' }],
    [' 请，帮我在桌面右侧，画一个蓝色的矩形。 ', { shape: 'rectangle', position: 'right', color: 'blue' }],
    ['在屏幕上方画一支绿色箭头！', { shape: 'arrow', position: 'top', color: 'green' }],
    ['在底部画黄色长方形', { shape: 'rectangle', position: 'bottom', color: 'yellow' }],
    ['屏幕正中间画个圈', { shape: 'circle', position: 'center' }],
    ['在屏幕上画个圆。', { shape: 'circle' }],
    ['清除标注', { shape: 'clear' }],
    ['请清空屏幕上的标注。', { shape: 'clear' }],
    ['Please, DRAW  a circle!', { shape: 'circle' }],
    ['draw a blue rectangle on the left side of the screen.', { shape: 'rectangle', color: 'blue', position: 'left' }],
    ['draw an arrow in the center', { shape: 'arrow', position: 'center' }],
    ['draw a yellow arrow on the desktop', { shape: 'arrow', color: 'yellow' }],
    ['Clear all annotations.', { shape: 'clear' }]
  ])('recognizes the complete annotation command %s', (text, expected) => {
    expect(parseAnnotation(text)).toStrictEqual(expected)
  })

  it.each([
    '', '   ', '。', '箭头', '画个紫色圆', '如何画个圆？', '画个圆是什么意思',
    '在 Photoshop 中画个圆', '用画图画个矩形', '在屏幕左边的 Word 里画圆圈',
    '在照片.jpg上画箭头', '画个圆.png', '清除文档里的标注',
    '不要帮我画个圆', '请别清除标注。', '不，画个圆。',
    '画个圆，然后截图', '画个圆和箭头', '清除标注。画个矩形。', '打开浏览器，再画个圆',
    'draw a circle in Paint', 'draw an arrow on slide.png', 'clear annotations from report.pdf',
    "don't draw a circle", 'do not clear annotations', 'draw a circle and save it',
    'draw a circle\nclear annotations', 'clear annotations, then close the app'
  ])('leaves unsupported or non-standalone input to the task flow: %s', (text) => {
    expect(parseAnnotation(text)).toBeUndefined()
  })
})
