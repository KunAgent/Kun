import { lstat } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import type { ToolHostContext } from '../../ports/tool-host.js'
import type { LocalTool } from './local-tool-host.js'
import { resolveWorkspacePath, spawnCapture, withToolBoundary, workspaceRoot } from './builtin-tool-utils.js'
import { pathAllowedByScopes } from './sandbox-policy.js'
import { isPathInsideOrEqual, resolveExistingWorkspaceRoot, resolvePathThroughSymlinks, sameFilesystemPath } from './workspace-path.js'

const GIT_INSPECT_OPERATIONS = [
  'status',
  'branch',
  'log',
  'grep',
  'show',
  'diff',
  'merge-base',
  'rev-list',
  'rev-parse',
  'ls-files',
  'ls-tree'
] as const

type GitInspectOperation = typeof GIT_INSPECT_OPERATIONS[number]

type OperationOptionSpec = {
  /** Exact long options taking no value (e.g. `--short`). */
  bareLong: ReadonlySet<string>
  /** Exact long options requiring a value (`--opt=val` or `--opt val`). */
  valueLong: ReadonlySet<string>
  /** Exact long options accepting `--opt` or `--opt=val` (never consumes next arg). */
  optionalValueLong: ReadonlySet<string>
  /** Exact long options requiring an inline `--opt=val` form (never bare, never consumes next arg). */
  inlineValueLong?: ReadonlySet<string>
  /** Exact long options accepting `--opt`, `--opt=val`, or `--opt <non-option>`. */
  optionalSeparateValueLong?: ReadonlySet<string>
  /** Single-letter short flags taking no value (may be combined only with each other). */
  bareShort: ReadonlySet<string>
  /** Single-letter short flags requiring a separate next argument (`-x val`). */
  valueShort: ReadonlySet<string>
  /** Single-letter short flags also allowing attached inline values (`-xval`, never consumes next arg). */
  attachedValueShort?: ReadonlySet<string>
  /** Explicit attached short-flag patterns (e.g. `-10`, `-n5`, `-U3`). */
  shortPatterns?: readonly RegExp[]
  /** Long options whose value is a workspace-relative path (`--relative=<path>`). */
  pathValueLong?: ReadonlySet<string>
}

const SHARED_DIFF_BARE_LONG = [
  '--patch',
  '--no-patch',
  '--raw',
  '--stat',
  '--numstat',
  '--shortstat',
  '--summary',
  '--compact-summary',
  '--name-only',
  '--name-status',
  '--check',
  '--color',
  '--no-color',
  '--color-words',
  '--ignore-space-at-eol',
  '--ignore-space-change',
  '--ignore-all-space',
  '--ignore-blank-lines',
  '--ignore-cr-at-eol',
  '--function-context',
  '--no-renames',
  '--find-copies-harder',
  '--patience',
  '--minimal',
  '--histogram',
  '--full-index',
  '--binary',
  '--no-prefix',
  '--pickaxe-regex',
  '--pickaxe-all',
  '--no-ext-diff',
  '--no-textconv',
  '--cc',
  '--ignore-submodules',
  '--submodule',
  '--diff-merges',
  '--unified',
  '--dirstat',
  '--word-diff',
  '--relative',
  '--abbrev',
  '--find-renames',
  '--find-copies',
  '--break-rewrites'
] as const

const SHARED_DIFF_VALUE_LONG = [
  '--diff-filter',
  '--diff-algorithm',
  '--inter-hunk-context',
  '--word-diff-regex'
] as const

const SHARED_DIFF_OPTIONAL_VALUE_LONG = [
  '--stat',
  '--unified',
  '--color',
  '--color-words',
  '--word-diff',
  '--abbrev',
  '--find-renames',
  '--find-copies',
  '--break-rewrites',
  '--dirstat',
  '--submodule',
  '--ignore-submodules',
  '--relative',
  '--diff-merges'
] as const

const SHARED_HISTORY_BARE_LONG = [
  '--oneline',
  '--all',
  '--branches',
  '--tags',
  '--remotes',
  '--first-parent',
  '--merges',
  '--no-merges',
  '--reverse',
  '--topo-order',
  '--date-order',
  '--author-date-order',
  '--ancestry-path',
  '--cherry',
  '--cherry-pick',
  '--cherry-mark',
  '--left-right',
  '--left-only',
  '--right-only',
  '--boundary',
  '--abbrev-commit',
  '--no-abbrev-commit',
  '--regexp-ignore-case',
  '--fixed-strings',
  '--extended-regexp',
  '--perl-regexp',
  '--invert-grep',
  '--all-match',
  '--parents',
  '--children',
  '--no-walk',
  '--not',
  '--pretty'
] as const

