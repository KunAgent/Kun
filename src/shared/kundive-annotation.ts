export type KundiveAnnotation = {
  position?: 'center' | 'left' | 'right' | 'top' | 'bottom'
  color?: 'red' | 'blue' | 'green' | 'yellow'
} & ({ shape: 'circle' | 'rectangle' | 'arrow' | 'clear' } | { shape: 'text'; text: string })

export function validCaption(text: string) {
  return typeof text === 'string' && !!text.trim() && text.length <= 160 &&
    !/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\p{Bidi_Control}]/u.test(text)
}

const positions: Record<string, NonNullable<KundiveAnnotation['position']>> = {
  左: 'left', 右: 'right', 上: 'top', 下: 'bottom', 顶: 'top', 底: 'bottom', 中: 'center', 正: 'center',
  left: 'left', right: 'right', top: 'top', bottom: 'bottom', center: 'center', middle: 'center'
}
const colors: Record<string, NonNullable<KundiveAnnotation['color']>> = {
  红: 'red', 蓝: 'blue', 绿: 'green', 黄: 'yellow',
  red: 'red', blue: 'blue', green: 'green', yellow: 'yellow'
}
const shapes: Record<string, Exclude<KundiveAnnotation['shape'], 'text'>> = {
  圆: 'circle', 圆圈: 'circle', 圆形: 'circle', 圈: 'circle',
  矩形: 'rectangle', 长方形: 'rectangle', 箭头: 'arrow',
  circle: 'circle', rectangle: 'rectangle', arrow: 'arrow'
}

// Match the entire request: any unconsumed target or extra action belongs to the normal task flow.
const chineseDraw = /^(?:在?(?:屏幕|桌面)上?|在)?(?<position>[左右上下](?:边|侧|方|面)?|顶部|底部|中间|中心|中央|正中间?)?(?:帮我)?画(?:出)?(?:一个|个|一支|支)?(?:(?<color>[红蓝绿黄])色?的?)?(?<shape>圆圈|圆形|圆|圈|矩形|长方形|箭头)$/
const englishDraw = /^draw (?:an? )?(?:(?<color>red|blue|green|yellow) )?(?<shape>circle|rectangle|arrow)(?: (?:on|at|in) (?:the )?(?:(?<position>left|right|top|bottom|center|middle)(?: side)?(?: of (?:the )?(?:screen|desktop))?|screen|desktop))?$/

// An explicit screen caption, never a generic request to type into an app.
// Match the command separately from its literal so case, spaces and punctuation survive.
const zhCaption = /^(?:请你?|麻烦你?)?(?:帮我|给我)?(?:在?(?:屏幕|桌面)上?)?(?<position>[左右上下](?:边|侧|方|面)?|顶部|底部|中间|中心)?(?:用(?<color>[红蓝绿黄])色?)?\s*(?:文字标注|标注文字|打字标注|标注)\s*[:：，,]?\s*(?<literal>[\s\S]*)$/u
const enCaption = /^(?:please,?\s+)?(?:(?:show|add)\s+)?(?:(?<color>red|blue|green|yellow)\s+)?(?:screen\s+caption|annotate\s+screen)(?:\s+(?:on the )?(?<position>left|right|top|bottom|center))?(?=[:：,，\s]|$)\s*[:：,，]?\s*(?<literal>[\s\S]*)$/iu

export function parseAnnotation(text: string): KundiveAnnotation | undefined {
  const mark = annotationIntent(text)
  return mark === 'invalid' ? undefined : mark
}

// Once a caption prefix matched, even a malformed literal must stay local.
export function annotationIntent(text: string): KundiveAnnotation | 'invalid' | undefined {
  if (typeof text !== 'string') return undefined
  const caption = zhCaption.exec(text.trim())?.groups ?? enCaption.exec(text.trim())?.groups
  if (caption) {
    const { literal, position, color } = caption
    const quoted = /^(?:“([^”]*)”|「([^」]*)」|"([^"]*)")[。.!！]?$/u.exec(literal)
    const value = quoted ? quoted[1] ?? quoted[2] ?? quoted[3] : literal.trim()
    if (!validCaption(value) || /^[：:，,。！!?？]/u.test(value)) return 'invalid'
    const mark: KundiveAnnotation = { shape: 'text', text: value }
    if (position) mark.position = positions[position.toLowerCase()] ?? positions[position[0]]
    if (color) mark.color = colors[color.toLowerCase()]
    return mark
  }
  const command = text.trim().replace(/[。.!！?？,，]+$/u, '').trim().toLowerCase()
  const zh = command.replace(/[\s，,]/gu, '').replace(/^(?:请你?|麻烦)?(?:帮我|给我)?/, '')
  if (/^(?:清除|清空|移除)(?:所有|全部)?(?:屏幕|桌面)?(?:上的?)?标注$/.test(zh)) {
    return { shape: 'clear' }
  }
  const en = command.replace(/\s+/g, ' ').replace(/^please,? /, '')
  if (/^(?:clear|remove) (?:all )?(?:the )?(?:screen |desktop )?annotations?$/.test(en)) {
    return { shape: 'clear' }
  }

  const groups = chineseDraw.exec(zh)?.groups ?? englishDraw.exec(en)?.groups
  if (!groups) return undefined
  const { color, shape, position } = groups
  const annotation: KundiveAnnotation = { shape: shapes[shape] }
  if (position) annotation.position = positions[position] ?? positions[position[0]]
  if (color) annotation.color = colors[color]
  return annotation
}
