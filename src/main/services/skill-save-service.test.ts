import { chmod, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { saveGuiSkillPackage } from './skill-save-service'
import { SkillRootPermissionError } from './skill-root-access'

const canEnforcePosixReadOnly = process.platform !== 'win32' && typeof process.getuid === 'function' && process.getuid() !== 0

describe('saveGuiSkillPackage', () => {
  let tempRoot = ''

  beforeEach(async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'skill-save-'))
  })

  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true })
  })

  it('never replaces an existing skill in create-only mode', async () => {
    const input = { rootPath: tempRoot, skillName: 'review', content: 'original', createOnly: true }
    const { path } = await saveGuiSkillPackage(input)
    await expect(saveGuiSkillPackage({ ...input, content: 'new' })).rejects.toThrow()
    expect(await readFile(path, 'utf8')).toBe('original')
  })

  it('writes a legacy skill entry when no manifest is provided', async () => {
    const result = await saveGuiSkillPackage({
      rootPath: tempRoot,
      skillName: 'review',
      content: '# Review\n'
    })

    expect(result.path).toBe(join(tempRoot, 'review', 'SKILL.md'))
    await expect(readFile(result.path, 'utf8')).resolves.toBe('# Review\n')
  })

  it('writes skill.json alongside SKILL.md for modern imported skills', async () => {
    const result = await saveGuiSkillPackage({
      rootPath: tempRoot,
      skillName: 'debug',
      content: '# Debug\n',
      manifestContent: JSON.stringify({ name: 'Debug', entry: 'SKILL.md' }, null, 2)
    })

    await expect(readFile(result.path, 'utf8')).resolves.toBe('# Debug\n')
    await expect(readFile(join(tempRoot, 'debug', 'skill.json'), 'utf8')).resolves.toContain('"name": "Debug"')
  })

  it('rejects path separators in the requested skill name', async () => {
    await mkdir(join(tempRoot, 'skills'), { recursive: true })
    await expect(saveGuiSkillPackage({
      rootPath: tempRoot,
      skillName: '../escape',
      content: '# Nope\n'
    })).rejects.toThrow('Skill name cannot contain path separators.')
  })

  it.skipIf(!canEnforcePosixReadOnly)('wraps permission errors when the destination skill directory is read-only', async () => {
    const readOnlyRoot = join(tempRoot, 'readonly')
    await mkdir(readOnlyRoot, { recursive: true })
    await chmod(readOnlyRoot, 0o555)
    try {
      await expect(saveGuiSkillPackage({
        rootPath: readOnlyRoot,
        skillName: 'review',
        content: '# Review\n'
      })).rejects.toBeInstanceOf(SkillRootPermissionError)
    } finally {
      await chmod(readOnlyRoot, 0o755).catch(() => undefined)
    }
  })
})
