import { describe, expect, it } from 'vitest'
import {
  buildFastContextBatchesFromSteps,
  formatBytes,
  parseFastContextLiveMetadata,
  parseFastContextOutput
} from './fast-context-view-model'

describe('parseFastContextOutput', () => {
  it('parses flat version "1" payloads, merges and deduplicates path ranges, and flags duplicate filenames', () => {
    const parsed = parseFastContextOutput({
      detail: JSON.stringify({
        version: '1',
        query: 'Locate retry policy',
        summary: 'Found retry config in both layers.',
        evidence: [
          {
            id: 'ev_1',
            path: './src/renderer/config/index.ts',
            ranges: [[12, 15], [10, 11]],
            reason: 'Renderer defaults',
            snippet: 'export const RETRIES = 3'
          },
          {
            path: 'src\\renderer\\config\\index.ts',
            startLine: 10,
            endLine: 15,
            reason: 'Duplicate entry'
          },
          {
            id: 'ev_2',
            path: 'kun/src/config/index.ts',
            line: 8,
            excerpt: 'const maxRetries = 3'
          }
        ]
      })
    })
    expect(parsed.kind).toBe('structured')
    expect(parsed.quality).toBe('complete')
    expect(parsed.droppedCount).toBe(0)
    expect(parsed.evidenceCount).toBe(2)
    expect(parsed.evidence[0]).toMatchObject({
      id: 'ev_1',
      fileName: 'index.ts',
      parentHint: 'config',
      ranges: [[10, 15]],
      rangesLabel: '10-15',
      reason: 'Renderer defaults',
      excerpt: 'export const RETRIES = 3'
    })
    expect(parsed.duplicateFileNames.has('index.ts')).toBe(true)
  })

  it('downgrades quality to partial when invalid evidence entries are dropped, truncated, or missing items exist', () => {
    const parsed = parseFastContextOutput({
      detail: JSON.stringify({
        version: '1',
        coverage: { truncated: true },
        missing: ['Runtime worker config', 'Runtime worker config'],
        error: 'One glob timed out.',
        evidence: [
          { path: 'src/valid.ts', startLine: 4, endLine: 9 },
          { path: '', startLine: 1, endLine: 2 },
          { path: 'src/bad-range.ts', ranges: [[10, 5]] },
          'not-an-object'
        ]
      })
    })
    expect(parsed.kind).toBe('structured')
    expect(parsed.quality).toBe('partial')
    expect(parsed.evidenceCount).toBe(1)
    expect(parsed.droppedCount).toBe(3)
    expect(parsed.truncated).toBe(true)
    expect(parsed.missing).toEqual(['Runtime worker config'])
    expect(parsed.error).toBe('One glob timed out.')
  })

  it('keeps legacy summary-only payloads structured-free without triggering fallback error', () => {
    const parsed = parseFastContextOutput({
      detail: JSON.stringify({ childId: 'child_1', status: 'completed', summary: 'All callers updated.' })
    })
    expect(parsed.kind).toBe('summary-only')
    expect(parsed.quality).toBe('complete')
    expect(parsed.summary).toBe('All callers updated.')
  })

  it('falls back with raw text on malformed JSON or unsupported schema version', () => {
    const malformed = parseFastContextOutput({ detail: '{broken json' })
    expect(malformed.kind).toBe('fallback')
    expect(malformed.rawFallback).toBe('{broken json')

    const unsupported = parseFastContextOutput({ detail: JSON.stringify({ version: '2', items: [1, 2] }) })
    expect(unsupported.kind).toBe('fallback')
    expect(unsupported.rawFallback).toContain('"version":"2"')
  })
})

describe('parseFastContextLiveMetadata and batch helpers', () => {
  it('defensively parses metadata.batch and metadata.metrics.summary while dropping invalid ops', () => {
    const parsed = parseFastContextLiveMetadata({
      metadata: {
        batch: {
          round: 2,
          ops: [
            { id: 'op_1', kind: 'grep', target: 'retryPolicy', scope: 'src/agent', include: '*.ts', status: 'done', hits: 7, evidenceId: 'ev_3', durationMs: 220 },
            { id: 'op_2', kind: 'read', target: 'src/agent/retry.ts', status: 'running' },
            { id: 'op_bad', kind: 'grep', status: 'running' }
          ]
        },
        metrics: {
          summary: {
            bytesScanned: 24_576,
            elapsedMs: 1400,
            totalOps: 4
          }
        }
      }
    }, true)
    expect(parsed?.batches).toHaveLength(1)
    expect(parsed?.batches[0]).toMatchObject({ round: 2, state: 'running' })
    expect(parsed?.batches[0]?.ops).toHaveLength(2)
    expect(parsed?.batches[0]?.ops[0]).toMatchObject({
      kind: 'grep',
      target: 'retryPolicy',
      scope: 'src/agent',
      include: '*.ts',
      matchCount: 7,
      evidenceId: 'ev_3',
      durationMs: 220
    })
    expect(parsed?.metrics).toEqual({
      totalOps: 4,
      completedOps: 1,
      bytesScanned: 24_576,
      elapsedMs: 1400
    })
    expect(parseFastContextLiveMetadata({ metadata: { batch: { ops: [] } } }, true)).toBeUndefined()
  })

  it('groups polled steps into rounds and marks leftover active steps unknown once settled', () => {
    const data = buildFastContextBatchesFromSteps([
      { id: '1', tool: 'grep', status: 'done', round: 1, pattern: 'foo', path: 'src', bytesScanned: 1024, matchCount: 3, taskIndexes: [0] },
      { id: '2', tool: 'read', status: 'running', round: 2, path: 'src/a.ts', taskIndexes: [0] }
    ], false)
    expect(data.batches.map((batch) => batch.round)).toEqual([1, 2])
    expect(data.batches[1]?.ops[0]?.status).toBe('unknown')
    expect(data.metrics.bytesScanned).toBe(1024)
    expect(formatBytes(1536)).toBe('1.5 KB')
  })
})
