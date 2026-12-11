import { describe, expect, it } from 'vitest'
import { REDACTED_SECRET, redactSecretText, redactSecrets } from './secret-redaction.js'

describe('secret-redaction', () => {
  it('redacts underscore/hyphen compound keys, cookie, and passphrase in free text without touching token counts', () => {
    const input = [
      'access_token=tok_123',
      'refresh-token: ref_456',
      'OPENAI_API_KEY=sk-proj-abc',
      'db_password=hunter2',
      'webhook_secret=whsec_999',
      'cookie: sid=abc123',
      'Set-Cookie: sess=xyz',
      'passphrase=correct-horse',
      'prompt_tokens=100'
    ].join(' ')

    const redacted = redactSecretText(input)
    expect(redacted).toContain(`access_token=${REDACTED_SECRET}`)
    expect(redacted).toContain(`refresh-token=${REDACTED_SECRET}`)
    expect(redacted).toContain(`OPENAI_API_KEY=${REDACTED_SECRET}`)
    expect(redacted).toContain(`db_password=${REDACTED_SECRET}`)
    expect(redacted).toContain(`webhook_secret=${REDACTED_SECRET}`)
    expect(redacted).toContain(`cookie=${REDACTED_SECRET}`)
    expect(redacted).toContain(`Set-Cookie=${REDACTED_SECRET}`)
    expect(redacted).toContain(`passphrase=${REDACTED_SECRET}`)
    expect(redacted).toContain('prompt_tokens=100')
    for (const secret of ['tok_123', 'ref_456', 'sk-proj-abc', 'hunter2', 'whsec_999', 'abc123', 'sess=xyz', 'correct-horse']) {
      expect(redacted).not.toContain(secret)
    }
  })

  it('redacts Bearer, Basic, Token, and Digest authorization values', () => {
    expect(redactSecretText('Authorization: Bearer tok_secret')).toBe(`Authorization=${REDACTED_SECRET}`)
    expect(redactSecretText('Authorization: Basic dXNlcjpwYXNz')).toBe(`Authorization=${REDACTED_SECRET}`)
    expect(redactSecretText('Authorization: Token ghp_secret123')).toBe(`Authorization=${REDACTED_SECRET}`)
    expect(
      redactSecretText('Authorization: Digest username="Mufasa", realm="test", response="deadbeef"')
    ).toBe(`Authorization=${REDACTED_SECRET}`)
    expect(redactSecretText('Basic dXNlcjpwYXNz')).toBe(`Basic ${REDACTED_SECRET}`)
    expect(redactSecretText('basic authentication failed')).toBe('basic authentication failed')
  })

  it('redacts cookie/passphrase object keys and guards against cyclic object graphs', () => {
    const shared = { label: 'ok' }
    const cyclic: Record<string, unknown> = {
      cookie: 'sid=secret',
      ssh_passphrase: 'my-passphrase',
      first: shared,
      second: shared
    }
    cyclic.self = cyclic

    const redacted = redactSecrets(cyclic)
    expect(redacted.cookie).toBe(REDACTED_SECRET)
    expect(redacted.ssh_passphrase).toBe(REDACTED_SECRET)
    expect(redacted.first).toEqual({ label: 'ok' })
    expect(redacted.second).toEqual({ label: 'ok' })
    expect(redacted.self).toBe('[Circular]')
  })
})
