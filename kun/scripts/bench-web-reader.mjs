// Offline comparison with Mozilla Readability's test/test-pages fixtures. No requests,
// script execution or transfer of page contents. Build kun/dist before running.
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { parse } from 'parse5'
import { readWebDocument } from '../dist/adapters/tool/web-reader.js'

const root = process.argv[2]
if (!root) throw new Error('Usage: node scripts/bench-web-reader.mjs <readability/test/test-pages>')
// Optional benchmark-only tokenizer, not a dependency of Kun. Resolve it from
// the caller's installation (including NODE_PATH for a disposable install).
const tokenize = process.argv.includes('--tokens')
  ? createRequire(import.meta.url)('gpt-tokenizer/encoding/o200k_base').encode
  : undefined
const maxBytes = 1_000_000
const rows = []
const ignored = new Set(['style', 'script', 'noscript', 'svg', 'template', 'head'])
function visible(node) {
  if (ignored.has(node.tagName)) return ''
  if (node.nodeName === '#text') return node.value
  return (node.childNodes ?? []).map(visible).join(' ')
}

// A lexical overlap proxy, not a semantic quality score. Count repetitions; split
// Han characters individually, so an entire Chinese sentence isn't one word.
function words(s) {
  return s.normalize('NFKC').toLowerCase().match(/\p{Script=Han}|(?:(?!\p{Script=Han})[\p{L}\p{N}])+/gu) ?? []
}
function overlap(reference, text) {
  const found = new Map()
  for (const word of words(text)) found.set(word, (found.get(word) ?? 0) + 1)
  let count = 0
  for (const word of reference) {
    const n = found.get(word)
    if (n) { count++; found.set(word, n - 1) }
  }
  return reference.length ? count / reference.length : null
}
const names = (await readdir(root, { withFileTypes: true })).filter(item => item.isDirectory()).map(item => item.name).sort()
for (const name of names) {
  const file = nameInDir => join(root, name, nameInDir)
  const original = await readFile(file('source.html'))
  const raw = original.subarray(0, maxBytes).toString('utf8')
  const input = { url: 'https://example.org/', contentType: 'text/html', truncated: original.length > maxBytes, maxBytes }
  const start = performance.now()
  const auto = await readWebDocument(raw, input)
  const elapsed = performance.now() - start
  const full = await readWebDocument(raw, { ...input, mode: 'full' })
  const reference = words(visible(parse(await readFile(file('expected.html'), 'utf8'))))
  const meta = JSON.parse(await readFile(file('expected-metadata.json'), 'utf8'))
  rows.push({ name, elapsed, truncated: input.truncated, readerable: meta.readerable, extractor: auto.reading.extractor,
    reason: auto.reading.reason, auto: auto.text.length, full: full.text.length,
    autoTokens: tokenize?.(auto.text).length, fullTokens: tokenize?.(full.text).length,
    recall: overlap(reference, auto.text), fullRecall: overlap(reference, full.text) })
}
if (!rows.length) throw new Error('No test pages found')
const sum = key => rows.reduce((n, row) => n + row[key], 0)
const timings = rows.map(r => r.elapsed).sort((a, b) => a - b)
const complete = rows.filter(r => !r.truncated && r.recall !== null)
const model = rows.filter(r => r.extractor === 'webxtract')
const mean = key => complete.length ? Number((complete.reduce((sum, r) => sum + r[key], 0) / complete.length).toFixed(4)) : null
const summary = {
  pages: rows.length, model: model.length, fallback: rows.length - model.length, truncated: rows.filter(r => r.truncated).length,
  empty: rows.filter(r => !r.auto).length, failed: rows.filter(r => r.reason === 'extract-failed').length,
  nonReaderable: rows.filter(r => r.readerable === false).length, nonReaderableUsingModel: model.filter(r => r.readerable === false).length,
  autoChars: sum('auto'), fullChars: sum('full'), comparisonPages: complete.length,
  ...(tokenize ? { encoding: 'o200k_base', autoTokens: sum('autoTokens'), fullTokens: sum('fullTokens') } : {}),
  meanWordRecall: mean('recall'), meanFullWordRecall: mean('fullRecall'),
  lowerRecall: complete.filter(r => r.fullRecall - r.recall > 0.1).map(r => r.name),
  medianMs: Math.round(timings[Math.floor(rows.length / 2)]), p95Ms: Math.round(timings[Math.ceil(rows.length * .95) - 1]),
  processPeakRssMiB: Math.round(process.resourceUsage().maxRSS / 1024)
}
console.log(JSON.stringify(process.argv.includes('--details') ? { summary, rows } : summary, null, 2))
if (summary.failed || summary.empty || !summary.model) process.exitCode = 1
