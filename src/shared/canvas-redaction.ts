import { redactSecretText } from './secret-redaction'

// The preview, draft copy, transcript excerpt and tool projection use the same
// filter. This is a safety net, not a guarantee that arbitrary text is public.
export function canvasExcerpt(raw: string): string {
  return redactSecretText(raw
    .replace(/-----BEGIN [^\r\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^\r\n]*PRIVATE KEY-----|$)/gi, '<redacted>')
    .replace(/(?:set-cookie|cookie|authorization|proxy-authorization)\s*:[^\r\n]*/gi, '<redacted>')
    .replace(/https?:\/\/[^\s<>"']+/gi, link => {
      try { return new URL(link).origin } catch { return '<redacted>' }
    })
    .replace(/\b(?:sk-[\w-]{12,}|gh[pousr]_[\w-]{12,}|github_pat_[\w-]+|AKIA[A-Z\d]{16}|eyJ[\w-]+\.[\w-]+\.[\w-]+)\b/g, '<redacted>')
    .replace(/(?:密码|验证码|口令|密钥|passwd|api[ _-]?key|access[ _-]?token|secret|password|passphrase|token)["']?\s*[:=：]\s*[^\r\n]+/gi, '<redacted>')
    .replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, ''))
}
