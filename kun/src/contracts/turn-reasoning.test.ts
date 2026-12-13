import { expect, it } from 'vitest'
import { StartTurnRequest } from './turns.js'
import { unsupportedKunTurnIntent } from '../harness/kun-turn-intent.js'

it.each([
  ['codex', 'ultra', 'claude-code'],
  ['claude-code', 'ultracode', 'codex']
])('preserves the native %s selection on a turn and rejects incompatible explicit routes', (harnessId, reasoningEffort, otherHarness) => {
  const request = { harnessId, reasoningEffort, prompt: 'Hello', credentialMode: 'native-login' }
  expect(StartTurnRequest.parse(request).reasoningEffort).toBe(reasoningEffort)
  expect(StartTurnRequest.safeParse({ ...request, harnessId: otherHarness }).success).toBe(false)
  expect(StartTurnRequest.safeParse({ ...request, credentialMode: 'kun-gateway' }).success).toBe(false)
})

it('accepts Kun Ultra on Kun and rejects it on an explicitly selected or inherited external agent', () => {
  const request = { prompt: 'Compare the alternatives', reasoningEffort: 'kun-ultra' as const }
  expect(StartTurnRequest.parse({ ...request, harnessId: 'kun', credentialMode: 'provider' })).toMatchObject(request)
  expect(StartTurnRequest.parse(request)).toMatchObject(request)
  for (const id of ['codex', 'claude-code', 'opencode']) {
    expect(StartTurnRequest.safeParse({ ...request, harnessId: id }).success).toBe(false)
    expect(unsupportedKunTurnIntent(id, request)).toMatch(/Kun Ultra/)
  }
})
