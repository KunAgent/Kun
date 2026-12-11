const SECRET_KEY_PATTERN =
  /(api[-_]?key|authorization|bearer|client[-_]?secret|password|passphrase|secret|token|cookie)/i
const DIGEST_AUTH_HEADER_PATTERN =
  /["']?(?<![a-z0-9_-])([a-z0-9_-]*authorization)\b["']?\s*[:=]\s*["']?Digest\s+(?:[a-z0-9_-]+=(?:"[^"]*"|[^\s,;]+)(?:\s*,\s*)?)+["']?/gi
const SECRET_KV_PATTERN =
  /["']?(?<![a-z0-9_-])([a-z0-9_-]*(?:authorization|api[-_]?key|client[-_]?secret|password|passphrase|secret|token|cookie))\b["']?\s*[:=]\s*["']?((?:(?:Bearer|Basic|Token|Digest)\s+)?(?!<redacted>)[^"'\s,;}]+)["']?/gi
const STANDALONE_BEARER_PATTERN = /\bbearer\s+(?!<redacted>)([^\s,;]+)/gi
const STANDALONE_BASIC_PATTERN = /\bbasic\s+(?!<redacted>)([A-Za-z0-9+/=_-]{6,})/gi
const STANDALONE_DIGEST_PATTERN = /\bdigest\s+(?:[a-z0-9_-]+=(?:"[^"]*"|[^\s,;]+)(?:\s*,\s*)?)+/gi

export const REDACTED_SECRET = '<redacted>'

export function redactSecrets<T>(value: T): T {
  return redact(value, '', new WeakSet()) as T
}

function redact(value: unknown, key: string, seen: WeakSet<object>): unknown {
  if (!value || typeof value !== 'object') {
    if (typeof value !== 'string') return value
    if (SECRET_KEY_PATTERN.test(key)) return REDACTED_SECRET
    return redactSecretText(value)
  }
  if (seen.has(value)) return '[Circular]'
  seen.add(value)
  try {
    if (Array.isArray(value)) return value.map((item) => redact(item, '', seen))
    const out: Record<string, unknown> = {}
    for (const [childKey, childValue] of Object.entries(value)) {
      out[childKey] = SECRET_KEY_PATTERN.test(childKey)
        ? REDACTED_SECRET
        : redact(childValue, childKey, seen)
    }
    return out
  } finally {
    seen.delete(value)
  }
}

export function redactSecretText(value: string): string {
  return value
    .replace(DIGEST_AUTH_HEADER_PATTERN, (_match, key: string) => `${key}=${REDACTED_SECRET}`)
    .replace(SECRET_KV_PATTERN, (_match, key: string) => `${key}=${REDACTED_SECRET}`)
    .replace(STANDALONE_BEARER_PATTERN, () => `Bearer ${REDACTED_SECRET}`)
    .replace(STANDALONE_BASIC_PATTERN, (match, token: string) =>
      /[0-9+/=]/.test(token) || (/[a-z]/.test(token) && /[A-Z]/.test(token))
        ? `Basic ${REDACTED_SECRET}`
        : match
    )
    .replace(STANDALONE_DIGEST_PATTERN, () => `Digest ${REDACTED_SECRET}`)
}

/**
 * Scrub known raw secret values (e.g. provider tokens, MCP headers/env values)
 * longest-first so shorter substrings cannot leave fragments of longer secrets,
 * then apply pattern-based redaction for unknown credentials.
 */
export function redactKnownSecrets(value: string, knownSecrets: Iterable<string> = []): string {
  if (!value) return value
  const literals = [...new Set(
    Array.from(knownSecrets, (entry) => entry.trim()).filter((entry) => entry.length >= 8)
  )].sort((a, b) => b.length - a.length)
  let current = value
  for (const secret of literals) {
    if (current.includes(secret)) current = current.replaceAll(secret, REDACTED_SECRET)
  }
  return redactSecretText(current)
}