const SHARED_HISTORY_VALUE_LONG = [
  '--max-count',
  '--skip',
  '--since',
  '--after',
  '--until',
  '--before',
  '--author',
  '--committer',
  '--grep',
  '--min-parents',
  '--max-parents',
  '--glob',
  '--exclude',
  '--date'
] as const

const SHARED_HISTORY_OPTIONAL_VALUE_LONG = [
  '--branches',
  '--tags',
  '--remotes',
  '--abbrev',
  '--pretty',
  '--no-walk'
] as const

const OPERATION_SPECS: Record<GitInspectOperation, OperationOptionSpec> = {
  status: {
    bareLong: new Set([
      '--short',
      '--long',
      '--branch',
      '--show-stash',
      '--ahead-behind',
      '--no-ahead-behind',
      '--renames',
      '--no-renames',
      '--no-column',
      '--verbose',
      '--null',
      '--porcelain',
      '--untracked-files',
      '--ignored',
      '--ignore-submodules',
      '--column',
      '--find-renames'
    ]),
    valueLong: new Set(),
    optionalValueLong: new Set([
      '--porcelain',
      '--untracked-files',
      '--ignored',
      '--ignore-submodules',
      '--column',
      '--find-renames'
    ]),
    bareShort: new Set(['s', 'b', 'v', 'z', 'u']),
    valueShort: new Set(),
    shortPatterns: [/^-u(?:no|normal|all)?$/, /^-M(?:\d+%?)?$/]
  },
  branch: {
    bareLong: new Set([
      '--all',
      '--remotes',
      '--verbose',
      '--list',
      '--show-current',
      '--no-abbrev',
      '--color',
      '--no-color',
      '--column',
      '--no-column',
      '--ignore-case',
      '--omit-empty',
      '--abbrev'
    ]),
    valueLong: new Set(['--sort', '--format']),
    optionalValueLong: new Set(['--abbrev', '--color', '--column', '--list']),
    optionalSeparateValueLong: new Set([
      '--contains',
      '--no-contains',
      '--merged',
      '--no-merged',
      '--points-at'
    ]),
    bareShort: new Set(['a', 'r', 'v', 'i']),
    valueShort: new Set()
  },
  log: {
    bareLong: new Set([
      ...SHARED_HISTORY_BARE_LONG,
      ...SHARED_DIFF_BARE_LONG,
      '--graph',
      '--decorate',
      '--no-decorate',
      '--follow',
      '--simplify-by-decoration',
      '--full-history',
      '--dense',
      '--sparse',
      '--source',
      '--notes',
      '--no-notes',
      '--show-signature'
    ]),
    valueLong: new Set([
      ...SHARED_HISTORY_VALUE_LONG,
      ...SHARED_DIFF_VALUE_LONG,
      '--decorate-refs',
      '--decorate-refs-exclude'
    ]),
    optionalValueLong: new Set([
      ...SHARED_HISTORY_OPTIONAL_VALUE_LONG,
      ...SHARED_DIFF_OPTIONAL_VALUE_LONG,
      '--decorate',
      '--notes'
    ]),
    inlineValueLong: new Set(['--format']),
    bareShort: new Set(['p', 'u', 's', 'b', 'w', 'W', 'i', 'F', 'E', 'P', 'm', 'c', 'z', 'U']),
    valueShort: new Set(['n', 'S', 'G', 'L']),
    attachedValueShort: new Set(['S', 'G', 'L']),
    shortPatterns: [/^-\d+$/, /^-n\d+$/, /^-U\d+$/, /^-[MCB](?:\d+%?)?$/],
    pathValueLong: new Set(['--relative'])
  },
  grep: {
    bareLong: new Set([
      '--cached',
      '--untracked',
      '--exclude-standard',
      '--no-exclude-standard',
      '--text',
      '--ignore-case',
      '--word-regexp',
      '--invert-match',
      '--full-name',
      '--extended-regexp',
      '--basic-regexp',
      '--perl-regexp',
      '--fixed-strings',
      '--line-number',
      '--column',
      '--files-with-matches',
      '--name-only',
      '--files-without-match',
      '--only-matching',
      '--count',
      '--all-match',
      '--quiet',
      '--null',
      '--color',
      '--no-color',
      '--break',
      '--heading',
      '--show-function',
      '--function-context',
      '--and',
      '--or',
      '--not',
      '--no-textconv'
    ]),
    valueLong: new Set([
      '--regexp',
      '--max-depth',
      '--max-count',
      '--after-context',
      '--before-context',
      '--context',
      '--threads'
    ]),
    optionalValueLong: new Set(['--color']),
    bareShort: new Set([
      'a',
      'i',
      'I',
      'w',
      'v',
      'h',
      'H',
      'E',
      'G',
      'P',
      'F',
      'n',
      'l',
      'L',
      'o',
      'c',
      'q',
      'z',
      'p',
      'W'
    ]),
    valueShort: new Set(['e', 'm', 'A', 'B', 'C']),
    attachedValueShort: new Set(['e']),
    shortPatterns: [/^-[ABCm]\d+$/]
  },
  show: {
    bareLong: new Set([
      ...SHARED_DIFF_BARE_LONG,
      '--oneline',
      '--pretty',
      '--abbrev-commit',
      '--no-abbrev-commit',
      '--quiet',
      '--notes',
      '--no-notes',
      '--show-signature',
      '--first-parent',
      '--expand-tabs',
      '--no-expand-tabs'
    ]),
    valueLong: new Set([
      ...SHARED_DIFF_VALUE_LONG,
      '--date'
    ]),
    optionalValueLong: new Set([
      ...SHARED_DIFF_OPTIONAL_VALUE_LONG,
      '--pretty',
      '--notes',
      '--expand-tabs'
    ]),
    inlineValueLong: new Set(['--format']),
    bareShort: new Set(['p', 'u', 's', 'b', 'w', 'W', 'q', 'm', 'c', 'z', 'U']),
    valueShort: new Set(['S', 'G']),
    attachedValueShort: new Set(['S', 'G']),
    shortPatterns: [/^-U\d+$/, /^-[MCB](?:\d+%?)?$/],
    pathValueLong: new Set(['--relative'])
  },
  diff: {
    bareLong: new Set([
      ...SHARED_DIFF_BARE_LONG,
      '--cached',
      '--staged',
      '--exit-code',
      '--quiet',
      '--merge-base',
      '--base',
      '--ours',
      '--theirs',
      '--ita-invisible-in-index',
      '--reverse'
    ]),
    valueLong: new Set([...SHARED_DIFF_VALUE_LONG]),
    optionalValueLong: new Set([...SHARED_DIFF_OPTIONAL_VALUE_LONG]),
    bareShort: new Set(['p', 'u', 's', 'b', 'w', 'W', 'R', 'q', 'z', 'c', 'U', '0', '1', '2', '3']),
    valueShort: new Set(['S', 'G']),
    attachedValueShort: new Set(['S', 'G']),
    shortPatterns: [/^-U\d+$/, /^-[MCB](?:\d+%?)?$/],
    pathValueLong: new Set(['--relative'])
  },
  'merge-base': {
    bareLong: new Set([
      '--all',
      '--octopus',
      '--is-ancestor',
      '--independent',
      '--fork-point'
    ]),
    valueLong: new Set(),
    optionalValueLong: new Set(),
    bareShort: new Set(['a']),
    valueShort: new Set()
  },
  'rev-list': {
    bareLong: new Set([
      ...SHARED_HISTORY_BARE_LONG,
      '--count',
      '--objects',
      '--objects-edge',
      '--header',
      '--timestamp',
      '--quiet'
    ]),
    valueLong: new Set([...SHARED_HISTORY_VALUE_LONG]),
    optionalValueLong: new Set([...SHARED_HISTORY_OPTIONAL_VALUE_LONG]),
    inlineValueLong: new Set(['--format']),
    bareShort: new Set(['i', 'F', 'E', 'P', 'q']),
    valueShort: new Set(['n']),
    shortPatterns: [/^-\d+$/, /^-n\d+$/]
  },
  'rev-parse': {
    bareLong: new Set([
      '--verify',
      '--short',
      '--abbrev-ref',
      '--symbolic',
      '--symbolic-full-name',
      '--show-toplevel',
      '--show-prefix',
      '--show-cdup',
      '--show-superproject-working-tree',
      '--is-inside-git-dir',
      '--is-inside-work-tree',
      '--is-bare-repository',
      '--is-shallow-repository',
      '--git-dir',
      '--git-common-dir',
      '--absolute-git-dir',
      '--quiet',
      '--revs-only',
      '--no-revs',
      '--flags',
      '--no-flags',
      '--all',
      '--branches',
      '--tags',
      '--remotes',
      '--not'
    ]),
    valueLong: new Set(),
    optionalValueLong: new Set([
      '--short',
      '--abbrev-ref',
      '--branches',
      '--tags',
      '--remotes'
    ]),
    inlineValueLong: new Set([
      '--glob',
      '--exclude',
      '--disambiguate',
      '--since',
      '--after',
      '--until',
      '--before'
    ]),
    bareShort: new Set(['q']),
    valueShort: new Set()
  },
  'ls-files': {
    bareLong: new Set([
      '--cached',
      '--deleted',
      '--modified',
      '--others',
      '--ignored',
      '--stage',
      '--unmerged',
      '--killed',
      '--directory',
      '--no-empty-directory',
      '--eol',
      '--full-name',
      '--abbrev',
      '--exclude-standard',
      '--error-unmatch',
      '--deduplicate',
      '--sparse'
    ]),
    valueLong: new Set(['--exclude', '--format']),
    optionalValueLong: new Set(['--abbrev']),
    bareShort: new Set(['c', 'd', 'm', 'o', 'i', 's', 'u', 'k', 'z', 't', 'v', 'f']),
    valueShort: new Set(['x']),
    attachedValueShort: new Set(['x'])
  },
  'ls-tree': {
    bareLong: new Set([
      '--long',
      '--name-only',
      '--name-status',
      '--object-only',
      '--full-name',
      '--full-tree',
      '--abbrev'
    ]),
    valueLong: new Set(['--format']),
    optionalValueLong: new Set(['--abbrev']),
    bareShort: new Set(['d', 'r', 't', 'l', 'z']),
    valueShort: new Set()
  }
}

