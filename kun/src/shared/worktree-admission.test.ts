import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { checkWorktreeCapacity, readWorktreeLimits, worktreeLimitsPath } from './worktree-admission.js'

const volume = vi.hoisted(() => ({ bavail: 2 * 1024 ** 2, bsize: 1024 }))
vi.mock('node:fs', async original => ({ ...await original<typeof import('node:fs')>(), statfsSync: () => volume }))
const roots: string[] = []
afterEach(() => {
  volume.bavail = 2 * 1024 ** 2
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true })
})
function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'kun-limits-'))
  roots.push(dir)
  return join(dir, 'tasks')
}

it('checks disk space before the first checkout and accepts the exact reserve', () => {
  const root = setup()
  expect(() => checkWorktreeCapacity(root, [], 1)).not.toThrow()
  volume.bavail--
  expect(() => checkWorktreeCapacity(root, [], 1)).toThrow('2 GiB')
})

it('counts allocated plus pending worktrees once, preflights entire batches, and ignores unrelated paths', () => {
  const root = setup()
  mkdirSync(join(root, 'repo-12345678', 'tws_12345678'), { recursive: true })
  mkdirSync(join(root, 'repo-12345678', 'notes'))
  writeFileSync(worktreeLimitsPath(root), JSON.stringify({ maxWorktrees: 3, minFreeGiB: 1 }))
  const pending = ['tws_12345678', 'tws_abcdefgh']
  expect(() => checkWorktreeCapacity(root, pending, 1)).not.toThrow()
  expect(() => checkWorktreeCapacity(root, pending, 2)).toThrow('limit (3)')
})

it('does not silently disable a malformed or linked limit configuration', () => {
  const root = setup()
  mkdirSync(root)
  const target = join(root, 'settings')
  writeFileSync(target, '{"maxWorktrees":3,"minFreeGiB":1}')
  symlinkSync(target, worktreeLimitsPath(root))
  expect(() => readWorktreeLimits(root)).toThrow('Invalid')
})
