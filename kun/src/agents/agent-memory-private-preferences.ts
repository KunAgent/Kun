import { normalizeMemoryCandidateContent } from '../contracts/memory-distillation.js'
import { containsTransientRequest } from '../memory/memory-distillation.js'

// Automatic capture is deliberately extractive, not semantic entailment. Only
// recognize explicit standing instructions or first-person preferences. Keep
// negation and scope in the saved text; never accept a substring of a clause.
const STANDING_EN = /^(?:(?:from now on|going forward|as a standing preference),?\s+(?:please\s+)?|(?:please\s+)?(?:always|never)\s+|i\s+(?:always\s+)?prefer\s+)/iu
const STANDING_ZH = /^(?:(?:以后|今后|从今以后|往后)(?:[，,]\s*|\s*)|我(?:一直)?(?:更)?偏好)/u
const REFERENCE_OR_META = /["“”„«»「」『』‘’`<>]|(?:^|\n)\s*(?:>|[-*] |\d+[.)] )|\b(?:quot(?:e[ds]?|ing)|written by|according to|(?:document|example|manual|article|guide|policy|transcript|prompt|instruction|boss|customer|client|user)\s+(?:says?|said|reads?|states?|requires?|wrote)|(?:said|says?|wrote|reads?|states?|told me|recommended)\b|(?:do not|don't|never)\s+(?:save|remember|store)|(?:if|unless|until|except|however|though|but|only)\b|(?:not|don['’]t)\s+(?:my|a\s+(?:standing|long.term))\b)|引用|转述|据说|原文|示例|文档.{0,10}(?:说|写|要求)|(?:说|写道|表示)[：:]|(?:不要|别)(?:记住|保存|记录)|(?:如果|除非|仅限|直到)/iu

/** Return complete, host-recognized spans, never a truncated model-selected quote. */
export function privatePreferencePassages(body: string): string[] {
  // Colons and markup are ambiguous (attribution, quoted material, examples).
  // This small acceptance grammar intentionally abstains on those messages.
  if (/[：:"“”„«»「」『』‘`<>]|(?:^|\s)'|'(?:\s|$)|\r?\n[ \t]*\r?\n/u.test(body)) return []
  // Only split a same-sentence contrast when the left side independently says
  // it is temporary and the right starts an explicit standing instruction.
  const sentences = body.split(/(?<=[。！？!?；;]|\.)\s+|(?<=[。！？；])|\n/u).filter((part) => part.trim())
  const passages: string[] = []
  for (const sentence of sentences) {
    const parts = sentence.split(/(?:,\s+(?:but|whereas)\s+|[，,]\s*(?:但(?:是)?|不过)\s*)/iu).map((part) => part.trim())
    if (parts.length > 2) return []
    const standing = parts.filter(isStandingPassage)
    if (parts.some((part) => !standing.includes(part) && !isSeparateTemporaryInstruction(part))) return []
    if (parts.length === 2 && standing.length !== 1) return []
    passages.push(...standing)
  }
  return passages
}

function isStandingPassage(text: string): boolean {
  const start = STANDING_EN.test(text) ? STANDING_EN : STANDING_ZH.test(text) ? STANDING_ZH : null
  if (!start || text.length > 512 || containsTransientRequest(text) || REFERENCE_OR_META.test(text)) return false
  const payload = text.replace(start, '')
  return /[\p{L}\p{N}]/u.test(payload) && !/[()（）\[\]{}]|\b(?:today|tomorrow|this|current|now|once|temporar(?:y|ily))\b/iu.test(payload) &&
    !/(?:今天|明天|这周|本周|这份|这篇|暂时)/u.test(payload)
}

function isSeparateTemporaryInstruction(text: string): boolean {
  // An unclassified neighbor could introduce attribution or override a rule.
  // Split only on separately scoped instructions, not incidental time words.
  return /^(?:for (?:this|the) (?:turn|request|session|response|reply)\b|this time only\b|(?:这次|本次)(?:先|只|仅)?)/iu.test(text) &&
    !REFERENCE_OR_META.test(text.replace(/^this time only\b/iu, ''))
}

export function privatePreferenceTextKey(text: string): string {
  return normalizeMemoryCandidateContent(text)
}