const BRANCH_LISTING_LONG_OPTIONS = new Set([
  '--show-current',
  '--list',
  '--all',
  '--remotes',
  '--verbose',
  '--contains',
  '--no-contains',
  '--merged',
  '--no-merged',
  '--points-at',
  '--format',
  '--sort'
])

const NARROW_SCOPE_BLOCKED_OPERATIONS = new Set<GitInspectOperation>([
  'branch',
  'merge-base',
  'rev-parse',
  'rev-list'
])

const ALLOWED_PATHSPEC_MAGIC = new Set(['top', 'literal', 'icase', 'glob', 'exclude'])

export function createGitInspectLocalTool(): LocalTool {
  return {
    name: 'git_inspect',
    description:
      'Run a host-allowlisted read-only Git inspection in the workspace. ' +
      'Use this in Plan mode for repository status, branches, history, revisions, diffs, merge bases, and file/tree listings. ' +
      'Use the grep operation for tracked-file content searches; do not pass another Git subcommand in args. ' +
      'Pass the Git subcommand as operation and its remaining arguments as args.',
    inputSchema: {
      type: 'object',
      properties: {
        operation: {
          type: 'string',
          enum: GIT_INSPECT_OPERATIONS
        },
        args: {
          type: 'array',
          items: { type: 'string' },
          maxItems: 128,
          description:
            'Arguments after the Git subcommand, for example ["--short", "--branch"], ["-n", "needle", "--", "src"], or ["production:package.json"].'
        }
      },
      required: ['operation'],
      additionalProperties: false
    },
    policy: 'auto',
    toolKind: 'tool_call',
    sideEffect: 'read-only',
    effects: {
      network: false,
      externalWrite: false,
      processExecution: true,
      guiAutomation: false
    },
    execute: async (input, context) => withToolBoundary(async () => {
      const operation = typeof input.operation === 'string' ? input.operation : ''
      if (!isGitInspectOperation(operation)) {
        return {
          output: { error: `unsupported read-only Git operation: ${operation || '(missing)'}` },
          isError: true
        }
      }
      const parsedArgs = parseGitInspectArgs(input.args)
      if (!parsedArgs.ok) {
        return { output: { error: parsedArgs.error }, isError: true }
      }
      const policyError = await gitInspectPolicyError(operation, parsedArgs.args, context)
      if (policyError) {
        return { output: { error: policyError }, isError: true }
      }

      const safetyFlags =
        operation === 'diff' || operation === 'show' || operation === 'log'
          ? ['--no-ext-diff', '--no-textconv']
          : operation === 'grep'
            ? ['--no-textconv']
            : []
      const commandArgs = [
        '--no-pager',
        '--no-optional-locks',
        '-c',
        'core.fsmonitor=false',
        '-c',
        'core.pager=cat',
        '-c',
        'diff.external=',
        '-c',
        'diff.textconv=',
        '-c',
        'gpg.program=',
        '-c',
        'gpg.openpgp.program=',
        '-c',
        'gpg.ssh.program=',
        '-c',
        'gpg.x509.program=',
        operation,
        ...safetyFlags,
        ...parsedArgs.args
      ]
      const result = await spawnCapture('git', commandArgs, {
        cwd: workspaceRoot(context.workspace),
        signal: context.abortSignal
      })
      const output = `${result.stdout}${result.stderr}`.trim()
      return {
        output: {
          command: ['git', operation, ...parsedArgs.args],
          cwd: workspaceRoot(context.workspace),
          exit_code: result.exitCode,
          output,
          output_truncated: result.outputTruncated
        },
        isError: result.exitCode !== 0
      }
    })
  }
}

