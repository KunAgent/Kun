import { access, readFile } from 'node:fs/promises'
import { spawnOwnedProcess, stopOwnedProcess } from '../../process/owned-process.js'
import { verificationEnv, withVerificationSlot } from '../../process/verification-queue.js'
import { dirname, join, relative, resolve, sep } from 'node:path'
import type { LocalTool } from './local-tool-host.js'
import { shellSpawnEnv, workspaceRoot } from './builtin-tool-utils.js'

export const VERIFY_CHANGES_TOOL_NAME = 'verify_changes'

const TOOL_TIMEOUT_SECONDS = 60 * 60
const MAX_OUTPUT_CHARS = 24_000
// Git output is input to the planner, not a display preview. Slicing its tail
// can drop this turn's files and accidentally schedule other sessions' tests.
const MAX_PATH_LIST_CHARS = 2 * 1024 * 1024
const SOURCE_EXTENSION = /\.[cm]?[jt]sx?$/i
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/i

type PackageJson = {
  scripts?: Record<string, string>
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
}

export type VerificationCommand = {
  label: string
  command: string
  args: string[]
  cwd: string
}

export type VerificationCheck = VerificationCommand & {
  exitCode: number | null
  output: string
  durationMs: number
}

type VerifyToolOperations = {
  runCommand?: (
    command: VerificationCommand,
    options: { signal: AbortSignal; timeoutSeconds: number }
  ) => Promise<VerificationCheck>
}

export function createVerifyChangesLocalTool(
  operations: VerifyToolOperations = {}
): LocalTool {
  return {
    name: VERIFY_CHANGES_TOOL_NAME,
    description:
      'Run project-aware acceptance checks for files changed in the workspace. ' +
      'Focused selects adjacent Vitest tests and typechecks for changes in this turn when known, otherwise the workspace diff. ' +
      'Full uses the workspace diff and adds lint and build. Checks queue across sessions. ' +
      'Use after code changes and fix failures before finishing.',
    inputSchema: {
      type: 'object',
      properties: {
        scope: { type: 'string', enum: ['focused', 'full'] }
      },
      additionalProperties: false
    },
    policy: 'on-request',
    toolKind: 'command_execution',
    execute: async (args, context, onUpdate) => withVerificationSlot(context.abortSignal, async () => {
      // Read the live diff after admission, not before a potentially long wait.
      const root = workspaceRoot(context.workspace)
      const scope = !context.watchVerificationPaths && args.scope === 'full' ? 'full' : 'focused'
      const workspaceChanges = await listChangedFiles(
        root,
        context.abortSignal,
        TOOL_TIMEOUT_SECONDS,
        operations
      )
      // A known turn scope may narrow the Git diff, never widen it to another
      // session's files. Only the explicit full mode requests the entire diff.
      const paths = context.watchVerificationPaths ?? context.verificationPaths
      const observed = new Set(paths?.map(path => resolve(root, path)))
      const matched = scope === 'focused' && paths
        ? workspaceChanges.filter(path => observed.has(resolve(root, path)))
        : workspaceChanges
      const changedFiles = context.watchVerificationPaths && matched.length !== observed.size ? [] : matched
      const required = new Set((paths ?? changedFiles).filter(path => SOURCE_EXTENSION.test(path))
        .map(path => relative(root, resolve(root, path)).replaceAll('\\', '/')))
      const { commands, targets } = await planVerification(root, changedFiles, scope)
      if (!commands.length) {
        return {
          output: {
            status: 'skipped', scope, changed_files: changedFiles, checked_files: [],
            unchecked_files: [...required], checks: [],
            summary: changedFiles.length ? 'No supported project verification scripts were found.'
              : paths?.length ? 'The requested files were not found in the live Git diff. No other files were substituted.'
                : 'No changed files were detected in the workspace.'
          }
        }
      }

      const checks: VerificationCheck[] = []
      const runCommand = operations.runCommand ?? runVerificationCommand
      for (const command of commands) {
        context.abortSignal.throwIfAborted()
        const check = await runCommand(command, {
          signal: context.abortSignal,
          timeoutSeconds: TOOL_TIMEOUT_SECONDS
        })
        if (context.abortSignal.aborted) throw new Error('verification aborted')
        checks.push(check)
        await onUpdate?.({
          output: {
            status: check.exitCode === 0 ? 'running' : 'failed',
            scope,
            changed_files: changedFiles,
            checks,
            summary: `${command.label} ${check.exitCode === 0 ? 'passed' : 'failed'}.`
          },
          isError: check.exitCode !== 0
        })
        if (check.exitCode !== 0) {
          return {
            output: {
              status: 'failed',
              scope,
              changed_files: changedFiles,
              checks,
              summary: `${command.label} failed. Fix the reported error and run verification again.`
            },
            isError: true
          }
        }
      }

      // A successful package-wide command does not say which source files it
      // included. Count only explicitly targeted files after the checks finish.
      const unchecked = [...required].filter(file => !targets.has(file))
      return {
        output: {
          status: unchecked.length ? 'partial' : 'passed',
          scope,
          changed_files: changedFiles,
          checked_files: [...targets],
          unchecked_files: unchecked,
          checks,
          summary: unchecked.length
            ? `${checks.length} check(s) passed, but coverage is unconfirmed for ${unchecked.length} source file(s). See unchecked_files.`
            : `${checks.length} verification check(s) passed.`
        }
      }
    }, progress => onUpdate?.({ output: {
      ...progress, scope: !context.watchVerificationPaths && args.scope === 'full' ? 'full' : 'focused', checks: [], changed_files: []
    } }))
  }
}

