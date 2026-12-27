import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createVerifyChangesLocalTool,
  planVerificationCommands,
  type VerificationCheck,
  type VerificationCommand
} from './builtin-verify-tool.js'
import type { ToolHostContext } from '../../ports/tool-host.js'

// Exercise the real queue independently of host pressure during the test run.
vi.mock('../../process/verification-memory.js', () => ({ verificationMemoryPressure: async () => false }))

const tempRoots: string[] = []

afterEach(async () => {
  await Promise.all(tempRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function fixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'kun-verify-'))
  tempRoots.push(root)
  await mkdir(join(root, 'src'))
  await writeFile(join(root, 'package-lock.json'), '{}')
  await writeFile(join(root, 'src', 'sample.ts'), 'export const sample = 1\n')
  await writeFile(join(root, 'src', 'sample.test.ts'), 'export {}\n')
  await writeFile(join(root, 'package.json'), JSON.stringify({
    scripts: {
      test: 'vitest run',
      typecheck: 'tsc --noEmit',
      lint: 'eslint .',
      build: 'vite build'
    },
    devDependencies: { vitest: '^4.0.0' }
  }))
  return root
}

function context(root: string): ToolHostContext {
  return {
    threadId: 'thread_1',
    turnId: 'turn_1',
    workspace: root,
    approvalPolicy: 'auto',
    sandboxMode: 'danger-full-access',
    abortSignal: new AbortController().signal,
    awaitApproval: async () => 'allow'
  }
}

function check(command: VerificationCommand, exitCode = 0, output = ''): VerificationCheck {
  return { ...command, exitCode, output, durationMs: 1 }
}

describe('planVerificationCommands', () => {
  it('selects adjacent Vitest coverage and typecheck for focused verification', async () => {
    const root = await fixture()
    const commands = await planVerificationCommands(root, ['src/sample.ts'], 'focused')

    expect(commands.map((command) => command.label)).toEqual(['focused tests', 'typecheck'])
    expect(commands[0]?.args).toContain('src/sample.test.ts')
  })

  it('adds lint and build only for full verification', async () => {
    const root = await fixture()
    const commands = await planVerificationCommands(root, ['src/sample.ts'], 'full')

    expect(commands.map((command) => command.label)).toEqual([
      'focused tests',
      'typecheck',
      'lint',
      'build'
    ])
  })

  it('supplies package-relative TypeScript paths only to opt-in focused typechecks', async () => {
    const root = await fixture()
    await mkdir(join(root, 'child'))
    await writeFile(join(root, 'child/package.json'), JSON.stringify({
      scripts: { typecheck: 'tsc', 'typecheck:focused': 'node check.mjs' }
    }))
    const files = ['child/a.ts', 'child/b.tsx', 'child/readme.md', 'src/sample.ts']
    const focused = await planVerificationCommands(root, files, 'focused')
    expect(focused[0]?.args).toEqual(['run', 'typecheck:focused', '--', 'a.ts', 'b.tsx'])
    expect(focused.at(-1)?.args).toEqual(['run', 'typecheck'])
    const full = await planVerificationCommands(root, files, 'full')
    expect(full[0]?.args).toEqual(['run', 'typecheck'])
  })

  it('assigns monorepo files only to their nearest package root', async () => {
    const root = await fixture()
    await mkdir(join(root, 'packages', 'child', 'src'), { recursive: true })
    await writeFile(join(root, 'packages', 'child', 'src', 'child.ts'), 'export {}\n')
    await writeFile(join(root, 'packages', 'child', 'package.json'), JSON.stringify({
      scripts: { typecheck: 'tsc --noEmit' }
    }))

    const commands = await planVerificationCommands(
      root,
      ['packages/child/src/child.ts'],
      'focused'
    )

    expect(commands).toHaveLength(1)
    expect(commands[0]?.cwd).toBe(join(root, 'packages', 'child'))
    expect(commands[0]?.label).toBe('typecheck')
  })
})