function isGitInspectOperation(value: string): value is GitInspectOperation {
  return (GIT_INSPECT_OPERATIONS as readonly string[]).includes(value)
}

function parseGitInspectArgs(
  value: unknown
): { ok: true; args: string[] } | { ok: false; error: string } {
  if (value === undefined) return { ok: true, args: [] }
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    return { ok: false, error: 'args must be an array of strings' }
  }
  if (value.length > 128) return { ok: false, error: 'args may contain at most 128 entries' }
  const args = value as string[]
  if (args.some((arg) => arg.includes('\0'))) {
    return { ok: false, error: 'Git inspection arguments cannot contain NUL bytes' }
  }
  if (args.reduce((total, arg) => total + arg.length, 0) > 16_384) {
    return { ok: false, error: 'Git inspection arguments are too large' }
  }
  return { ok: true, args }
}

async function gitInspectPolicyError(
  operation: GitInspectOperation,
  args: readonly string[],
  context: ToolHostContext
): Promise<string | null> {
  const spec = OPERATION_SPECS[operation]
  const preDashPositionals: string[] = []
  const postDashPositionals: string[] = []
  const optionPathsToValidate: string[] = []
  let afterDoubleDash = false
  let hasExplicitGrepPattern = false
  let hasBranchListingOption = false
  let hasBranchListFlag = false
  let hasBranchShowCurrent = false
  let hasLineRangeOption = false
  let hasStatusVerboseOrMeta = false
  let hasPickaxeAll = false

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!
    if (afterDoubleDash) {
      postDashPositionals.push(arg)
      continue
    }
    if (arg === '--') {
      afterDoubleDash = true
      continue
    }
    if (!arg.startsWith('-')) {
      preDashPositionals.push(arg)
      continue
    }
    if (arg === '-') {
      return `Git argument is not allowed in read-only inspection: ${arg}`
    }
    if (arg.startsWith('--')) {
      const equalsIndex = arg.indexOf('=')
      const optionName = equalsIndex >= 0 ? arg.slice(0, equalsIndex) : arg
      const hasInlineValue = equalsIndex >= 0
      const inlineValue = hasInlineValue ? arg.slice(equalsIndex + 1) : undefined

      if (spec.optionalSeparateValueLong?.has(optionName)) {
        if (operation === 'branch' && BRANCH_LISTING_LONG_OPTIONS.has(optionName)) {
          hasBranchListingOption = true
        }
        if (!hasInlineValue) {
          const next = args[index + 1]
          if (next !== undefined && !next.startsWith('-')) {
            index += 1
          }
        }
        continue
      }

      if (hasInlineValue) {
        if (
          !spec.valueLong.has(optionName) &&
          !spec.optionalValueLong.has(optionName) &&
          !spec.inlineValueLong?.has(optionName)
        ) {
          return `Git argument is not allowed in read-only inspection: ${arg}`
        }
        if (spec.pathValueLong?.has(optionName) && inlineValue) {
          optionPathsToValidate.push(inlineValue)
        }
      } else if (spec.bareLong.has(optionName)) {
        // Bare flag takes precedence over valueLong so optional-value options
        // such as `--pretty` and `--unified` never consume the next argument.
      } else if (spec.valueLong.has(optionName)) {
        const next = args[index + 1]
        if (next === undefined) {
          return `Git argument requires a value: ${optionName}`
        }
        if (spec.pathValueLong?.has(optionName) && next) {
          optionPathsToValidate.push(next)
        }
        index += 1
      } else if (spec.inlineValueLong?.has(optionName)) {
        return `Git argument requires an inline value (${optionName}=<value>): ${optionName}`
      } else {
        return `Git argument is not allowed in read-only inspection: ${arg}`
      }

      if (operation === 'grep' && optionName === '--regexp') {
        hasExplicitGrepPattern = true
      }
      if (operation === 'status' && (optionName === '--verbose' || optionName === '--show-stash')) {
        hasStatusVerboseOrMeta = true
      }
      if (optionName === '--pickaxe-all') {
        hasPickaxeAll = true
      }
      if (operation === 'branch') {
        if (BRANCH_LISTING_LONG_OPTIONS.has(optionName)) hasBranchListingOption = true
        if (optionName === '--list') hasBranchListFlag = true
        if (optionName === '--show-current') hasBranchShowCurrent = true
      }
      continue
    }

    // Short option (`-x`, `-xyz`, or explicitly allowlisted attached pattern).
    const body = arg.slice(1)
    if (spec.shortPatterns?.some((pattern) => pattern.test(arg))) {
      continue
    }
    if (body.length > 1 && spec.attachedValueShort?.has(body[0]!)) {
      const flag = body[0]!
      const attachedValue = body.slice(1)
      if (operation === 'grep' && flag === 'e') {
        hasExplicitGrepPattern = true
      }
      if (operation === 'log' && flag === 'L') {
        const lineRangePath = extractLineRangePath(attachedValue)
        if (!lineRangePath) {
          return `Git argument is not allowed in read-only inspection: ${arg}`
        }
        hasLineRangeOption = true
        optionPathsToValidate.push(lineRangePath)
      }
      continue
    }
    if (body.length === 1 && spec.valueShort.has(body)) {
      const next = args[index + 1]
      if (next === undefined) {
        return `Git argument requires a value: ${arg}`
      }
      if (operation === 'grep' && body === 'e') {
        hasExplicitGrepPattern = true
      }
      if (operation === 'log' && body === 'L') {
        const lineRangePath = extractLineRangePath(next)
        if (!lineRangePath) {
          return `Git argument is not allowed in read-only inspection: ${arg} ${next}`
        }
        hasLineRangeOption = true
        optionPathsToValidate.push(lineRangePath)
      }
      index += 1
      continue
    }
    const chars = [...body]
    if (chars.length === 0 || chars.some((ch) => !spec.bareShort.has(ch))) {
      return `Git argument is not allowed in read-only inspection: ${arg}`
    }
    if (operation === 'status' && chars.includes('v')) {
      hasStatusVerboseOrMeta = true
    }
    if (operation === 'branch' && chars.some((ch) => ch === 'a' || ch === 'r' || ch === 'v')) {
      hasBranchListingOption = true
    }
  }

  try {
    const resolvedRoot = await resolveExistingWorkspaceRoot(context.workspace)
    const narrowReadScope = hasNarrowReadScope(context, resolvedRoot)
    if (narrowReadScope) {
      if (NARROW_SCOPE_BLOCKED_OPERATIONS.has(operation)) {
        return `git ${operation} is not allowed under restricted delegated read scopes`
      }
      if (operation === 'status' && hasStatusVerboseOrMeta) {
        return 'git status --verbose/-v and --show-stash are not allowed under restricted delegated read scopes'
      }
      if (hasPickaxeAll) {
        return 'Git argument --pickaxe-all is not allowed under restricted delegated read scopes'
      }
      const toplevelError = await assertGitToplevelMatchesWorkspace(resolvedRoot, context)
      if (toplevelError) return toplevelError
    }

    if (operation === 'branch') {
      if (args.length === 0) return null
      if (!hasBranchListingOption) {
        return 'git branch requires a listing option in read-only inspection'
      }
      if ((preDashPositionals.length > 0 || postDashPositionals.length > 0) &&
        (!hasBranchListFlag || hasBranchShowCurrent)) {
        return 'git branch positional arguments require --list in read-only inspection'
      }
      return null
    }

    for (const optionPath of optionPathsToValidate) {
      await validateGitLiteralPath(optionPath, optionPath, context)
    }
    for (const operand of postDashPositionals) {
      await validateGitPathOperand(operand, context)
    }
    if (operation === 'status' || operation === 'ls-files') {
      for (const operand of preDashPositionals) {
        await validateGitPathOperand(operand, context)
      }
    } else if (operation === 'ls-tree') {
      for (const [idx, operand] of preDashPositionals.entries()) {
        if (idx === 0) {
          await validateGitRevOperand(operand, context, resolvedRoot)
        } else {
          await validateGitPathOperand(operand, context)
        }
      }
    } else if (operation === 'grep') {
      let skippedImplicitPattern = hasExplicitGrepPattern
      for (const operand of preDashPositionals) {
        if (operand === '(' || operand === ')') continue
        if (!skippedImplicitPattern) {
          skippedImplicitPattern = true
          continue
        }
        await validateGitRevOrPathOperand(operand, context, resolvedRoot)
      }
    } else if (operation === 'merge-base' || operation === 'rev-parse') {
      for (const operand of preDashPositionals) {
        await validateGitRevOperand(operand, context, resolvedRoot)
      }
    } else {
      // diff, log, show, rev-list
      for (const operand of preDashPositionals) {
        await validateGitRevOrPathOperand(operand, context, resolvedRoot)
      }
    }

    if (narrowReadScope) {
      const hasPositivePostDash = postDashPositionals.some((operand) => !isExcludePathspec(operand))
      if (operation === 'status' || operation === 'ls-files') {
        const hasPositive = [...preDashPositionals, ...postDashPositionals]
          .some((operand) => !isExcludePathspec(operand))
        if (!hasPositive) {
          return `git ${operation} requires at least one explicit path operand within allowedReadPaths`
        }
      } else if (operation === 'ls-tree') {
        const hasPositivePath = [...preDashPositionals.slice(1), ...postDashPositionals]
          .some((operand) => !isExcludePathspec(operand))
        const scopedTree = preDashPositionals.length === 1 && extractColonPath(preDashPositionals[0]!) !== null
        if (!hasPositivePath && !scopedTree) {
          return 'git ls-tree requires an explicit path operand within allowedReadPaths'
        }
      } else if (operation === 'grep' || operation === 'diff') {
        if (!hasPositivePostDash) {
          return `git ${operation} requires explicit pathspecs after "--" within allowedReadPaths`
        }
      } else if (operation === 'log') {
        if (!hasPositivePostDash && !hasLineRangeOption) {
          return 'git log requires explicit pathspecs after "--" or -L within allowedReadPaths'
        }
      } else if (operation === 'show') {
        const allColonPaths = preDashPositionals.length > 0 &&
          preDashPositionals.every((operand) => extractColonPath(operand) !== null)
        if (!hasPositivePostDash && !allColonPaths) {
          return 'git show requires explicit pathspecs after "--" or scoped <rev>:<path> operands within allowedReadPaths'
        }
      }
    }
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }

  return null
}

