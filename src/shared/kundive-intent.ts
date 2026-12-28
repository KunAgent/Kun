import { annotationIntent, type KundiveAnnotation } from './kundive-annotation'

export function afterWake(text: string) {
  const match = /^(?:(?:嘿|你好|嗨|hey|hi)[，,、\s]*)?(?:小鲲|小昆|小坤|kun\s*dive(?![a-z]))[，,、:：;；。.！!？?\s]*/iu.exec(text)
  if (match) return text.slice(match[0].length).trim()
}

// A switch can be a complete segment by itself. Distinguish it from ordinary
// speech, and never normalize the literal of an annotation or an app task.
export function switchInstruction(text: string) {
  const prefix = /^(?:(?:请你?|麻烦你?)[，,、\s]*)?(?:(?:切换任务|换个任务|新任务|(?:new task|switch tasks)\b)[，,、:：;；。.！!？?\s]*)+/iu.exec(text)
  if (prefix) return text.slice(prefix[0].length).trim()
}

const digits = '零一二三四五六七八九'
function amount(text: string) {
  if (text === '半') return .5
  if (/^\d{1,4}$/.test(text)) return Number(text)
  const value = text.replace(/两/g, '二').replace(/〇/g, '零')
  if (value.length === 1 && digits.includes(value)) return digits.indexOf(value)
  const parts = /^(?:([一二三])百)?(?:([一二三四五六七八九]?)十|零)?([一二三四五六七八九])?$/.exec(value)
  if (!parts || !value || value.endsWith('零')) return NaN
  const [, hundreds, tens, units] = parts
  const tensValue = tens === undefined ? 0 : digits.indexOf(tens || '一') * 10
  return digits.indexOf(hundreds || '零') * 100 + tensValue + digits.indexOf(units || '零')
}

// Recognize historical intent independently of whether its time parses.
// Only undefined allows a normal observation; 'invalid' must stay local.
export function lookBackSeconds(text: string): number | 'invalid' | undefined {
  const phrase = text.normalize('NFKC').trim().replace(/\s+/gu, ' ')
  const zh = /^(?:请你?|麻烦你?)?(?:帮我|给我)?(回看|查看|看看|看一下|调出)(?:一下|下)?(.*)$/u.exec(phrase.replace(/ /g, ''))
  if (zh) {
    // “查看当前窗口” is a live request, not a malformed duration ending in 前.
    if (zh[1] !== '回看' && /^(?:当前|目前|眼前|面前|现在)/u.test(zh[2])) return
    const past = /^([^,。!?]*?)(?:以|之)?前的?(?:屏幕|画面|截图|截屏|窗口)/u.exec(zh[2])
    if (!past) {
      // The recognizer may still be spelling out “...秒之前的截图”. Don't
      // speculate with a current screen before the rest of the noun arrives.
      const pending = /^[^,。!?]{1,12}(?:秒|分钟?|小时)(?:以|之)?前的?[屏画截窗]?[。.!?]?$/u.test(zh[2])
      const relative = /^(?:刚才|刚刚|之前|历史)的?(?:屏幕|画面|截图|截屏|窗口)/u.test(zh[2])
      return zh[1] === '回看' || pending || relative ? 'invalid' : undefined
    }
    const time = /^(?:([^分秒]{1,5})分钟?)?(?:(半)|([^分秒]{1,5})秒)?$/u.exec(past[1])
    if (!time || (time[2] && !time[1])) return 'invalid'
    const minutes = time[1] ? amount(time[1]) : 0
    const seconds = time[3] ? amount(time[3]) : time[2] ? 30 : 0
    const total = minutes * 60 + seconds
    return total > 0 && total <= 300 ? total : 'invalid'
  }
  const en = /^(?:please,? )?(look back at|review|show) (?:the )?(?:screen|screenshot|window)\b(.*)$/iu.exec(phrase)
  if (!en || (!/^look back/i.test(en[1]) && !/\b(?:ago|earlier|previously|yesterday)\b/i.test(en[2]))) return
  const time = /^ (?:from )?(\d{1,4}) (minutes?|seconds?) ago\b/iu.exec(en[2])
  if (!time) return 'invalid'
  const seconds = Number(time[1]) * (/^min/i.test(time[2]) ? 60 : 1)
  return seconds > 0 && seconds <= 300 ? seconds : 'invalid'
}

export type KundiveIntent =
  | { kind: 'annotation'; text: string; mark: KundiveAnnotation | 'invalid' }
  | { kind: 'review'; text: string; seconds: number | 'invalid' }
  | { kind: 'instruction'; text: string; switched: boolean }

/** Shared by one-shot submission and Drive (including speculative speech).
 * Drive still enforces wake-word consent before this classification. */
export function kundiveIntent(raw: string): KundiveIntent {
  const phrase = raw.trim()
  const request = afterWake(phrase) ?? phrase
  const switched = switchInstruction(request)
  const text = switched ?? request
  const local = text.replace(/^(?:请你?|麻烦你?)[，,、\s]+/u, '')
  const mark = annotationIntent(local)
  if (mark) return { kind: 'annotation', text, mark }
  const seconds = lookBackSeconds(local)
  if (seconds !== undefined) return { kind: 'review', text, seconds }
  return { kind: 'instruction', text, switched: switched !== undefined }
}
