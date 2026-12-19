import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  SkillRootPermissionError,
  formatSkillRootWriteError,
  isSkillRootPermissionError,
  isSkillRootWritable,
  wrapSkillRootWriteError
} from './skill-root-access'

const canEnforcePosixReadOnly = process.platform !== 'win32' && typeof process.getuid === 'function' && process.getuid() !== 0

describe('skill-root-access', () => {
  let tempRoot = ''
  const restoreModes: string[] = []

  beforeEach(async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'kun-skill-access-'))
  })

  afterEach(async () => {
    while (restoreModes.length > 0) {
      const target = restoreModes.pop()!
      await chmod(target, 0o755).catch(() => undefined)
    }
    await rm(tempRoot, { recursive: true, force: true })
  })

  it('reports writable existing directories and non-existent children under a writable ancestor', async () => {
    expect(await isSkillRootWritable(tempRoot)).toBe(true)
    expect(await isSkillRootWritable(join(tempRoot, '.kun', 'skills'))).toBe(true)
    expect(await isSkillRootWritable('')).toBe(false)
  })

  it('reports non-directory files and broken symlinks as not writable', async () => {
    const filePath = join(tempRoot, 'not-a-dir')
    await writeFile(filePath, 'plain file', 'utf8')
    expect(await isSkillRootWritable(filePath)).toBe(false)
    expect(await isSkillRootWritable(join(filePath, 'skills'))).toBe(false)

    const danglingLink = join(tempRoot, 'dangling-skills')
    try {
      await symlink(join(tempRoot, 'missing-target'), danglingLink, 'dir')
    } catch {
      return
    }
    expect(await isSkillRootWritable(danglingLink)).toBe(false)
    expect(await isSkillRootWritable(join(danglingLink, 'nested'))).toBe(false)
  })

  it.skipIf(!canEnforcePosixReadOnly)('detects read-only directories and non-existent children beneath read-only ancestors', async () => {
    const readOnlyDir = join(tempRoot, 'readonly-root')
    await mkdir(readOnlyDir, { recursive: true })
    await chmod(readOnlyDir, 0o555)
    restoreModes.push(readOnlyDir)

    expect(await isSkillRootWritable(readOnlyDir)).toBe(false)
    expect(await isSkillRootWritable(join(readOnlyDir, 'skills'))).toBe(false)
    expect(await isSkillRootWritable(join(readOnlyDir, 'deep', 'nested', 'skills'))).toBe(false)
  })

  it('normalizes permission errors without leaking internal staging paths', () => {
    const eacces = Object.assign(
      new Error("EACCES: permission denied, mkdir '/Users/demo/.agents/skills/.kun-curated-staging'"),
      { code: 'EACCES' }
    )
    expect(isSkillRootPermissionError(eacces)).toBe(true)

    const wrapped = wrapSkillRootWriteError('/Users/demo/.agents/skills', eacces)
    expect(wrapped).toBeInstanceOf(SkillRootPermissionError)
    expect(isSkillRootPermissionError(wrapped)).toBe(true)
    expect((wrapped as Error).message).toContain('/Users/demo/.agents/skills')
    expect((wrapped as Error).message).toContain('~/.kun/skills')
    expect((wrapped as Error).message).not.toContain('.kun-curated-staging')

    const nonPerm = Object.assign(new Error('Disk full'), { code: 'ENOSPC' })
    expect(isSkillRootPermissionError(nonPerm)).toBe(false)
    expect(wrapSkillRootWriteError('/Users/demo/.agents/skills', nonPerm)).toBe(nonPerm)
    expect(formatSkillRootWriteError('/Users/demo/.agents/skills', nonPerm)).toBe('Disk full')
  })
})