function hasNarrowReadScope(
  context: ToolHostContext,
  resolvedRoot: { lexicalRoot: string; physicalRoot: string }
): boolean {
  if (context.allowedReadPaths === undefined) return false
  return !pathAllowedByScopes(resolvedRoot.lexicalRoot, context.workspace, context.allowedReadPaths)
}

async function assertGitToplevelMatchesWorkspace(
  resolvedRoot: { lexicalRoot: string; physicalRoot: string },
  context: ToolHostContext
): Promise<string | null> {
  const result = await spawnCapture(
    'git',
    ['--no-pager', '--no-optional-locks', '-c', 'core.fsmonitor=false', 'rev-parse', '--show-toplevel'],
    { cwd: workspaceRoot(context.workspace), signal: context.abortSignal }
  )
  const rawToplevel = result.stdout.trim()
  if (result.exitCode !== 0 || !rawToplevel) {
    return 'git_inspect requires the workspace root to match the Git repository root under restricted read scopes'
  }
  const physicalToplevel = await resolvePathThroughSymlinks(rawToplevel)
  if (!sameFilesystemPath(physicalToplevel, resolvedRoot.physicalRoot)) {
    return 'git_inspect requires the workspace root to match the Git repository root under restricted read scopes'
  }
  return null
}

function isExcludePathspec(raw: string): boolean {
  if (raw.startsWith(':(')) {
    const closeIndex = raw.indexOf(')')
    if (closeIndex < 0) return false
    return raw
      .slice(2, closeIndex)
      .split(',')
      .some((token) => token.trim() === 'exclude')
  }
  if (raw.startsWith(':')) {
    for (let index = 1; index < raw.length; index += 1) {
      const ch = raw[index]!
      if (ch === '!' || ch === '^') return true
      if (ch === '/') continue
      break
    }
  }
  return false
}

