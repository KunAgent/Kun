#!/usr/bin/env node
/**
 * Offline paired replay of two buildFastContextEvidencePack implementations.
 * Pass two JS module paths; pipe one Fast Context child messages.jsonl path per
 * line on stdin. Only aggregate metrics are printed. Select child threads of
 * ONE workspace, with a fixed cutoff, from the read-only history index, e.g.:
 *   SELECT messages_path FROM threads WHERE workspace = :workspace AND
 *   title = 'Child agent: Fast Context retrieval' AND created_at < :cutoff
 *   ORDER BY created_at DESC, id DESC LIMIT 200;
 * Bundle each revision of kun/src/delegation/fast-context-evidence.ts using
 * esbuild --bundle --platform=node --format=esm --outfile=/tmp/<rev>.mjs.
 * No model, search tools, database writes or network access are required.
 */
import { readFileSync } from 'node:fs'
import { performance } from 'node:perf_hooks'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const modules = process.argv.slice(2)
if (modules.length !== 2) throw new Error('Usage: node fast-context-evidence-replay.mjs BEFORE.mjs AFTER.mjs < log-paths.txt')
const builders = await Promise.all(modules.map(async (path) => (await import(pathToFileURL(resolve(path)).href)).buildFastContextEvidencePack))
const paths = [...new Set(readFileSync(0, 'utf8').split(/\r?\n/).filter(Boolean))]
const inputs = []
const conclusions = []
const skipped = { multiTurnOrMissingPrompt: 0, invalidTasks: 0 }
for (const path of paths) {
  // messages.jsonl is an append-only log: the last revision wins, but the
  // insertion order of each item is its original position in the turn.
  const rows = readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line))
  const items = [...new Map(rows.map((item) => [item.id, item])).values()]
  const prompts = items.filter((item) => item.kind === 'user_message')
  if (prompts.length !== 1) { skipped.multiTurnOrMissingPrompt++; continue }
  const { text, turnId } = prompts[0]
  const headings = [...text.matchAll(/^Task (\d+): ([^\n]+)\n/gm)]
  const tasks = headings.map((match, i) => ({ title: match[2].trim(), query: text.slice(match.index + match[0].length, headings[i + 1]?.index ?? text.length).trim() }))
  if (!tasks.length || tasks.length > 4 || tasks.some((task, i) => !task.query || Number(headings[i][1]) !== i + 1)) { skipped.invalidTasks++; continue }
  // Isolate source-derived evidence. Omit synthesis and failure text in both
  // arms; serialized bytes below are NOT the full parent tool response.
  inputs.push({ tasks, turnId, items: items.filter((item) => item.kind === 'tool_call' || item.kind === 'tool_result') })
  const summary = items.findLast((item) => item.turnId === turnId && item.kind === 'assistant_text')?.text
  // Use one parser for both arms and the same bounded conclusion the parent
  // can see. A literal path mention is a consistency proxy, not ground truth.
  conclusions.push(builders[0]({ tasks, turnId, items: [], summary }).tasks.map((task) => task.conclusion ?? ''))
}
if (!inputs.length) throw new Error('No replayable single-turn Fast Context child logs')

function metrics(packs) {
  const tasks = packs.flatMap((pack) => pack.tasks)
  return {
    tasks: tasks.length, coveredTasks: tasks.filter((task) => task.evidence.length).length,
    fullyCoveredRuns: packs.filter((pack) => pack.tasks.every((task) => task.evidence.length)).length,
    tasksWithMentionedEvidencePath: packs.reduce((sum, pack, run) => sum + pack.tasks.filter((task, i) =>
      task.evidence.some(({ path }) => conclusions[run][i].includes(path))).length, 0),
    entries: tasks.reduce((sum, task) => sum + task.evidence.length, 0),
    meanPackBytesWithoutSummary: Math.round(packs.reduce((sum, pack) => sum + Buffer.byteLength(JSON.stringify(pack)), 0) / packs.length)
  }
}
const packs = builders.map((build) => inputs.map(build))
let gained = 0, lost = 0
packs[0].forEach((pack, run) => pack.tasks.forEach((task, i) => {
  const before = task.evidence.length, after = packs[1][run].tasks[i].evidence.length
  if (!before && after) gained++
  if (before && !after) lost++
}))
const times = [[], []]
// Time construction only, not parsing, serialization, or model inference.
// Warm both variants, then alternate which runs first to reduce order bias.
for (let round = 0; round < 14; round++) {
  for (const arm of (round % 2 ? [1, 0] : [0, 1])) {
    const start = performance.now()
    for (const input of inputs) builders[arm](input)
    if (round >= 3) times[arm].push(performance.now() - start)
  }
}
const results = packs.map((arm, i) => ({ ...metrics(arm), medianBatchMs: Number(times[i].sort((a, b) => a - b)[5].toFixed(2)) }))
console.log(JSON.stringify({ selected: paths.length, runs: inputs.length, skipped, tasksWithConclusion: conclusions.flat().filter(Boolean).length, before: results[0], after: results[1], gained, lost }, null, 2))
