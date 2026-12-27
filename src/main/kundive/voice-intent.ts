import { afterWake } from '../../shared/kundive-intent'

// Recognition is not speaker authentication. Suppress high-confidence asides
// locally, before speculative reads, and offer a deterministic wake-only mode.
const aside = /^(?:喂[，,\s]*(?:你好|听得见吗)|同事们|各位(?:好|同事)|大家(?:好|早上好)|(?:[老小]\p{Script=Han}|爸|妈|老婆|老公)[，,\s]+(?=\S)|(?:请|欢迎)?(?:点赞|订阅|关注本频道)|感谢(?:大家)?(?:收看|观看)|(?:hello|hi|hey) (?:everyone|guys|team|mom|dad)\b|(?:thanks for watching|please subscribe)\b)/iu
const noise = /^(?:嗯+|呃+|啊+|哦+|哈哈+|uh+|um+|hmm+|\[(?:music|noise|applause)\])[\s。！.,，!]*$/iu

export function addressedSpeech(raw: string, requireWake: boolean, expecting: boolean) {
  const addressed = afterWake(raw)
  if (addressed !== undefined) return addressed
  if (requireWake || aside.test(raw) || (!expecting && noise.test(raw))) return undefined
  return raw
}

/** Resolve an explicit spoken reference, not a free-standing model suggestion. */
export function refersToLiveTarget(text: string) {
  return /(?:刚才|刚刚|之前)(?:你)?(?:说|提到|指出|介绍)的|你(?:说|提到)的那个|\b(?:you (?:just )?(?:mentioned|described|suggested)|that (?:button|field|switch))\b/iu.test(text)
}
