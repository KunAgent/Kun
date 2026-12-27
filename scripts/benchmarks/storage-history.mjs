// Synthetic sources are siblings of the export, never part of it. The offline
// importer must not resolve or copy paths found in reference descriptors.
import assert from 'node:assert/strict'
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createHistoryReference, readHistoryPage } from '../../kun/src/history/codex-history.ts'
import { HistoryReferenceStore, historyKey } from '../../kun/src/history/history-reference-store.ts'
import { sameHistorySnapshot } from '../../kun/src/services/runtime-migration-history-references.ts'

export async function exportHistory(root, temp, timestamp) {
  const store = new HistoryReferenceStore(root)
  const marker = 'synthetic-external-reply-72138'
  const path = join(temp, 'rollout-test.jsonl')
  const records = [
    ['session_meta', { id: 'offline-codex', cwd: temp, timestamp }],
    ['event_msg', { type: 'task_started', turn_id: 'one' }],
    ['turn_context', { turn_id: 'one', cwd: temp }],
    ['response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: '你好' }] }],
    ['response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: marker }] }],
    ['event_msg', { type: 'task_complete', turn_id: 'one' }]
  ]
  await writeFile(path, records.map(([type, payload]) => JSON.stringify({ timestamp, type, payload }) + '\n').join(''))
  const codex = await store.put(await createHistoryReference(path))
  const otherPath = join(temp, 'export.json')
  const time = { created: Date.parse(timestamp), completed: Date.parse(timestamp) + 10 }
  const info = { id: 'ses_main', title: 'OpenCode', directory: temp, time: { created: time.created, updated: time.completed } }
  await writeFile(otherPath, JSON.stringify({ info, messages: [
    { info: { id: 'msg_01', role: 'user', time: { created: time.created } },
      parts: [{ id: 'prt_01', type: 'text', text: 'Hello' }] },
    { info: { id: 'msg_02', role: 'assistant', parentID: 'msg_01', time, finish: 'stop', path: { cwd: temp } },
      parts: [{ id: 'prt_02', type: 'text', text: marker }] }
  ] }))
  const opencode = await store.put(await createHistoryReference(otherPath, undefined, 'opencode', { sourceKind: 'export' }))
  const request = { title: 'Offline', workspace: temp, model: 'example', agentSurface: 'code', mode: 'agent' }
  await store.saveReservation('complete', { requestHash: historyKey('complete-input'), threadId: 'history',
    referenceId: codex.id, request, completed: true })
  await store.saveReservation('pending', { requestHash: historyKey('pending-input'), threadId: 'pending',
    referenceId: opencode.id, request, completed: false })
  await store.tombstoneReservation(historyKey('deleted'), { requestHash: historyKey('deleted-input'),
    threadId: 'deleted', referenceId: codex.id })
  const sources = [path, otherPath]
  for (const p of sources) await rename(p, `${p}.offline`)
  return { id: codex.id, async checkRestore(archive, dir) {
    const restored = new HistoryReferenceStore(dir)
    await mkdir(join(restored.directory, 'requests'), { recursive: true })
    const names = (await readdir(store.directory, { recursive: true })).filter(p => p.endsWith('.json'))
      .map(p => p.replaceAll('\\', '/')).sort()
    assert.equal(names.length, 5)
    assert.deepEqual(Object.keys(archive).sort(), names)
    for (const name of names) {
      assert.equal(archive[name], await readFile(join(store.directory, name), 'utf8'))
      assert(!archive[name].includes(marker))
      await writeFile(join(restored.directory, name), archive[name], { flag: 'wx' })
    }
    for (const key of ['complete', 'pending', 'deleted']) {
      assert.deepEqual(await restored.getReservation(key), await store.getReservation(key))
    }
    for (const p of sources) await rename(`${p}.offline`, p)
    for (const ref of [codex, opencode]) {
      const restoredRef = await restored.get(ref.id)
      assert(sameHistorySnapshot(ref, restoredRef))
      const page = await readHistoryPage(restoredRef, { threadId: 'history' })
      assert.equal(page.status, 'available')
      assert.equal(page.turns.length, 1)
      assert(JSON.stringify(page.turns).includes(marker))
    }
  } }
}