export async function planVerificationCommands(
  root: string,
  changedFiles: readonly string[],
  scope: 'focused' | 'full'
): Promise<VerificationCommand[]> {
  return (await planVerification(root, changedFiles, scope)).commands
}

async function planVerification(root: string, changedFiles: readonly string[], scope: 'focused' | 'full') {
  const targets = new Set<string>()
  if (!changedFiles.length) return { commands: [], targets }
  const packageRoots = await packageRootsForChangedFiles(root, changedFiles)
  const filesByPackageRoot = new Map(packageRoots.map((packageRoot) => [packageRoot, [] as string[]]))
  for (const file of changedFiles) {
    const owner = packageRoots.find((packageRoot) => isInside(packageRoot, resolve(root, file)))
    if (owner) filesByPackageRoot.get(owner)?.push(file)
  }
  const commands: VerificationCommand[] = []
  for (const packageRoot of packageRoots) {
    const packageJson = await readPackageJson(packageRoot)
    if (!packageJson?.scripts) continue
    const packageManager = await detectPackageManager(packageRoot)
    const packageChangedFiles = filesByPackageRoot.get(packageRoot) ?? []
    if (packageChangedFiles.length === 0) continue
    const { tests, sources } = await adjacentTests(packageRoot, root, packageChangedFiles)
    if (tests.length > 0 && packageJson.scripts.test && usesVitest(packageJson)) {
      for (const file of sources) targets.add(file)
      // A compound `test` script can launch several full suites before its
      // final command receives the file filters. Let packages opt into a
      // file-aware runner without changing the full verification contract.
      const script = scope === 'focused' && packageJson.scripts['test:focused'] ? 'test:focused' : 'test'
      commands.push(scriptCommand(packageManager, packageRoot, script, tests, 'focused tests'))
    }
    if (packageJson.scripts.typecheck && packageChangedFiles.some((file) => SOURCE_EXTENSION.test(file))) {
      if (scope === 'focused' && packageJson.scripts['typecheck:focused']) {
        const files = packageChangedFiles.filter(file => /\.[cm]?tsx?$/i.test(file))
        for (const file of files) targets.add(file)
        const paths = files.map(file => relative(packageRoot, resolve(root, file)).replaceAll('\\', '/'))
        if (paths.length) commands.push(scriptCommand(packageManager, packageRoot, 'typecheck:focused', paths, 'focused typecheck'))
      } else {
        commands.push(scriptCommand(packageManager, packageRoot, 'typecheck', [], 'typecheck'))
      }
    }
    if (scope === 'full' && packageJson.scripts.lint) {
      commands.push(scriptCommand(packageManager, packageRoot, 'lint', [], 'lint'))
    }
    if (scope === 'full' && packageJson.scripts.build) {
      commands.push(scriptCommand(packageManager, packageRoot, 'build', [], 'build'))
    }
  }
  return { commands: dedupeCommands(commands), targets }
}

async function listChangedFiles(
  root: string,
  signal: AbortSignal,
  timeoutSeconds: number,
  operations: VerifyToolOperations
): Promise<string[]> {
  const runCommand = operations.runCommand ?? runVerificationCommand
  const commands: VerificationCommand[] = [
    { label: 'unstaged changes', command: 'git', args: ['diff', '--relative', '-z', '--name-only', '--diff-filter=ACMRTUXB'], cwd: root },
    { label: 'staged changes', command: 'git', args: ['diff', '--cached', '--relative', '-z', '--name-only', '--diff-filter=ACMRTUXB'], cwd: root },
    { label: 'untracked files', command: 'git', args: ['ls-files', '-z', '--others', '--exclude-standard'], cwd: root }
  ]
  const files = new Set<string>()
  for (const command of commands) {
    const result = await runCommand(command, { signal, timeoutSeconds })
    if (signal.aborted) throw new Error('verification aborted')
    if (result.exitCode !== 0) continue
    const paths = result.output.includes('\0') ? result.output.split('\0') : result.output.split(/\r?\n/)
    for (const file of paths) if (file) files.add(file)
  }
  return [...files].sort()
}

async function packageRootsForChangedFiles(root: string, changedFiles: readonly string[]): Promise<string[]> {
  const roots = new Set<string>()
  if (await exists(join(root, 'package.json'))) roots.add(root)
  for (const file of changedFiles) {
    let current = dirname(resolve(root, file))
    while (isInside(root, current)) {
      if (await exists(join(current, 'package.json'))) {
        roots.add(current)
        break
      }
      if (current === root) break
      current = dirname(current)
    }
  }
  return [...roots].sort((left, right) => right.length - left.length)
}

