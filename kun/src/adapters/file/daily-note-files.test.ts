import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { DailyNoteFiles, dailyNoteRevision } from './daily-note-files.js'

let dir: string
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'note-edit-recovery-')) })
afterEach(async () => { await rm(dir, { force: true, recursive: true }) })

const from = '2026-12-01', to = '2026-12-11', task = '- [ ] 回访'
const request = { id: '1'.repeat(64), fingerprint: '2'.repeat(64) }
const result = { movedCount: 1 }

async function interruptedEdit(destination: string) {
  const changes = [
    { day: to, before: dailyNoteRevision(to, ''), markdown: task },
    { day: from, before: dailyNoteRevision(from, task), markdown: '' }
  ]
  await writeFile(join(dir, from + '.md'), task)
  await writeFile(join(dir, to + '.md'), destination)
  await writeFile(join(dir, '.daily-notes-edit.json'), JSON.stringify({ ...request, changes, result }))
  return new DailyNoteFiles(dir)
}

it('finishes source cleanup and replays the receipt after a crash following the destination write', async () => {
  const files = await interruptedEdit(task)
  expect((await files.read(from)).markdown).toBe('')
  await expect(files.edit(request, [from, to], () => { throw Error('should only replay') })).resolves.toEqual(result)
  expect(await files.readMarkdown(to)).toBe(task)
  expect(await files.readMarkdown(from)).toBe('')
})

it('preserves a later external destination edit, its source and the interrupted transfer plan', async () => {
  const external = '人工编辑'
  const files = await interruptedEdit(external)
  await expect(files.edit(request, [from, to], () => result)).rejects.toThrow(/changed/)
  expect(await files.readMarkdown(from)).toBe(task)
  expect(await files.readMarkdown(to)).toBe(external)
  expect(await readFile(join(dir, '.agent-edits', request.id + '.json.conflict'), 'utf8')).toContain(task)
  await expect(files.edit(request, [from, to], () => result)).rejects.toThrow(/conflict/)
})

it('keeps edits made after the durable receipt even if the journal cleanup was interrupted', async () => {
  const files = await interruptedEdit('')
  await mkdir(join(dir, '.agent-edits'))
  await writeFile(join(dir, '.agent-edits', request.id + '.json'), JSON.stringify({ ...request, result }))
  await files.mutate(async () => {})
  expect(await files.readMarkdown(to)).toBe('')
  expect(await files.readMarkdown(from)).toBe(task)
})
