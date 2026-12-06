import { expect, it } from 'vitest'
import { parseModelRequestTracePage } from './model-request-traces'

it('reads WebSocket and HTTP fallback attempts together with their measured payload sizes', () => {
  const base = {
    schemaVersion: 1, id: 'record', threadId: 'thread', turnId: 'turn', sequence: 1, provider: 'compat',
    model: 'model', endpointFormat: 'responses', attempt: 1, attemptReason: 'initial',
    status: 'completed', startedAt: '2026-01-01T00:00:00Z'
  }
  const transfer = { strategy: 'ws-delta', reason: 'append', fullBytes: 41000, sentBytes: 420, firstEventMs: 23 }
  const page = parseModelRequestTracePage({
    schemaVersion: 1, activeCount: 0, warnings: [],
    limits: { maxRequestBodyBytes: 4096, maxResponseBodyBytes: 4096, maxPageSize: 100 },
    records: [
      { ...base, transport: 'websocket', codexTransfer: transfer, request: {
        method: 'WS', url: 'wss://chatgpt.com/backend-api/codex/responses', urlRedacted: false,
        headers: { values: {}, redactedNames: [] },
        body: { text: '', capturedBytes: 0, originalBytes: 0, truncated: false }
      } },
      { ...base, id: 'retry', transport: 'http', attemptReason: 'request_fallback' },
      { ...base, id: 'legacy' }
    ]
  })
  expect(page.records[0].codexTransfer).toEqual(transfer)
  expect(page.records[1].attemptReason).toBe('request_fallback')
  expect(page.records[2].codexTransfer).toBeUndefined()
})