async function adjacentTests(
  packageRoot: string,
  workspaceRoot: string,
  changedFiles: readonly string[]
) {
  const tests = new Set<string>()
  const sources = new Set<string>()
  for (const file of changedFiles) {
    const absolute = resolve(workspaceRoot, file)
    if (!isInside(packageRoot, absolute) || !SOURCE_EXTENSION.test(file)) continue
    const packageRelative = relative(packageRoot, absolute).replaceAll('\\', '/')
    if (TEST_FILE.test(packageRelative)) {
      tests.add(packageRelative)
      sources.add(file)
      continue
    }
    const extension = packageRelative.match(/(\.[cm]?[jt]sx?)$/i)?.[1]
    if (!extension) continue
    const stem = packageRelative.slice(0, -extension.length)
    for (const candidate of [`${stem}.test${extension}`, `${stem}.spec${extension}`]) {
      if (await exists(join(packageRoot, candidate))) {
        tests.add(candidate)
        sources.add(file)
      }
    }
  }
  return { tests: [...tests].sort(), sources }
}

async function readPackageJson(root: string): Promise<PackageJson | null> {
  try {
    return JSON.parse(await readFile(join(root, 'package.json'), 'utf8')) as PackageJson
  } catch {
    return null
  }
}

function usesVitest(packageJson: PackageJson): boolean {
  const deps = { ...packageJson.dependencies, ...packageJson.devDependencies }
  return Boolean(deps.vitest) || /\bvitest\b/.test(packageJson.scripts?.test ?? '')
}

async function detectPackageManager(root: string): Promise<'npm' | 'pnpm' | 'yarn' | 'bun'> {
  if (await exists(join(root, 'pnpm-lock.yaml'))) return 'pnpm'
  if (await exists(join(root, 'yarn.lock'))) return 'yarn'
  if (await exists(join(root, 'bun.lockb')) || await exists(join(root, 'bun.lock'))) return 'bun'
  return 'npm'
}

function scriptCommand(
  packageManager: 'npm' | 'pnpm' | 'yarn' | 'bun',
  cwd: string,
  script: string,
  extraArgs: string[],
  label: string
): VerificationCommand {
  const command = process.platform === 'win32' && packageManager === 'npm' ? 'npm.cmd' : packageManager
  if (packageManager === 'yarn') {
    return { label, command, args: [script, ...extraArgs], cwd }
  }
  return {
    label,
    command,
    args: ['run', script, ...(extraArgs.length > 0 ? ['--', ...extraArgs] : [])],
    cwd
  }
}

async function runVerificationCommand(
  command: VerificationCommand,
  options: { signal: AbortSignal; timeoutSeconds: number }
): Promise<VerificationCheck> {
  options.signal.throwIfAborted()
  const startedAt = Date.now()
  const pathList = command.command === 'git'
  const child = await spawnOwnedProcess(command.command, command.args, {
    cwd: command.cwd,
    env: pathList ? shellSpawnEnv() : verificationEnv(shellSpawnEnv()),
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe']
  })
  return await new Promise((resolvePromise, reject) => {
    let output = ''
    let timedOut = false
    let overflow = false
    const append = (chunk: Buffer | string) => {
      if (overflow) return
      output += chunk.toString()
      if (pathList) overflow = output.length > MAX_PATH_LIST_CHARS
      else if (output.length > MAX_OUTPUT_CHARS) output = output.slice(-MAX_OUTPUT_CHARS)
    }
    child.stdout?.setEncoding('utf8').on('data', append)
    // Drain Git warnings separately so they cannot become test file paths.
    if (pathList) child.stderr?.resume()
    else child.stderr?.on('data', append)
    const stop = () => { void stopOwnedProcess(child).catch((error: Error) => append(error.message)) }
    const timer = setTimeout(() => {
      timedOut = true
      stop()
    }, options.timeoutSeconds * 1000)
    options.signal.addEventListener('abort', stop, { once: true })
    if (options.signal.aborted) stop()
    child.once('error', (error) => {
      append(error.message)
    })
    child.once('close', (code) => {
      clearTimeout(timer)
      options.signal.removeEventListener('abort', stop)
      if (overflow) return reject(new Error('Too many changed paths to verify safely. Run targeted checks instead.'))
      resolvePromise({
        ...command,
        exitCode: timedOut || options.signal.aborted ? null : code,
        output: pathList ? output : timedOut ? `${output}\nCommand timed out.`.trim() : output.trim(),
        durationMs: Date.now() - startedAt
      })
    })
  })
}

function dedupeCommands(commands: readonly VerificationCommand[]): VerificationCommand[] {
  const seen = new Set<string>()
  return commands.filter((command) => {
    const key = `${command.cwd}\0${command.command}\0${command.args.join('\0')}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

function isInside(root: string, candidate: string): boolean {
  const rel = relative(resolve(root), resolve(candidate))
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`))
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}
