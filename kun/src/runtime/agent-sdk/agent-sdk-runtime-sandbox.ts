import { existsSync, lstatSync, readlinkSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import type { ToolApprovalDecision } from './sdk-options-builder.js'
import type { SdkTurnContext } from './agent-sdk-runtime-contracts.js'

const SDK_COMMAND_TOOLS = new Set(['Bash'])
const SDK_WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit'])
const SDK_READ_PATH_TOOLS = new Set(['Read', 'Glob', 'Grep', 'NotebookRead'])
const SDK_NON_PATH_TOOLS = new Set(['WebSearch', 'WebFetch'])
const SDK_PATH_KEYS = ['file_path', 'path', 'notebook_path'] as const
type SdkPathKey = (typeof SDK_PATH_KEYS)[number]
const SDK_REQUIRED_PATH_KEY: Partial<Record<string, SdkPathKey>> = {
  Write: 'file_path',
  Edit: 'file_path',
  MultiEdit: 'file_path',
  NotebookEdit: 'notebook_path',
  Read: 'file_path',
  NotebookRead: 'notebook_path'
}
const SDK_CANONICAL_PATH_KEY: Partial<Record<string, SdkPathKey>> = {
  ...SDK_REQUIRED_PATH_KEY,
  Glob: 'path',
  Grep: 'path'
}
const KUN_BRIDGED_TOOL_PREFIX = 'mcp__kun__'

export function decideSdkBuiltinSandbox(
  toolName: string,
  input: Record<string, unknown>,
  context: Pick<SdkTurnContext, 'workspace' | 'additionalWorkspaces' | 'sandboxMode' | 'planMode' | 'allowSdkBuiltins' | 'reasoningEffort' | 'gateway'>
): ToolApprovalDecision | null {
  if (context.planMode && !toolName.startsWith(KUN_BRIDGED_TOOL_PREFIX)) {
    return denySandbox(`tool ${toolName} is blocked because Plan mode only allows Kun-gated read-only tools and create_plan`)
  }
  if (context.allowSdkBuiltins === false && !toolName.startsWith(KUN_BRIDGED_TOOL_PREFIX)) {
    return denySandbox(`tool ${toolName} is blocked; this turn only allows Kun-gated tools`)
  }
  const mode = context.sandboxMode ?? 'danger-full-access'
  if (toolName === 'Workflow' && context.reasoningEffort === 'ultracode' && !context.gateway) {
    if (mode !== 'danger-full-access' && typeof input.scriptPath === 'string' &&
      !isPathInsideAnyWorkspace(input.scriptPath, context.workspace, context.additionalWorkspaces)) {
      return denySandbox('Workflow scriptPath is limited to the workspace sandbox')
    }
    return null
  }
  if (!isKnownSdkTool(toolName)) {
    return denySandbox(`tool ${toolName} is blocked because it is not in kun's SDK tool allowlist`)
  }
  if (mode === 'danger-full-access') return null

  if (SDK_COMMAND_TOOLS.has(toolName)) {
    if (mode === 'workspace-write') return null
    return denySandbox(`tool ${toolName} is blocked because the "${mode}" sandbox mode does not run host shell commands`)
  }

  if (SDK_WRITE_TOOLS.has(toolName)) {
    if (mode === 'read-only') return denySandbox(`tool ${toolName} is blocked by the read-only sandbox`)
    if (mode === 'external-sandbox') {
      return denySandbox(`tool ${toolName} is blocked because external-sandbox does not allow SDK file mutation`)
    }
    const extracted = extractSdkInputPaths(toolName, input)
    if (!extracted.ok) {
      return denySandbox(`tool ${toolName} is blocked because no workspace path was provided`)
    }
    const requiredKey = SDK_REQUIRED_PATH_KEY[toolName]
    if (
      extracted.entries.length === 0
      || (requiredKey && !extracted.entries.some((entry) => entry.key === requiredKey))
    ) {
      return denySandbox(`tool ${toolName} is blocked because no workspace path was provided`)
    }
    for (const entry of extracted.entries) {
      if (!isPathInsideAnyWorkspace(entry.value, context.workspace, context.additionalWorkspaces)) {
        return denySandbox(`tool ${toolName} is limited to the workspace sandbox: ${entry.value}`)
      }
    }
  }

  if (SDK_READ_PATH_TOOLS.has(toolName)) {
    // Glob defaults `path` to the SDK cwd, but its required `pattern` can
    // itself carry an absolute path or `..` traversal. Treat it as a path
    // selector before accepting the otherwise cwd-scoped request.
    if (toolName === 'Glob' && !isWorkspaceGlobPattern(input.pattern)) {
      return denySandbox(`tool ${toolName} is limited to workspace glob patterns`)
    }
    const extracted = extractSdkInputPaths(toolName, input)
    if (!extracted.ok) {
      return denySandbox(`tool ${toolName} is blocked because no workspace path was provided`)
    }
    const requiredKey = SDK_REQUIRED_PATH_KEY[toolName]
    if (requiredKey && !extracted.entries.some((entry) => entry.key === requiredKey)) {
      return denySandbox(`tool ${toolName} is blocked because no workspace path was provided`)
    }
    for (const entry of extracted.entries) {
      if (!isPathInsideAnyWorkspace(entry.value, context.workspace, context.additionalWorkspaces)) {
        return denySandbox(`tool ${toolName} is limited to workspace paths: ${entry.value}`)
      }
    }
  }

  return null
}

function isPathInsideAnyWorkspace(
  path: string,
  workspace: string,
  additionalWorkspaces: readonly string[] | undefined
): boolean {
  if (isPathInsideWorkspace(path, workspace)) return true
  return (additionalWorkspaces ?? []).some((root) => existsSync(workspaceAbsoluteRoot(root)) && isPathInsideWorkspace(path, root))
}

function workspaceAbsoluteRoot(workspace: string): string {
  return isAbsolute(workspace) ? resolve(workspace) : resolve(process.cwd(), workspace)
}

function denySandbox(message: string): ToolApprovalDecision {
  return { allow: false, message }
}

function isKnownSdkTool(toolName: string): boolean {
  return SDK_COMMAND_TOOLS.has(toolName) ||
    SDK_WRITE_TOOLS.has(toolName) ||
    SDK_READ_PATH_TOOLS.has(toolName) ||
    SDK_NON_PATH_TOOLS.has(toolName) ||
    toolName.startsWith(KUN_BRIDGED_TOOL_PREFIX)
}

function extractSdkInputPaths(
  toolName: string,
  input: Record<string, unknown>
): { ok: true; entries: Array<{ key: SdkPathKey; value: string }> } | { ok: false } {
  const canonical = SDK_CANONICAL_PATH_KEY[toolName]
  const orderedKeys: SdkPathKey[] = canonical
    ? [canonical, ...SDK_PATH_KEYS.filter((key) => key !== canonical)]
    : [...SDK_PATH_KEYS]
  const entries: Array<{ key: SdkPathKey; value: string }> = []
  for (const key of orderedKeys) {
    const raw = input[key]
    if (raw === undefined || raw === null) continue
    if (typeof raw !== 'string') return { ok: false }
    const trimmed = raw.trim()
    if (trimmed) entries.push({ key, value: trimmed })
  }
  return { ok: true, entries }
}

function isWorkspaceGlobPattern(value: unknown): boolean {
  if (typeof value !== 'string' || !value.trim()) return false
  const pattern = value.trim()
  // Check both host-native and Windows/UNC absolute forms. A persisted SDK
  // transcript can be replayed on another platform, so native isAbsolute()
  // alone is not sufficient for rejecting a dangerous path selector.
  if (isAbsolute(pattern) || /^(?:[a-z]:[\\/]|[\\/]{2})/i.test(pattern)) return false
  // Glob supports braces, so reject traversal segments both as path components
  // and as alternatives such as `{src,..}`. A literal `foo..bar` remains valid.
  return !/(^|[\\/{,])\.\.(?=$|[\\/},])/.test(pattern)
}

function isPathInsideWorkspace(inputPath: string, workspace: string): boolean {
  const configuredRoot = workspace.trim()
  if (!configuredRoot) return false

  try {
    const lexicalRoot = isAbsolute(configuredRoot)
      ? resolve(configuredRoot)
      : resolve(process.cwd(), configuredRoot)
    const lexicalCandidate = isAbsolute(inputPath) ? resolve(inputPath) : resolve(lexicalRoot, inputPath)

    // A missing cwd will be rejected by the SDK before any tool executes. Keep
    // the lexical check for that invalid configuration, while requiring real
    // filesystem containment whenever the workspace exists.
    if (!existsSync(lexicalRoot)) {
      return isDescendantOrSame(lexicalRoot, lexicalCandidate)
    }

    const root = realpathSync(lexicalRoot)
    let candidate: string
    if (!isAbsolute(inputPath)) {
      if (!isDescendantOrSame(lexicalRoot, lexicalCandidate)) return false
      candidate = resolve(root, inputPath)
    } else if (isDescendantOrSame(lexicalRoot, lexicalCandidate)) {
      // Translate absolute paths rooted at a symlinked lexicalRoot (e.g.
      // `/tmp/ws/file.ts` -> `/private/tmp/ws/file.ts` on macOS) into `root`.
      const relFromLexical = relative(lexicalRoot, lexicalCandidate)
      candidate = relFromLexical ? resolve(root, relFromLexical) : root
    } else {
      candidate = lexicalCandidate
    }
    if (!isDescendantOrSame(root, candidate)) return false

    // `resolve` only proves lexical containment. Follow every symlink —
    // including dangling symlinks — so `/workspace/link/outside.txt` and
    // `/workspace/dangling-to-outside` cannot escape when targets do not exist.
    const resolvedTarget = resolvePathThroughSymlinksSync(candidate)
    return resolvedTarget !== null && isDescendantOrSame(root, resolvedTarget)
  } catch {
    return false
  }
}

function safeRealpathSync(target: string): string | null {
  try {
    return realpathSync(target)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return null
    throw error
  }
}

function isSymlinkSync(target: string): boolean {
  try {
    return lstatSync(target).isSymbolicLink()
  } catch {
    return false
  }
}

function resolvePathThroughSymlinksSync(lexicalPath: string, depth = 0): string | null {
  if (depth > 40) return null
  const direct = safeRealpathSync(lexicalPath)
  if (direct !== null) return direct

  const segments: string[] = []
  let current = lexicalPath
  for (let i = 0; i < 128 && current !== dirname(current); i += 1) {
    const resolved = safeRealpathSync(current)
    if (resolved !== null) {
      return segments.length > 0 ? resolve(resolved, ...segments) : resolved
    }
    if (isSymlinkSync(current)) {
      const linkTarget = readlinkSync(current)
      const resolvedParent = safeRealpathSync(dirname(current)) ?? dirname(current)
      const followed = isAbsolute(linkTarget)
        ? resolve(linkTarget)
        : resolve(resolvedParent, linkTarget)
      const rejoined = segments.length > 0 ? resolve(followed, ...segments) : followed
      return resolvePathThroughSymlinksSync(rejoined, depth + 1)
    }
    segments.unshift(basename(current))
    current = dirname(current)
  }
  const rootResolved = safeRealpathSync(current)
  if (rootResolved === null) return null
  return segments.length > 0 ? resolve(rootResolved, ...segments) : rootResolved
}

function isDescendantOrSame(root: string, candidate: string): boolean {
  const rel = relative(root, candidate)
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
}
