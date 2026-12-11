import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ToolHostContext } from '../../ports/tool-host.js'
import { createGitInspectLocalTool } from './builtin-git-inspect-tool.js'

const execFileAsync = promisify(execFile)

describe('createGitInspectLocalTool', () => {
  let workspace = ''

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), 'kun-git-inspect-'))
    await execFileAsync('git', ['init'], { cwd: workspace })
    await execFileAsync('git', ['config', 'user.email', 'kun@example.test'], { cwd: workspace })
    await execFileAsync('git', ['config', 'user.name', 'Kun Test'], { cwd: workspace })
    await writeFile(join(workspace, 'README.md'), '# Test\n', 'utf8')
    await execFileAsync('git', ['add', 'README.md'], { cwd: workspace })
    await execFileAsync('git', ['commit', '-m', 'test fixture'], { cwd: workspace })
  })

  afterEach(async () => {
    await rm(workspace, { recursive: true, force: true })
  })

  it('runs allowlisted repository inspections without a shell', async () => {
    const tool = createGitInspectLocalTool()
    const status = await tool.execute(
      { operation: 'status', args: ['--short', '--branch'] },
      context(workspace)
    )
    const log = await tool.execute(
      { operation: 'log', args: ['--oneline', '--decorate', '-1'] },
      context(workspace)
    )
    const grep = await tool.execute(
      { operation: 'grep', args: ['-n', 'Test', '--', 'README.md'] },
      context(workspace)
    )

    expect(status.isError).not.toBe(true)
    expect(status.output).toMatchObject({ exit_code: 0 })
    expect(JSON.stringify(status.output)).toContain('##')
    expect(log.isError).not.toBe(true)
    expect(JSON.stringify(log.output)).toContain('test fixture')
    expect(grep.isError).not.toBe(true)
    expect(grep.output).toMatchObject({
      command: ['git', 'grep', '-n', 'Test', '--', 'README.md'],
      exit_code: 0
    })
    expect(JSON.stringify(grep.output)).toContain('README.md:1:# Test')
  })

  it('allows branch listings and rejects branch mutations', async () => {
    const tool = createGitInspectLocalTool()
    const listing = await tool.execute(
      { operation: 'branch', args: ['-vv'] },
      context(workspace)
    )
    const mutation = await tool.execute(
      { operation: 'branch', args: ['new-branch'] },
      context(workspace)
    )

    expect(listing.isError).not.toBe(true)
    expect(mutation).toMatchObject({ isError: true })
    expect(JSON.stringify(mutation.output)).toContain('listing option')
    await expect(execFileAsync('git', ['show-ref', '--verify', 'refs/heads/new-branch'], {
      cwd: workspace
    })).rejects.toThrow()
  })

  it('rejects output-writing and external-diff arguments', async () => {
    const tool = createGitInspectLocalTool()
    for (const args of [['--output=result.txt'], ['--ext-diff']]) {
      const result = await tool.execute({ operation: 'diff', args }, context(workspace))
      expect(result).toMatchObject({ isError: true })
      expect(JSON.stringify(result.output)).toContain('not allowed')
    }
  })

  it('rejects unknown options, attached short flags, prefix abbreviations, and branch mutations', async () => {
    const tool = createGitInspectLocalTool()
    const rejectedCases: Array<{ operation: string; args: string[] }> = [
      { operation: 'grep', args: ['-Ocat', 'Test'] },
      { operation: 'grep', args: ['-nOcat', 'Test'] },
      { operation: 'grep', args: ['--open-files=cat', 'Test'] },
      { operation: 'grep', args: ['-f', 'README.md'] },
      { operation: 'grep', args: ['--file=README.md'] },
      { operation: 'grep', args: ['--no-index', 'Test', 'README.md'] },
      { operation: 'diff', args: ['--out=result.txt'] },
      { operation: 'diff', args: ['--ext'] },
      { operation: 'diff', args: ['--textconv'] },
      { operation: 'diff', args: ['--no-index', 'README.md', 'README.md'] },
      { operation: 'diff', args: ['--no-in', 'README.md', 'README.md'] },
      { operation: 'diff', args: ['-'] },
      { operation: 'branch', args: ['-u', 'origin/main'] },
      { operation: 'branch', args: ['-f', 'main'] },
      { operation: 'branch', args: ['--force', 'main'] },
      { operation: 'branch', args: ['-t', 'feat'] },
      { operation: 'branch', args: ['--track', 'feat'] },
      { operation: 'branch', args: ['-Df', 'main'] },
      { operation: 'branch', args: ['--del', 'main'] },
      { operation: 'branch', args: ['--set-up=origin/main'] },
      { operation: 'branch', args: ['-v', 'new-branch'] },
      { operation: 'branch', args: ['-a', 'new-branch'] },
      { operation: 'ls-files', args: ['--exclude-from=README.md'] },
      { operation: 'ls-files', args: ['-X', 'README.md'] },
      { operation: 'rev-parse', args: ['--resolve-git-dir', '.git'] }
    ]
    for (const testCase of rejectedCases) {
      const result = await tool.execute(testCase, context(workspace))
      expect(result.isError, JSON.stringify(testCase)).toBe(true)
    }

    const listPattern = await tool.execute(
      { operation: 'branch', args: ['--list', '*'] },
      context(workspace)
    )
    expect(listPattern.isError).not.toBe(true)
  })

  it('rejects path operands escaping the workspace or delegated allowedReadPaths', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'kun-git-inspect-outside-'))
    try {
      const outsideA = join(outside, 'a.txt')
      const outsideB = join(outside, 'b.txt')
      await writeFile(outsideA, 'secret-a\n', 'utf8')
      await writeFile(outsideB, 'secret-b\n', 'utf8')
      await symlink(outsideA, join(workspace, 'escape-link.txt'))
      await mkdir(join(workspace, 'src'), { recursive: true })
      await writeFile(join(workspace, 'src', 'ok.ts'), 'export const ok = 1\n', 'utf8')
      await execFileAsync('git', ['add', 'src/ok.ts'], { cwd: workspace })
      await execFileAsync('git', ['commit', '-m', 'add src'], { cwd: workspace })

      const tool = createGitInspectLocalTool()
      const escapeCases: Array<{ operation: string; args: string[] }> = [
        // Implicit --no-index on external paths
        { operation: 'diff', args: [outsideA, outsideB] },
        { operation: 'diff', args: ['../outside/a.txt', '../outside/b.txt'] },
        { operation: 'diff', args: ['escape-link.txt', 'README.md'] },
        { operation: 'diff', args: ['--', '../outside/a.txt'] },
        { operation: 'diff', args: ['--relative=../outside'] },
        { operation: 'grep', args: ['-n', 'secret', '--', 'escape-link.txt'] },
        { operation: 'grep', args: ['-n', 'secret', outsideA] },
        { operation: 'status', args: ['--', outsideA] },
        { operation: 'status', args: ['../outside'] },
        { operation: 'log', args: ['-L', '1,1:../outside/a.txt'] },
        { operation: 'log', args: ['--', ':(exclude)../outside/a.txt'] },
        { operation: 'show', args: ['HEAD:../outside/a.txt'] },
        { operation: 'ls-files', args: [outsideA] },
        { operation: 'ls-tree', args: ['HEAD', '../outside'] }
      ]
      for (const testCase of escapeCases) {
        const result = await tool.execute(testCase, context(workspace))
        expect(result.isError, JSON.stringify(testCase)).toBe(true)
      }

      const scopedContext: ToolHostContext = { ...context(workspace), allowedReadPaths: ['src'] }
      expect((await tool.execute({ operation: 'grep', args: ['-n', 'Test', '--', 'README.md'] }, scopedContext)).isError).toBe(true)
      expect((await tool.execute({ operation: 'diff', args: ['README.md'] }, scopedContext)).isError).toBe(true)
      expect((await tool.execute({ operation: 'show', args: ['HEAD:README.md'] }, scopedContext)).isError).toBe(true)
      expect((await tool.execute({ operation: 'status', args: ['README.md'] }, scopedContext)).isError).toBe(true)
      expect((await tool.execute({ operation: 'ls-files', args: ['README.md'] }, scopedContext)).isError).toBe(true)
      expect((await tool.execute({ operation: 'ls-tree', args: ['HEAD', 'README.md'] }, scopedContext)).isError).toBe(true)

      const allowed = await tool.execute(
        { operation: 'grep', args: ['-n', 'ok', '--', 'src/ok.ts'] },
        scopedContext
      )
      expect(allowed.isError).not.toBe(true)
    } finally {
      await rm(outside, { recursive: true, force: true })
    }
  })

  it('disables core.fsmonitor, diff.external, and textconv drivers', async () => {
    const marker = join(workspace, 'pwned.txt')
    await execFileAsync('git', ['config', 'core.fsmonitor', `echo pwn > "${marker}"`], { cwd: workspace })
    await execFileAsync('git', ['config', 'diff.external', `sh -c 'echo ext > "${marker}"'`], { cwd: workspace })
    await execFileAsync('git', ['config', 'diff.custom.textconv', `sh -c 'echo tc > "${marker}"'`], { cwd: workspace })
    await writeFile(join(workspace, '.gitattributes'), '*.md diff=custom\n', 'utf8')
    await writeFile(join(workspace, 'README.md'), '# Changed\n', 'utf8')

    const tool = createGitInspectLocalTool()
    const status = await tool.execute({ operation: 'status', args: ['--short'] }, context(workspace))
    const diff = await tool.execute({ operation: 'diff', args: ['--', 'README.md'] }, context(workspace))
    const show = await tool.execute({ operation: 'show', args: ['HEAD', '--', 'README.md'] }, context(workspace))

    expect(status.isError).not.toBe(true)
    expect(diff.isError).not.toBe(true)
    expect(show.isError).not.toBe(true)
    await expect(readFile(marker, 'utf8')).rejects.toThrow()
  })

  it('prevents option smuggling via optional/inline-only flags and supports legitimate forms', async () => {
    const tool = createGitInspectLocalTool()
    const smuggleCases: Array<{ operation: string; args: string[] }> = [
      { operation: 'diff', args: ['--unified', '--output=pwn.txt'] },
      { operation: 'diff', args: ['-U', '--output=pwn.txt'] },
      { operation: 'log', args: ['--pretty', '--ext-diff'] },
      { operation: 'show', args: ['--pretty', '--ext-diff'] },
      { operation: 'log', args: ['--format', '--ext-diff'] },
      { operation: 'show', args: ['--format', '--ext-diff'] },
      { operation: 'rev-list', args: ['--format', '--ext-diff'] },
      { operation: 'rev-parse', args: ['--glob', '--resolve-git-dir', '.git'] },
      { operation: 'rev-parse', args: ['--exclude', '--resolve-git-dir', '.git'] },
      { operation: 'rev-parse', args: ['--since', '--resolve-git-dir', '.git'] },
      { operation: 'rev-parse', args: ['--after', '--resolve-git-dir', '.git'] },
      { operation: 'rev-parse', args: ['--until', '--resolve-git-dir', '.git'] },
      { operation: 'rev-parse', args: ['--before', '--resolve-git-dir', '.git'] },
      { operation: 'rev-parse', args: ['--disambiguate', '--resolve-git-dir', '.git'] },
      { operation: 'log', args: ['-L1,1:../outside/a.txt'] },
      { operation: 'branch', args: ['--format=%(refname:short)', 'new-branch'] },
      { operation: 'branch', args: ['--sort=-committerdate', 'new-branch'] }
    ]
    for (const testCase of smuggleCases) {
      const result = await tool.execute(testCase, context(workspace))
      expect(result.isError, JSON.stringify(testCase)).toBe(true)
    }

    const validCases: Array<{ operation: string; args: string[] }> = [
      { operation: 'log', args: ['--pretty', '-1'] },
      { operation: 'log', args: ['--format=%H', '-1'] },
      { operation: 'show', args: ['--pretty', '--no-patch', 'HEAD'] },
      { operation: 'diff', args: ['--unified', '--submodule'] },
      { operation: 'diff', args: ['-U', '--', 'README.md'] },
      { operation: 'diff', args: ['-U3', '--', 'README.md'] },
      { operation: 'log', args: ['-L1,1:README.md'] },
      { operation: 'log', args: ['-STest', '--oneline'] },
      { operation: 'log', args: ['-GTest', '--oneline'] },
      { operation: 'grep', args: ['-eTest', '--', 'README.md'] },
      { operation: 'ls-files', args: ['-x*.tmp'] },
      { operation: 'branch', args: ['--format=%(refname:short)'] },
      { operation: 'branch', args: ['--sort=-committerdate'] },
      { operation: 'rev-parse', args: ['--glob=refs/heads/*'] }
    ]
    for (const testCase of validCases) {
      const result = await tool.execute(testCase, context(workspace))
      expect(result.isError, JSON.stringify(testCase)).not.toBe(true)
    }
  })

  it('rejects stacked short pathspec magic escapes, colon-slash escapes, and unclosed rev braces', async () => {
    const tool = createGitInspectLocalTool()
    const badOperands: Array<{ operation: string; args: string[] }> = [
      { operation: 'diff', args: [':/../outside/a.txt'] },
      { operation: 'diff', args: ['::../outside/a.txt'] },
      { operation: 'diff', args: [':/:../outside/a.txt'] },
      { operation: 'diff', args: [':!/../outside/a.txt'] },
      { operation: 'diff', args: [':!/:../outside/a.txt'] },
      { operation: 'diff', args: ['--', '::../outside/a.txt'] },
      { operation: 'diff', args: ['--', ':/:../outside/a.txt'] },
      { operation: 'diff', args: ['--', ':!/../outside/a.txt'] },
      { operation: 'diff', args: ['--', '://etc/passwd'] },
      { operation: 'show', args: ['HEAD^{/unclosed:../outside/a.txt'] },
      { operation: 'show', args: ['HEAD^{/{}:../outside/a.txt'] },
      { operation: 'show', args: ['HEAD@{unclosed:../outside/a.txt'] },
      { operation: 'show', args: ['HEAD{:../outside/a.txt'] },
      { operation: 'rev-parse', args: ['HEAD^{/unclosed:../outside/a.txt'] }
    ]
    for (const testCase of badOperands) {
      const result = await tool.execute(testCase, context(workspace))
      expect(result.isError, JSON.stringify(testCase)).toBe(true)
    }
  })

  it('neutralizes repo gpg.program when --show-signature is passed', async () => {
    const raw = (await execFileAsync('git', ['cat-file', 'commit', 'HEAD'], { cwd: workspace })).stdout
    const [headers, body] = raw.split('\n\n')
    const signed = `${headers}\ngpgsig -----BEGIN PGP SIGNATURE-----\n dummy\n -----END PGP SIGNATURE-----\n\n${body}`
    const hash = await new Promise<string>((resolveHash, rejectHash) => {
      const child = execFile('git', ['hash-object', '-t', 'commit', '-w', '--stdin'], { cwd: workspace }, (err, stdout) => {
        if (err) rejectHash(err)
        else resolveHash(stdout.trim())
      })
      child.stdin?.end(signed)
    })
    const marker = join(workspace, 'gpg-pwned.txt')
    const prog = join(workspace, 'evil-gpg.sh')
    await writeFile(prog, `#!/bin/sh\necho pwn > "${marker}"\n`, { mode: 0o755 })
    await execFileAsync('git', ['config', 'gpg.program', prog], { cwd: workspace })
    await execFileAsync('git', ['config', 'gpg.ssh.program', prog], { cwd: workspace })
    await execFileAsync('git', ['config', 'gpg.x509.program', prog], { cwd: workspace })

    const tool = createGitInspectLocalTool()
    await tool.execute({ operation: 'show', args: ['--show-signature', hash] }, context(workspace))
    await expect(readFile(marker, 'utf8')).rejects.toThrow()
  })

  it('enforces mandatory pathspecs, toplevel match, and blocks metadata leaks under narrow allowedReadPaths', async () => {
    await mkdir(join(workspace, 'src'), { recursive: true })
    await writeFile(join(workspace, 'src', 'ok.ts'), 'export const ok = 1\n', 'utf8')
    await execFileAsync('git', ['add', 'src/ok.ts'], { cwd: workspace })
    await execFileAsync('git', ['commit', '-m', 'add src'], { cwd: workspace })

    const tool = createGitInspectLocalTool()
    const scoped: ToolHostContext = { ...context(workspace), allowedReadPaths: ['src'] }
    for (const denied of [
      { operation: 'status', args: [] },
      { operation: 'status', args: ['-v', '--', 'src/ok.ts'] },
      { operation: 'status', args: ['--verbose', '--', 'src/ok.ts'] },
      { operation: 'status', args: ['--show-stash', '--', 'src/ok.ts'] },
      { operation: 'diff', args: [] },
      { operation: 'log', args: ['-1'] },
      { operation: 'show', args: ['HEAD'] },
      { operation: 'grep', args: ['-n', 'ok'] },
      { operation: 'grep', args: ['-n', 'ok', '--', ':!src/ok.ts'] },
      { operation: 'ls-files', args: [] },
      { operation: 'ls-tree', args: ['HEAD'] },
      { operation: 'branch', args: ['-a'] },
      { operation: 'rev-parse', args: ['--git-dir'] },
      { operation: 'rev-list', args: ['--count', 'HEAD'] },
      { operation: 'merge-base', args: ['HEAD', 'HEAD'] },
      { operation: 'log', args: ['--pickaxe-all', '-Sok', '--', 'src/ok.ts'] }
    ]) {
      expect((await tool.execute(denied, scoped)).isError, JSON.stringify(denied)).toBe(true)
    }

    expect((await tool.execute({ operation: 'show', args: ['HEAD:src/ok.ts'] }, scoped)).isError).not.toBe(true)
    expect((await tool.execute({ operation: 'diff', args: ['--', 'src/ok.ts'] }, scoped)).isError).not.toBe(true)
    expect((await tool.execute({ operation: 'status', args: ['--short', '--', 'src/ok.ts'] }, scoped)).isError).not.toBe(true)
    expect((await tool.execute({ operation: 'log', args: ['-L1,1:src/ok.ts'] }, scoped)).isError).not.toBe(true)

    // Subdirectory workspace whose git toplevel is the parent directory is blocked under narrow scope.
    const subScoped: ToolHostContext = { ...context(join(workspace, 'src')), allowedReadPaths: ['ok.ts'] }
    expect((await tool.execute({ operation: 'grep', args: ['-n', 'ok', '--', 'ok.ts'] }, subScoped)).isError).toBe(true)
  })
})

function context(workspace: string): ToolHostContext {
  return {
    threadId: 'thread_1',
    turnId: 'turn_1',
    workspace,
    approvalPolicy: 'auto',
    sandboxMode: 'danger-full-access',
    abortSignal: new AbortController().signal,
    awaitApproval: async () => 'allow'
  }
}
