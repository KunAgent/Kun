import { link, mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { ToolHostContext } from '../../ports/tool-host.js'
import { createEditLocalTool, createWriteLocalTool } from './builtin-file-tools.js'

const cleanup: string[] = []

function context(workspace: string, sandboxMode: 'workspace-write' | 'danger-full-access'): ToolHostContext {
  return {
    threadId: 'thr_delegated_files',
    turnId: 'turn_delegated_files',
    workspace,
    sandboxMode,
    approvalPolicy: 'never',
    allowedReadPaths: ['presentations'],
    allowedWritePaths: ['presentations'],
    abortSignal: new AbortController().signal,
    awaitApproval: async () => 'allow'
  }
}

async function fixture(): Promise<{ root: string; outside: string }> {
  const root = await mkdtemp(join(tmpdir(), 'kun-delegated-write-'))
  const outside = await mkdtemp(join(tmpdir(), 'kun-delegated-outside-'))
  cleanup.push(root, outside)
  await Promise.all([
    mkdir(join(root, 'presentations'), { recursive: true }),
    mkdir(join(root, 'src'), { recursive: true })
  ])
  return { root, outside }
}

afterEach(async () => {
  await Promise.all(cleanup.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})

describe.each(['workspace-write', 'danger-full-access'] as const)(
  'delegated file mutation physical scopes (%s)',
  (sandboxMode) => {
    it('rejects write and edit symlink escapes from an allowed lexical scope', async () => {
      const { root } = await fixture()
      await writeFile(join(root, 'src', 'secret.txt'), 'outside-scope')
      await symlink('../src', join(root, 'presentations', 'linked'), 'dir')
      await symlink('../src/secret.txt', join(root, 'presentations', 'secret.txt'))

      const write = await createWriteLocalTool().execute(
        { path: 'presentations/linked/new.txt', content: 'escaped' },
        context(root, sandboxMode)
      )
      const edit = await createEditLocalTool().execute(
        { path: 'presentations/secret.txt', oldText: 'outside', newText: 'changed' },
        context(root, sandboxMode)
      )

      expect(write.isError).toBe(true)
      expect(edit.isError).toBe(true)
      expect(JSON.stringify(write.output)).toContain('resolves outside')
      expect(JSON.stringify(edit.output)).toContain('resolves outside')
      await expect(readFile(join(root, 'src', 'new.txt'))).rejects.toThrow()
      expect(await readFile(join(root, 'src', 'secret.txt'), 'utf8')).toBe('outside-scope')
    })

    it('rejects hard-linked write and edit targets', async () => {
      const { root, outside } = await fixture()
      const outsideFile = join(outside, 'shared.txt')
      await writeFile(outsideFile, 'shared-content')
      await link(outsideFile, join(root, 'presentations', 'shared.txt'))

      const write = await createWriteLocalTool().execute(
        { path: 'presentations/shared.txt', content: 'overwritten' },
        context(root, sandboxMode)
      )
      const edit = await createEditLocalTool().execute(
        { path: 'presentations/shared.txt', oldText: 'shared', newText: 'changed' },
        context(root, sandboxMode)
      )

      expect(write.isError).toBe(true)
      expect(edit.isError).toBe(true)
      expect(JSON.stringify(write.output)).toContain('exactly one hard link')
      expect(JSON.stringify(edit.output)).toContain('exactly one hard link')
      expect(await readFile(outsideFile, 'utf8')).toBe('shared-content')
    })

    it('rechecks write scope after directory creation inside the mutation queue', async () => {
      const { root } = await fixture()
      const tool = createWriteLocalTool({
        operations: {
          mkdir: async (path) => symlink('../../src', path, 'dir').then(() => undefined),
          writeFile: async (path, content) => writeFile(path, content)
        }
      })

      const result = await tool.execute(
        { path: 'presentations/new/file.txt', content: 'escaped' },
        context(root, sandboxMode)
      )

      expect(result.isError).toBe(true)
      expect(JSON.stringify(result.output)).toContain('resolves outside')
      await expect(readFile(join(root, 'src', 'file.txt'))).rejects.toThrow()
    })

    it('rechecks edit scope after reading and before writing', async () => {
      const { root } = await fixture()
      const target = join(root, 'presentations', 'deck.txt')
      const secret = join(root, 'src', 'secret.txt')
      await writeFile(target, 'deck-original')
      await writeFile(secret, 'secret-original')
      const tool = createEditLocalTool({
        operations: {
          readFile: async (path) => {
            const content = await readFile(path, 'utf8')
            await rm(path)
            await symlink('../src/secret.txt', path)
            return content
          },
          writeFile: async (path, content) => writeFile(path, content)
        }
      })

      const result = await tool.execute(
        { path: 'presentations/deck.txt', oldText: 'original', newText: 'changed' },
        context(root, sandboxMode)
      )

      expect(result.isError).toBe(true)
      expect(JSON.stringify(result.output)).toContain('resolves outside')
      expect(await readFile(secret, 'utf8')).toBe('secret-original')
    })
  }
)

describe('workspace-write physical boundary with allowHostReads', () => {
  it('blocks write and edit through escaping symlinks even when allowHostReads is true', async () => {
    const { root, outside } = await fixture()
    const outsideFile = join(outside, 'target.txt')
    await writeFile(outsideFile, 'do-not-touch', 'utf8')
    await symlink(outsideFile, join(root, 'escape.txt'))
    const hostReadContext: ToolHostContext = {
      threadId: 'thr_host_read',
      turnId: 'turn_host_read',
      workspace: root,
      sandboxMode: 'workspace-write',
      approvalPolicy: 'auto',
      allowHostReads: true,
      abortSignal: new AbortController().signal,
      awaitApproval: async () => 'allow'
    }

    const write = await createWriteLocalTool().execute(
      { path: 'escape.txt', content: 'pwned' },
      hostReadContext
    )
    const edit = await createEditLocalTool().execute(
      { path: 'escape.txt', oldText: 'do-not-touch', newText: 'pwned' },
      hostReadContext
    )

    expect(write.isError).toBe(true)
    expect(edit.isError).toBe(true)
    expect(await readFile(outsideFile, 'utf8')).toBe('do-not-touch')
  })

  it('still allows explicitly approved external write targets when allowHostReads is true', async () => {
    const { root, outside } = await fixture()
    const outsideFile = join(outside, 'approved.txt')
    await writeFile(outsideFile, 'before', 'utf8')
    await symlink(outsideFile, join(root, 'approved-link.txt'))
    const physicalTarget = await realpath(outsideFile)
    const targetStat = await stat(physicalTarget, { bigint: true })
    const parentStat = await stat(await realpath(outside), { bigint: true })
    const approvedContext: ToolHostContext = {
      threadId: 'thr_host_read_ext',
      turnId: 'turn_host_read_ext',
      workspace: root,
      sandboxMode: 'workspace-write',
      approvalPolicy: 'auto',
      allowHostReads: true,
      approvedExternalWriteTargets: [{
        path: physicalTarget,
        device: targetStat.dev,
        inode: targetStat.ino,
        parentDevice: parentStat.dev,
        parentInode: parentStat.ino
      }],
      abortSignal: new AbortController().signal,
      awaitApproval: async () => 'allow'
    }

    const edit = await createEditLocalTool().execute(
      { path: 'approved-link.txt', oldText: 'before', newText: 'after' },
      approvedContext
    )
    expect(edit.isError).not.toBe(true)
    expect(await readFile(outsideFile, 'utf8')).toBe('after')
  })

  it('rechecks workspace-write symlink containment inside the mutation queue after mkdir', async () => {
    const { root, outside } = await fixture()
    const tool = createWriteLocalTool({
      operations: {
        mkdir: async (path) => symlink(outside, path, 'dir').then(() => undefined),
        writeFile: async (path, content) => writeFile(path, content)
      }
    })
    const result = await tool.execute(
      { path: 'raced/escape.txt', content: 'pwned' },
      {
        threadId: 'thr_race',
        turnId: 'turn_race',
        workspace: root,
        sandboxMode: 'workspace-write',
        approvalPolicy: 'auto',
        allowHostReads: true,
        abortSignal: new AbortController().signal,
        awaitApproval: async () => 'allow'
      }
    )
    expect(result.isError).toBe(true)
    await expect(readFile(join(outside, 'escape.txt'))).rejects.toThrow()
  })
})

it('confines watch writes to new implementation sources and anchored edits; no config, tests, data or linked targets', async () => {
  const { root } = await fixture()
  const ctx = { ...context(root, 'workspace-write'), watchSourceOnly: true, allowedWritePaths: ['src'], allowedReadPaths: ['src'] }
  const write = (path: string, content = 'blocked') => createWriteLocalTool().execute({ path, content }, ctx)
  const edit = (path: string) => createEditLocalTool().execute({ path, oldText: 'before', newText: 'after' }, ctx)
  const source = 'src/layout.ts'
  expect((await write(source, 'before')).isError).not.toBe(true)
  expect((await write(source)).isError).toBe(true)
  expect((await edit(source)).isError).not.toBe(true)
  await symlink('layout.ts', join(root, 'src/alias.ts'))
  expect((await edit('src/alias.ts')).isError).toBe(true)
  for (const file of ['.private.ts', 'layout.test.ts', 'vite.config.ts', 'data.txt', 'scripts/manage.ts', 'foo.spec.js']) {
    expect((await write('src/' + file)).isError).toBe(true)
  }
  expect(await readFile(join(root, source), 'utf8')).toBe('after')
})