describe('createVerifyChangesLocalTool', () => {
  it('keeps the first path in long real Git listings and preserves Unicode filenames', async () => {
    const root = await fixture()
    await writeFile(join(root, 'package.json'), '{}')
    execFileSync('git', ['init', '-q'], { cwd: root })
    const first = 'src/000-本轮 修改.ts'
    await writeFile(join(root, first), '')
    for (let i = 0; i < 150; i++) await writeFile(join(root, `src/other-${i}-${'x'.repeat(160)}.ts`), '')
    execFileSync('git', ['add', 'src'], { cwd: root })
    const result = await createVerifyChangesLocalTool().execute({}, {
      ...context(root), verificationPaths: [first]
    })
    expect(result.output).toMatchObject({ status: 'skipped', changed_files: [first] })
  })

  it('limits focused checks to observed changes and only widens on explicit full scope', async () => {
    const root = await fixture()
    await writeFile(join(root, 'package.json'), JSON.stringify({
      scripts: { test: 'npm run huge && vitest run', 'test:focused': 'vitest run' },
      devDependencies: { vitest: '*' }
    }))
    await writeFile(join(root, 'src/other.test.ts'), '')
    const tests: string[][] = []
    const tool = createVerifyChangesLocalTool({ runCommand: async command => {
      if (command.label === 'unstaged changes') return check(command, 0, 'src/sample.ts\nsrc/other.test.ts')
      if (command.label === 'focused tests') tests.push(command.args)
      return check(command)
    } })
    const ctx = { ...context(root), verificationPaths: [join(root, 'src/sample.ts'), 'not-changed.ts'] }
    const result = await tool.execute({}, ctx)
    expect(result.output).toMatchObject({ status: 'partial', changed_files: ['src/sample.ts'],
      checked_files: ['src/sample.ts'], unchecked_files: ['not-changed.ts'] })
    expect(tests[0]).toContain('test:focused')
    expect(tests[0]).toContain('src/sample.test.ts')
    expect(tests[0]).not.toContain('src/other.test.ts')
    const full = await tool.execute({ scope: 'full' }, ctx)
    expect(full.output).toMatchObject({ status: 'partial', unchecked_files: ['not-changed.ts'] })
    expect(tests[1]).toContain('test')
    expect(tests[1]).toContain('src/other.test.ts')
    const stale = await tool.execute({}, { ...ctx, verificationPaths: ['missing.ts'] })
    expect(stale.output).toMatchObject({ status: 'skipped', changed_files: [], checked_files: [], unchecked_files: ['missing.ts'] })
    expect(tests).toHaveLength(2)
  })

  it('does not assume a package check or a different test covers every source file', async () => {
    const root = await fixture()
    const tool = createVerifyChangesLocalTool({ runCommand: async command => check(command, 0,
      command.label === 'unstaged changes' ? 'src/sample.ts\nsrc/missing-test.ts' : '') })
    const result = await tool.execute({}, context(root))
    expect(result.output).toMatchObject({ status: 'partial', checked_files: ['src/sample.ts'], unchecked_files: ['src/missing-test.ts'] })
  })

  it('maps focused typecheck paths back to the owning package and excludes unsupported files', async () => {
    const root = await fixture()
    await mkdir(join(root, 'child'))
    await writeFile(join(root, 'child/package.json'), JSON.stringify({
      scripts: { typecheck: 'tsc', 'typecheck:focused': 'node check.mjs' }
    }))
    const tool = createVerifyChangesLocalTool({ runCommand: async command => check(command, 0,
      command.label === 'unstaged changes' ? 'child/a.ts\nchild/b.js' : '') })
    const result = await tool.execute({}, context(root))
    expect(result.output).toMatchObject({ status: 'partial', checked_files: ['child/a.ts'], unchecked_files: ['child/b.js'] })
  })

  it('never widens a watch recheck to full or another session when its paths disappear', async () => {
    const root = await fixture()
    const ran: string[] = []
    const tool = createVerifyChangesLocalTool({ runCommand: async command => {
      if (command.label === 'unstaged changes') return check(command, 0, 'src/sample.ts\nsrc/other.ts')
      if (!command.label.endsWith('changes') && command.label !== 'untracked files') ran.push(command.label)
      return check(command)
    } })
    const ctx = { ...context(root), watchVerificationPaths: ['src/sample.ts'] }
    const result = await tool.execute({ scope: 'full' }, ctx)
    expect(result.output).toMatchObject({ scope: 'focused', changed_files: ['src/sample.ts'] })
    expect(ran).toContain('focused tests')
    expect(ran).not.toContain('build')
    const skipped = await tool.execute({}, { ...ctx, watchVerificationPaths: ['gone.ts'] })
    expect(skipped.output).toMatchObject({ scope: 'focused', status: 'skipped', changed_files: [], checks: [] })
  })

  it('runs selected checks and returns structured evidence', async () => {
    const root = await fixture()
    const executed: string[] = []
    const timeouts: number[] = []
    const tool = createVerifyChangesLocalTool({
      runCommand: async (command, options) => {
        timeouts.push(options.timeoutSeconds)
        if (command.label === 'unstaged changes') return check(command, 0, 'src/sample.ts')
        if (command.label === 'staged changes' || command.label === 'untracked files') {
          return check(command)
        }
        executed.push(command.label)
        return check(command, 0, `${command.label} passed`)
      }
    })

    const properties = tool.inputSchema.properties as Record<string, unknown>
    const result = await tool.execute({ timeout: 1 }, context(root))

    expect(properties).not.toHaveProperty('timeout')
    expect(result.isError).not.toBe(true)
    expect(executed).toEqual(['focused tests', 'typecheck'])
    expect(timeouts).toEqual(Array(5).fill(3_600))
    expect(result.output).toMatchObject({ status: 'passed', changed_files: ['src/sample.ts'], checked_files: ['src/sample.ts'], unchecked_files: [] })
  })

  it('stops on the first failed check so the model can repair it', async () => {
    const root = await fixture()
    const executed: string[] = []
    const tool = createVerifyChangesLocalTool({
      runCommand: async (command) => {
        if (command.label === 'unstaged changes') return check(command, 0, 'src/sample.ts')
        if (command.label === 'staged changes' || command.label === 'untracked files') {
          return check(command)
        }
        executed.push(command.label)
        return check(command, command.label === 'focused tests' ? 1 : 0, 'test failed')
      }
    })

    const result = await tool.execute({}, context(root))

    expect(result.isError).toBe(true)
    expect(executed).toEqual(['focused tests'])
    expect(result.output).toMatchObject({ status: 'failed' })
  })

  it('treats "nothing to verify" as a benign skip, not a failure', async () => {
    const root = await fixture()
    const tool = createVerifyChangesLocalTool({
      // Only a non-source doc changed, so no Vitest/typecheck command applies.
      runCommand: async (command) => {
        if (command.label === 'unstaged changes') return check(command, 0, 'README.md')
        return check(command)
      }
    })

    const result = await tool.execute({}, context(root))

    expect(result.isError).not.toBe(true)
    expect(result.output).toMatchObject({ status: 'skipped' })
  })
})