function extractLineRangePath(spec: string): string | null {
  const winDriveMatch = /:([A-Za-z]:[\\/].*)$/.exec(spec)
  if (winDriveMatch && winDriveMatch.index > 0) return winDriveMatch[1]!
  const colonIndex = spec.lastIndexOf(':')
  if (colonIndex <= 0 || colonIndex === spec.length - 1) return null
  return spec.slice(colonIndex + 1)
}

function isWindowsDriveOrUncPath(value: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(value) || value.startsWith('\\\\')
}

function isExplicitPathLike(value: string): boolean {
  return (
    isAbsolute(value) ||
    isWindowsDriveOrUncPath(value) ||
    value === '.' ||
    value === '..' ||
    value.startsWith('./') ||
    value.startsWith('../') ||
    value.startsWith('.\\') ||
    value.startsWith('..\\') ||
    /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(value)
  )
}

function extractColonPath(operand: string): string | null {
  if (isWindowsDriveOrUncPath(operand)) return null
  const stageMatch = /^:[0-3]:(.*)$/.exec(operand)
  if (stageMatch) return stageMatch[1] ?? ''
  if (operand.startsWith(':')) {
    if (
      operand.startsWith(':(') ||
      operand.startsWith('::') ||
      operand.startsWith(':!') ||
      operand.startsWith(':^') ||
      operand.startsWith(':/')
    ) {
      return null
    }
    return operand.slice(1)
  }
  for (let index = 0; index < operand.length; index += 1) {
    const ch = operand[index]
    if (ch === '^' && operand[index + 1] === '{') {
      const closeIndex = operand.indexOf('}', index + 2)
      if (closeIndex < 0) {
        throw new Error(`Git argument is not allowed in read-only inspection: ${operand}`)
      }
      index = closeIndex
      continue
    }
    if (ch === '@' && operand[index + 1] === '{') {
      let depth = 1
      let cursor = index + 2
      while (cursor < operand.length && depth > 0) {
        if (operand[cursor] === '{') depth += 1
        else if (operand[cursor] === '}') depth -= 1
        cursor += 1
      }
      if (depth !== 0) {
        throw new Error(`Git argument is not allowed in read-only inspection: ${operand}`)
      }
      index = cursor - 1
      continue
    }
    if (ch === ':') return operand.slice(index + 1)
  }
  return null
}

