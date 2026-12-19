import { createContext, useContext } from 'react'

type ProseUnit = 'word' | 'phrase'
export const FreshAnswer = createContext(false)
export const StreamProseMode = createContext<ProseUnit>('word')
export function useStreamProseUnit(): ProseUnit {
  return useContext(StreamProseMode)
}

// Decide once from the request, not the growing reply: switching mid-sentence
// would expose an incomplete phrase. Ambiguous and technical requests stay chat.
export function proseUnitForRequest(request = ''): ProseUnit {
  const lead = request.trimStart().slice(0, 180)
  if (/```|代码|脚本|程序|命令|表格|\b(?:code|script|json|csv|sql|table|url)\b/i.test(lead)) return 'word'
  return /^(?:(?:请|麻烦|帮我|给我|能否|把|将|你能|试着|一下)\s*)*(?:翻译|总结|概括|摘要|撰写|续写|扩写|改写|润色|写(?:一)?[篇封份]|.{1,40}(?:翻译成|译为|总结成))|^(?:(?:please|can you|could you)\s+)*(?:translate|summari[sz]e|rewrite|draft|write (?:an? |the )?(?:essay|article|story|report|summary|letter))\b/i.test(lead) ? 'phrase' : 'word'
}
