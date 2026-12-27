import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import type { CoreMemoryDiagnosticsJson } from '../agent/kun-contract'
import en from '../locales/en/settings/mcp-migration.json'
import zh from '../locales/zh/settings/mcp-migration.json'
import { MemoryDiagnosticsPanel } from './settings-section-memory-diagnostics'

const sample: NonNullable<CoreMemoryDiagnosticsJson['lastRetrieval']> = {
  timestamp: '2026-01-01T00:00:00Z', mode: 'sqlite-fts5', queryTokenCount: 4, queryTokensTruncated: false,
  candidateCount: 4, filtered: { scope: 0, lifecycle: 0, irrelevant: 0, duplicate: 1, conflicting: 2 },
  rankings: [{ memoryId: 'visible', selected: true, channel: 'fts5', features: {
    lexical: 0, concept: 0.74, freshness: 1, scopeAffinity: 1, typeAffinity: 0, confidence: 0.9,
    importance: 0.8, finalScore: 0.65
  } }],
  selectedIds: ['visible'], excludedByPromptBudget: [], truncatedIds: [], selectedCharacters: 99,
  recordLimit: 5, promptCharacterBudget: 2048, rankingWeights: {}
}

it.each([zh, en])('renders withheld counts and the separate concept score without requiring them in old diagnostics', labels => {
  const render = (lastRetrieval: typeof sample) => renderToStaticMarkup(createElement(MemoryDiagnosticsPanel, {
    diagnostics: { enabled: true, activeCount: 4, tombstoneCount: 0, rootDir: '/test', lastRetrieval },
    fallbackRecordCount: 0,
    t: (key, args) => ((labels as Record<string, string>)[key] ?? key).replace('{{count}}', String(args?.count))
  }))
  const current = render(sample)
  expect(current).toContain(labels.memoryConflictOmitted.replace('{{count}}', '2'))
  expect(current).toContain(labels.memoryDuplicateOmitted.replace('{{count}}', '1'))
  expect(current).toContain(`${labels.memoryConceptMatch} 0.74`)
  const old = render({ ...sample, filtered: { scope: 0, lifecycle: 0, irrelevant: 0 }, rankings: [] })
  expect(old).not.toContain(labels.memoryConceptMatch)
  expect(old).not.toContain('undefined')
})