function stripGitPathspecMagic(raw: string): string {
  if (raw.startsWith(':(')) {
    const closeIndex = raw.indexOf(')')
    if (closeIndex < 0) {
      throw new Error(`Git argument is not allowed in read-only inspection: ${raw}`)
    }
    const tokens = raw
      .slice(2, closeIndex)
      .split(',')
      .map((token) => token.trim())
      .filter(Boolean)
    if (tokens.some((token) => !ALLOWED_PATHSPEC_MAGIC.has(token))) {
      throw new Error(`Git argument is not allowed in read-only inspection: ${raw}`)
    }
    return raw.slice(closeIndex + 1) || '.'
  }
  if (raw.startsWith(':')) {
    let index = 1
    const seen = new Set<string>()
    while (index < raw.length) {
      const ch = raw[index]!
      if (ch === '/' || ch === '!' || ch === '^') {
        const kind = ch === '^' ? '!' : ch
        if (seen.has(kind)) {
          throw new Error(`Git argument is not allowed in read-only inspection: ${raw}`)
        }
        seen.add(kind)
        index += 1
        continue
      }
      break
    }
    if (raw[index] === ':') {
      index += 1
    } else if (index === 1) {
      throw new Error(`Git argument is not allowed in read-only inspection: ${raw}`)
    }
    return raw.slice(index) || '.'
  }
  return raw || '.'
}

