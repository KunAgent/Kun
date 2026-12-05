const SECRET_KEY_PATTERN = /(api[-_]?key|authorization|bearer|client[-_]?secret|password|secret|token)/i
const SECRET_TEXT_PATTERNS = [
  /["']?\b(authorization|api[-_]?key|client[-_]?secret|password|token)["']?\s*[:=]\s*["']?((?:Bearer\s+)?(?!<redacted>)[^"'\s,;}]+)["']?/gi,
  /\bbearer\s+([^\s,;]+)/gi
]

export const REDACTED_SECRET = '<redacted>'

export function redactSecrets<T>(value: T): T {
  return redact(value) as T
}

function redact(value: unknown, key = ''): unknown {
  if (Array.isArray(value)) return value.map((item) => redact(item))
  if (!value || typeof value !== 'object') {
    if (typeof value !== 'string') return value
    if (SECRET_KEY_PATTERN.test(key)) return REDACTED_SECRET
    return redactSecretText(value)
  }
  const out: Record<string, unknown> = {}
  for (const [childKey, childValue] of Object.entries(value)) {
    out[childKey] = SECRET_KEY_PATTERN.test(childKey)
      ? REDACTED_SECRET
      : redact(childValue, childKey)
  }
  return out
}

export function redactSecretText(value: string): string {
  return SECRET_TEXT_PATTERNS.reduce((current, pattern) =>
    current.replace(pattern, (match, key) =>
      match.toLowerCase().startsWith('bearer ')
        ? `Bearer ${REDACTED_SECRET}`
        : `${key}=${REDACTED_SECRET}`
    ), value)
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
