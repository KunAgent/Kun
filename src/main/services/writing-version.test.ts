import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { chmod, readFile, rm, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { addBareRemote, cleanupTestRepositories, createTestRepository, gitAvailable, isolateGitConfig } from './git-test-repository'
import { writingVersion } from './writing-version'
import { writingVersionSchema } from '../ipc/app-ipc-schemas/git-commit'

async function reviewed(workspaceRoot: string, paths: string[]) {
  const result = await writingVersion({ workspaceRoot, paths, action: 'review' })
  if (!result.ok || result.type !== 'review') throw new Error(JSON.stringify(result))
  return { diff: result.diff, request: { workspaceRoot, paths, stamp: result.stamp, action: 'commit' as const, message: 'Revise chapter' } }
}

describe.skipIf(!gitAvailable())('Work: explicit writing versions in temporary repositories', () => {
  beforeAll(isolateGitConfig)
  afterEach(cleanupTestRepositories)

  it('preserves unselected changes and reviews literal names, including pictures and deletions', async () => {
    const repo = await createTestRepository()
    const file = 'book/[1] 章节.md'
    const image = 'images/photo.png'
    await repo.write(file, '# first\n')
    await repo.write('book/1 章节.md', 'other')
    await repo.write(image, 'img\0data')
    await repo.write('src/app.ts', 'private')
    await rm(join(repo.root, 'README.md'))
    const before = repo.git('status', '--short')
    const { request, diff } = await reviewed(repo.root, [file, image, 'README.md'])
    expect(diff).toContain('+# first')
    expect(diff).not.toContain('private')
    expect(repo.git('status', '--short')).toBe(before)
    expect(await writingVersion(request)).toMatchObject({ ok: true, type: 'done' })
    expect(repo.git('show', '--name-only', '--format=', '-z', 'HEAD').split('\0').filter(Boolean).sort()).toEqual(request.paths.sort())
    expect(repo.git('diff', '--cached')).toBe('')
    expect(repo.git('diff')).toContain('private')
    expect(repo.git('status', '--short', '-z').split('\0')).toContain('?? book/1 章节.md')
  })

  it('refuses pre-staged content even outside a selected subfolder, both at review and commit', async () => {
    const repo = await createTestRepository()
    await repo.write('a/b.md', 'new')
    const workspaceRoot = join(repo.root, 'a')
    const { request } = await reviewed(workspaceRoot, ['a/b.md'])
    await repo.write('src/app.ts', 'unrelated')
    repo.git('add', 'src/app.ts')
    const before = repo.git('diff', '--cached')
    expect(await writingVersion(request)).toMatchObject({ ok: false })
    expect(await writingVersion({ workspaceRoot, action: 'review', paths: request.paths })).toMatchObject({ ok: false })
    expect(repo.git('diff', '--cached')).toBe(before)
    expect(repo.git('rev-parse', 'HEAD').trim()).toBe(request.stamp.head)
    expect(await writingVersion({ workspaceRoot, action: 'history', path: 'README.md' })).toMatchObject({ ok: false })
  })

  it('refuses changed files, branch switches, conflict markers, invalid paths and symlink targets', async () => {
    const repo = await createTestRepository()
    const workspaceRoot = repo.root
    const path = 'README.md'
    await repo.write(path, 'draft A')
    const { request } = await reviewed(workspaceRoot, [path])
    await repo.write(path, 'draft B')
    expect(await writingVersion(request)).toMatchObject({ ok: false })
    await repo.write(path, 'draft A')
    repo.git('checkout', '-b', 'another')
    expect(await writingVersion(request)).toMatchObject({ ok: false })
    await repo.write(path, '<<<<<<< HEAD\na\n=======\nb\n>>>>>>> other\n')
    for (const name of [path, '../README.md', ':(glob)*.md', '.kun/secret.md', 'src/app.ts']) {
      expect(await writingVersion({ workspaceRoot, action: 'review', paths: [name] })).toMatchObject({ ok: false })
    }
    if (process.platform !== 'win32') {
      await symlink('README.md', join(workspaceRoot, 'alias.md'))
      expect(await writingVersion({ workspaceRoot, action: 'review', paths: ['alias.md'] })).toMatchObject({ ok: false })
    }
    expect(repo.git('diff', '--cached')).toBe('')
  })

  it('supports the first commit, per-file history and read-only historical contents', async () => {
    const repo = await createTestRepository({ commit: false })
    const workspaceRoot = repo.root
    const path = 'start.md'
    await repo.write(path, 'intro\n')
    const { request } = await reviewed(workspaceRoot, [path])
    expect(await writingVersion(request)).toMatchObject({ ok: true, type: 'done' })
    const sha = repo.git('rev-parse', 'HEAD').trim()
    await repo.write(path, 'current\n')
    expect(await writingVersion({ workspaceRoot, path, action: 'history' })).toMatchObject({ ok: true, entries: [{ sha }] })
    expect(await writingVersion({ workspaceRoot, path, action: 'show', sha })).toMatchObject({ ok: true, content: 'intro\n' })
    expect(await readFile(join(workspaceRoot, path), 'utf8')).toBe('current\n')
    expect(writingVersionSchema.safeParse({ workspaceRoot, path, action: 'show', sha: '--help' }).success).toBe(false)
    expect(writingVersionSchema.safeParse({ ...request, paths: [] }).success).toBe(false)
  })

  it.skipIf(process.platform === 'win32')('does not run or bypass a hook that could add unselected files', async () => {
    const repo = await createTestRepository()
    await repo.write('README.md', 'chapter')
    await repo.write('src/app.ts', 'do not include')
    await repo.write('checks/pre-commit', '#!/bin/sh\ngit add src/app.ts\n')
    await chmod(join(repo.root, 'checks/pre-commit'), 0o755)
    repo.git('config', 'core.hooksPath', 'checks')
    const { request } = await reviewed(repo.root, ['README.md'])
    expect(await writingVersion(request)).toMatchObject({ ok: false, message: expect.stringContaining('pre-commit') })
    expect(repo.git('rev-parse', 'HEAD').trim()).toBe(request.stamp.head)
    expect(repo.git('diff', '--cached')).toBe('')
  })

  it('never contacts a remote on commit; pushes only the requested branch to a local bare remote', async () => {
    const repo = await createTestRepository()
    await addBareRemote(repo)
    await repo.write('README.md', 'new')
    const { request } = await reviewed(repo.root, ['README.md'])
    expect(await writingVersion(request)).toMatchObject({ ok: true })
    expect(repo.git('ls-remote', 'origin')).toBe('')
    const sync = { workspaceRoot: repo.root, head: repo.git('rev-parse', 'HEAD').trim(), branch: 'main', remote: 'origin' }
    expect(writingVersionSchema.safeParse({ ...sync, action: 'push', head: sync.head.slice(0, 7) }).success).toBe(false)
    expect(await writingVersion({ ...sync, action: 'push', head: sync.head.slice(0, 7) + '0'.repeat(33) })).toMatchObject({ ok: false })
    expect(await writingVersion({ ...sync, action: 'push' })).toMatchObject({ ok: true })
    expect(await writingVersion({ ...sync, action: 'fetch' })).toMatchObject({ ok: true })
    expect(repo.git('ls-remote', '--heads', 'origin').trim()).toBe(`${repo.git('rev-parse', 'HEAD').trim()}\trefs/heads/main`)
  })
})
