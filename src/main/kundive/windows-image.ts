import { isSensitiveText } from '../local-simulator/observe-tree'
import { recognizeLocalImage } from '../services/bundled-ocr'

// The desktop installer does not give Kun an MSIX identity. Check the actual
// single-window image with the bundled local reader before model dispatch.
export function safeWindowTranscript(tsv: string) {
  if (Buffer.byteLength(tsv) > 1024 * 1024) return false
  const rows = tsv.split(/\r?\n/)
  if (rows.length > 4000) return false
  const words: string[] = []
  let confident = 0
  for (const row of rows) {
    const [level, , , , , , , , , , accuracy, ...parts] = row.split('\t')
    if (level !== '5') continue
    const word = parts.join(' ').trim()
    if (!word) continue
    if (!accuracy || !Number.isFinite(Number(accuracy)) || Number(accuracy) < 0) return false
    if (Number(accuracy) >= 60) confident++
    const phrase = [...words.slice(-4), word]
    const line = phrase.join(' ')
    if (isSensitiveText(word) || isSensitiveText(line) || isSensitiveText(phrase.join('')) ||
        /\b(?:login|sign[ -]?in|payment|wallet|card number|credential|password|passkey|secret|token|private browsing|incognito)\b|(?<!\d)\d{4,8}(?!\d)|登录|支付|口令|密码|密钥/iu.test(line)) return false
    words.push(word)
  }
  return confident > 0
}

export async function inspectWindowsImage(jpeg: string, signal: AbortSignal) {
  signal.throwIfAborted()
  const tsv = await recognizeLocalImage(Buffer.from(jpeg, 'base64'), () => !signal.aborted)
  signal.throwIfAborted()
  if (!safeWindowTranscript(tsv)) throw new Error('unsafe')
}
