import { describe, expect, it, vi } from 'vitest'
import { devServerHintUrl } from './settings-store'

describe('development renderer URL boundary', () => {
  it('ignores renderer URL injection in packaged applications', () => {
    vi.stubEnv('ELECTRON_RENDERER_URL', 'https://attacker.example/')
    try {
      expect(devServerHintUrl(true)).toBeUndefined()
      expect(devServerHintUrl(false)).toBe('https://attacker.example/')
    } finally {
      vi.unstubAllEnvs()
    }
  })
})