async function validateGitLiteralPath(
  pathPart: string,
  raw: string,
  context: ToolHostContext
): Promise<void> {
  if (process.platform !== 'win32' && isWindowsDriveOrUncPath(pathPart)) {
    throw new Error(`path escapes the workspace root: ${raw}`)
  }
  await resolveWorkspacePath(pathPart, context, { enforceWorkspaceBoundary: true })
}

async function validateGitPathOperand(raw: string, context: ToolHostContext): Promise<void> {
  const pathPart = stripGitPathspecMagic(raw)
  await validateGitLiteralPath(pathPart, raw, context)
}

async function validateGitRevOperand(
  operand: string,
  context: ToolHostContext,
  resolvedRoot: { lexicalRoot: string; physicalRoot: string }
): Promise<void> {
  if (isExplicitPathLike(operand)) {
    await validateGitPathOperand(operand, context)
    return
  }
  const colonPath = extractColonPath(operand)
  if (colonPath !== null) {
    await validateGitLiteralPath(colonPath || '.', operand, context)
    return
  }
  const lexicalCandidate = resolve(resolvedRoot.lexicalRoot, operand)
  const physicalCandidate = await resolvePathThroughSymlinks(lexicalCandidate)
  if (!isPathInsideOrEqual(resolvedRoot.physicalRoot, physicalCandidate)) {
    throw new Error(`path escapes the workspace root: ${operand}`)
  }
}

async function validateGitRevOrPathOperand(
  operand: string,
  context: ToolHostContext,
  resolvedRoot: { lexicalRoot: string; physicalRoot: string }
): Promise<void> {
  if (operand.startsWith(':')) {
    const stageMatch = /^:[0-3]:(.*)$/.exec(operand)
    if (stageMatch) {
      await validateGitLiteralPath(stageMatch[1] || '.', operand, context)
      return
    }
    if (
      operand.startsWith(':(') ||
      operand.startsWith('::') ||
      operand.startsWith(':/') ||
      operand.startsWith(':!') ||
      operand.startsWith(':^')
    ) {
      await validateGitPathOperand(operand, context)
      return
    }
    const rest = operand.slice(1)
    if (!rest) {
      await validateGitLiteralPath('.', operand, context)
      return
    }
    if (/^[^\p{L}\p{N}._-]/u.test(rest)) {
      throw new Error(`Git argument is not allowed in read-only inspection: ${operand}`)
    }
    await validateGitLiteralPath(rest, operand, context)
    return
  }
  if (isExplicitPathLike(operand)) {
    await validateGitPathOperand(operand, context)
    return
  }
  const colonPath = extractColonPath(operand)
  if (colonPath !== null) {
    await validateGitLiteralPath(colonPath || '.', operand, context)
    return
  }
  const lexicalCandidate = resolve(resolvedRoot.lexicalRoot, operand)
  const existsOnDisk = await lstat(lexicalCandidate).then(() => true, () => false)
  if (existsOnDisk) {
    await validateGitLiteralPath(operand, operand, context)
    return
  }
  const physicalCandidate = await resolvePathThroughSymlinks(lexicalCandidate)
  if (!isPathInsideOrEqual(resolvedRoot.physicalRoot, physicalCandidate)) {
    throw new Error(`path escapes the workspace root: ${operand}`)
  }
}
