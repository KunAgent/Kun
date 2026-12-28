import { join } from 'node:path'
import { rm, symlink } from 'node:fs/promises'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { cleanupTestRepositories, createTestRepository, gitAvailable, isolateGitConfig, tempDirectory } from './git-test-repository'
import { listWorkspaceFiles } from './workspace-file-listing'
import { workspaceFileListPayloadSchema } from '../ipc/app-ipc-schemas/workspace'

describe.skipIf(!gitAvailable())('writing project scope', () => {
  beforeAll(isolateGitConfig)
  afterEach(cleanupTestRepositories)

  it('honors nested ignores even for a subfolder, including files inside untracked directories', async () => {
    const repo = await createTestRepository()
    await repo.write('.gitignore', 'private/\n*.secret.md\n')
    await repo.write('book/private/hidden.md', 'ignore')
    await repo.write('book/a/.gitignore', 'draft.md\n')
    await repo.write('book/a/draft.md', 'ignore')
    await repo.write('book/a/image.png', 'image')
    await repo.write('book/a/check.secret.md', 'ignore')
    await repo.write('book/a/chapter.md', 'include')
    await repo.write('book/.kun/local.md', 'hidden')
    await repo.write('book/gone.md', 'removed')
    repo.git('add', 'book/gone.md', 'book/a/chapter.md')
    await rm(join(repo.root, 'book/gone.md'))
    if (process.platform !== 'win32') await symlink('private/hidden.md', join(repo.root, 'book/link.md'))
    const workspaceRoot = join(repo.root, 'book')
    const result = await listWorkspaceFiles(workspaceFileListPayloadSchema.parse({ workspaceRoot, writing: true }))
    expect(result).toMatchObject({ ok: true, truncated: false, writingScope: 'git' })
    if (!result.ok) return
    expect(result.untracked).toEqual(['a/image.png'])
    expect(result.files.sort()).toEqual(['a/chapter.md', 'a/image.png'])
    expect(result.ignored?.sort()).toEqual(['a/check.secret.md', 'a/draft.md', 'private/hidden.md'])
    expect(await listWorkspaceFiles({ workspaceRoot })).toMatchObject({ files: expect.arrayContaining(['a/draft.md']) })
  })

  it('keeps local writing available outside of Git', async () => {
    const workspaceRoot = await tempDirectory('kun-writing-local-')
    expect(await listWorkspaceFiles({ workspaceRoot, writing: true })).toMatchObject({ ok: true, writingScope: 'folder' })
  })
})
