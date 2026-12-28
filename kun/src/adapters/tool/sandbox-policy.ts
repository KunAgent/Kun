import { watchImplementationPath } from '../../contracts/watch-files.js'
import { dirname, isAbsolute, relative, resolve } from 'node:path'
import type { BigIntStats } from 'node:fs'
import { stat } from 'node:fs/promises'
import {
  DEFAULT_SANDBOX_MODE,
  SandboxModeSchema,
  type SandboxMode
} from '../../contracts/policy.js'
import type {
  ApprovedExternalWriteTarget,
  ToolCallLike,
  ToolHostContext,
  ToolProviderKind,
  ToolProviderPolicy
} from '../../ports/tool-host.js'
import type { LocalTool } from './local-tool-host.js'
import { isSharedAttachmentCachePath } from '../../attachments/shared-attachment-content.js'
import {
  isPathInsideOrEqual,
  resolveExistingWorkspaceRoot,
  resolvePathThroughSymlinks,
  sameFilesystemPath,
  workspaceRoot
} from './workspace-path.js'

export type SandboxBlock = {
  code: 'sandbox_read_only' | 'sandbox_command_blocked' | 'sandbox_write_blocked'
  message: string
}

const WORKSPACE_APPROVAL_COMMAND_TOOLS = new Set(['bash', 'background_shell'])

// Tool safety is a shared runtime contract. Client surfaces may differ in how
// they render an approval, but GUI and TUI must never receive different
// sandbox or approval behavior for the same tool and thread policy.
export function isWorkspaceApprovalCommandTool(
  tool: Pick<LocalTool, 'toolKind' | 'name'>
): boolean {
  return tool.toolKind === 'command_execution' &&
    WORKSPACE_APPROVAL_COMMAND_TOOLS.has(tool.name)
}

/** An unattended room grant covers these built-in file reads, not other approval-free or same-named tools. */
export function isUnattendedRoomRead(tool: LocalTool, provider: Pick<ToolProviderPolicy, 'id' | 'kind'>, context: ToolHostContext): boolean {
  return context.roomStepKind === 'discussion' && context.sandboxMode === 'read-only' &&
    context.allowHostReads !== true && context.allowedReadPaths !== undefined &&
    context.unattendedRoomReads?.some((name) => name === tool.name) === true &&
    provider.id === 'builtin' && provider.kind === 'built-in' &&
    tool.policy === 'auto' && tool.toolKind === 'tool_call' && tool.sideEffect === 'read-only' &&
    !tool.requiresExplicitApproval && !tool.requiresApprovalInFullAccess
}

/**
 * Resolve exact external targets that an opted-in file tool wants to mutate.
 * The physical targets captured here are compared again immediately before the
 * tool writes, closing approval-prompt symlink/junction redirection.
 */
export async function externalWriteTargetsForApproval(
  tool: Pick<LocalTool, 'toolKind' | 'externalWritePathArguments'>,
  call: Pick<ToolCallLike, 'arguments'>,
  context: Pick<ToolHostContext, 'workspace' | 'additionalWorkspaces' | 'sandboxMode'>
): Promise<ApprovedExternalWriteTarget[]> {
  if (
    tool.toolKind !== 'file_change' ||
    effectiveSandboxMode(context) !== 'workspace-write' ||
    !tool.externalWritePathArguments?.length
  ) {
    return []
  }

  const roots = await resolvedWorkspaceRoots(context)
  const lexicalRoot = roots[0]!.lexicalRoot
  const externalTargets: ApprovedExternalWriteTarget[] = []
  for (const argumentName of tool.externalWritePathArguments) {
    const value = call.arguments[argumentName]
    if (typeof value !== 'string' || !value.trim()) continue
    const lexicalTarget = isAbsolute(value) ? resolve(value) : resolve(lexicalRoot, value)
    const physicalTarget = await resolvePathThroughSymlinks(lexicalTarget)
    if (
      !roots.some((root) => isPathInsideOrEqual(root.physicalRoot, physicalTarget)) &&
      !externalTargets.some((target) => sameFilesystemPath(target.path, physicalTarget))
    ) {
      let targetStats: BigIntStats
      try {
        targetStats = await stat(physicalTarget, { bigint: true })
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          throw new Error(
            `external write approval requires an existing regular file: ${physicalTarget}`
          )
        }
        throw error
      }
      if (!targetStats.isFile() || targetStats.ino === 0n) {
        throw new Error(
          `external write approval requires a regular file with a stable identity: ${physicalTarget}`
        )
      }
      if (targetStats.nlink !== 1n) {
        throw new Error(
          `external write approval requires a file with exactly one hard link: ${physicalTarget}`
        )
      }
      const parentStats = await stat(dirname(physicalTarget), { bigint: true })
      if (!parentStats.isDirectory() || parentStats.ino === 0n) {
        throw new Error(
          `external write approval requires a parent directory with a stable identity: ${physicalTarget}`
        )
      }
      const confirmedTarget = await resolvePathThroughSymlinks(lexicalTarget)
      if (!sameFilesystemPath(confirmedTarget, physicalTarget)) {
        throw new Error(`external write target changed while preparing approval: ${physicalTarget}`)
      }
      externalTargets.push({
        path: physicalTarget,
        device: targetStats.dev,
        inode: targetStats.ino,
        parentDevice: parentStats.dev,
        parentInode: parentStats.ino
      })
    }
  }
  return externalTargets
}

export function effectiveSandboxMode(
  context?: Pick<ToolHostContext, 'sandboxMode'>
): SandboxMode {
  const parsed = SandboxModeSchema.safeParse(context?.sandboxMode)
  return parsed.success ? parsed.data : DEFAULT_SANDBOX_MODE
}

export function isToolAdvertisedInSandbox(
  tool: Pick<LocalTool, 'toolKind' | 'name'>,
  context?: Pick<ToolHostContext, 'sandboxMode' | 'allowedReadPaths' | 'allowedWritePaths'>,
  provider?: { kind: ToolProviderKind }
): boolean {
  if (!context) return true
  return sandboxBlockForTool(tool, context, provider) === null
}

export function sandboxBlockForTool(
  tool: Pick<LocalTool, 'toolKind' | 'name'>,
  context: Pick<ToolHostContext, 'sandboxMode' | 'allowedReadPaths' | 'allowedWritePaths'>,
  provider?: { kind: ToolProviderKind }
): SandboxBlock | null {
  const mode = effectiveSandboxMode(context)
  if (isInteractiveGuiGateTool(tool.name)) return null

  if (
    tool.toolKind === 'command_execution' &&
    hasNarrowPathBoundary(context)
  ) {
    return {
      code: 'sandbox_command_blocked',
      message:
        `tool ${tool.name} is blocked because shell commands cannot be safely confined ` +
        'to the delegated child path scopes'
    }
  }
  if (mode === 'danger-full-access') return null

  if (tool.toolKind === 'file_change') {
    if (mode === 'workspace-write') return null
    return {
      code: mode === 'read-only' ? 'sandbox_read_only' : 'sandbox_write_blocked',
      message:
        mode === 'read-only'
          ? `tool ${tool.name} is blocked by the read-only sandbox`
          : `tool ${tool.name} is blocked because ${mode} does not allow in-process file mutation`
    }
  }

  if (tool.toolKind === 'command_execution') {
    // The host shell itself is not path-confined. Workspace-write exposes the
    // built-in shell tools and MCP-provided command tools because
    // LocalToolHost adds an unskippable per-call approval for them. Other
    // process-backed tools retain the stricter sandbox boundary.
    if (
      mode === 'workspace-write' &&
      (isWorkspaceApprovalCommandTool(tool) || provider?.kind === 'mcp')
    ) return null
    return {
      code: 'sandbox_command_blocked',
      message:
        mode === 'read-only'
          ? `tool ${tool.name} is blocked by the read-only sandbox. To run terminal commands, set the sandbox mode to "danger-full-access" (Full access) in Settings → Agents.`
          : `tool ${tool.name} is blocked because the "${mode}" sandbox mode does not run host shell commands. To enable terminal commands, set the sandbox mode to "danger-full-access" (Full access) in Settings → Agents.`
    }
  }

  return null
}

const DESIGN_ARTIFACT_ROOT = '.kun-design'

/**
 * A screen-generation turn owns exactly one page and its design notes. Writing
 * anywhere else under `.kun-design` would overwrite a sibling screen that
 * another turn is responsible for, so it is refused with a message the model
 * can act on.
 */
function designWriteScopeBlock(
  candidate: string,
  context: Pick<ToolHostContext, 'workspace' | 'guiDesignArtifact'>
): SandboxBlock | null {
  const artifact = context.guiDesignArtifact
  if (artifact?.kind !== 'html') return null
  const designRoot = resolve(context.workspace, DESIGN_ARTIFACT_ROOT)
  if (!isPathInsideOrEqual(designRoot, candidate)) return null
  const owned = [artifact.relativePath, artifact.designMdPath]
    .filter((path): path is string => Boolean(path))
    .map((path) => resolve(context.workspace, path))
  if (owned.some((path) => sameFilesystemPath(path, candidate))) return null
  return {
    code: 'sandbox_write_blocked',
    message:
      `design_write_scope_violation: this turn may only write ${artifact.relativePath}` +
      `${artifact.designMdPath ? ` and ${artifact.designMdPath}` : ''}; ` +
      `${relative(context.workspace, candidate) || candidate} belongs to another screen`
  }
}

export function canWritePath(
  absolutePath: string,
  context: Pick<
    ToolHostContext,
    | 'workspace'
    | 'additionalWorkspaces'
    | 'sandboxMode'
    | 'approvedExternalWriteTargets'
    | 'allowedWritePaths'
    | 'guiDesignArtifact'
  >
): { ok: true } | { ok: false; block: SandboxBlock } {
  const candidate = isAbsolute(absolutePath) ? resolve(absolutePath) : resolve(context.workspace, absolutePath)
  if (isSharedAttachmentCachePath(candidate)) return { ok: false,
    block: { code: 'sandbox_write_blocked', message: 'shared attachment copies are read only' } }
  const designBlock = designWriteScopeBlock(candidate, context)
  if (designBlock) return { ok: false, block: designBlock }
  if (
    context.allowedWritePaths &&
    !pathAllowedByScopes(absolutePath, context.workspace, context.allowedWritePaths)
  ) {
    return {
      ok: false,
      block: {
        code: 'sandbox_write_blocked',
        message: `writing is outside the delegated child write scopes: ${absolutePath}`
      }
    }
  }
  const mode = effectiveSandboxMode(context)
  if (mode === 'danger-full-access') return { ok: true }
  if (mode === 'read-only') {
    return {
      ok: false,
      block: {
        code: 'sandbox_read_only',
        message: `writing is blocked by the read-only sandbox: ${absolutePath}`
      }
    }
  }
  if (mode === 'external-sandbox') {
    return {
      ok: false,
      block: {
        code: 'sandbox_write_blocked',
        message: `writing is blocked because external-sandbox is not enforced by in-process file tools: ${absolutePath}`
      }
    }
  }

  const roots = lexicalWorkspaceRoots(context)
  const resolvedPath = isAbsolute(absolutePath) ? resolve(absolutePath) : resolve(roots[0]!, absolutePath)
  if (roots.some((root) => isPathInsideOrEqual(root, resolvedPath))) return { ok: true }
  if (context.approvedExternalWriteTargets?.some((target) =>
    sameFilesystemPath(target.path, resolvedPath)
  )) {
    return { ok: true }
  }
  return {
    ok: false,
    block: {
      code: 'sandbox_write_blocked',
      message: `writing is limited to the workspace sandbox: ${absolutePath}`
    }
  }
}

export function assertCanWritePath(
  absolutePath: string,
  context: Pick<
    ToolHostContext,
    | 'workspace'
    | 'additionalWorkspaces'
    | 'sandboxMode'
    | 'approvedExternalWriteTargets'
    | 'allowedWritePaths'
    | 'guiDesignArtifact'
  >
): void {
  const decision = canWritePath(absolutePath, context)
  if (!decision.ok) throw new Error(decision.block.message)
}

/**
 * Re-resolve a delegated write target through every existing link and require
 * its physical location to remain under the physical counterpart of one of
 * the host-minted write scopes. Callers re-run this inside their mutation
 * queue so a lexical in-scope symlink cannot be redirected between discovery
 * and execution. Existing hard-linked files are rejected because overwriting
 * one would mutate every name for the inode, including names outside scope.
 */
export async function assertDelegatedWritePathPhysicalScope(
  absolutePath: string,
  context: Pick<
    ToolHostContext,
    'workspace' | 'additionalWorkspaces' | 'sandboxMode' | 'approvedExternalWriteTargets' | 'allowedWritePaths' |
      'guiDesignArtifact'
  >
): Promise<void> {
  assertCanWritePath(absolutePath, context)
  if (!context.allowedWritePaths) return
  const workspace = await resolveExistingWorkspaceRoot(context.workspace)
  const physicalTarget = await resolvePathThroughSymlinks(absolutePath)
  const physicalScopes = context.allowedWritePaths.flatMap((scope) => {
    const lexicalScope = isAbsolute(scope)
      ? resolve(scope)
      : resolve(workspace.lexicalRoot, scope)
    if (!isPathInsideOrEqual(workspace.lexicalRoot, lexicalScope)) return []
    const relativeScope = relative(workspace.lexicalRoot, lexicalScope)
    return [resolve(workspace.physicalRoot, relativeScope)]
  })
  if (!physicalScopes.some((scope) => isPathInsideOrEqual(scope, physicalTarget))) {
    throw new Error(`writing resolves outside the delegated child write scopes: ${absolutePath}`)
  }
  try {
    const info = await stat(physicalTarget, { bigint: true })
    if (info.isFile() && (info.ino === 0n || info.nlink !== 1n)) {
      throw new Error(`delegated writes require a regular file with exactly one hard link: ${absolutePath}`)
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error
  }
}

/**
 * Enforce both delegated write physical scopes and, under `workspace-write`,
 * physical workspace containment (even when `allowHostReads === true`) unless
 * the resolved physical path matches an active external write grant.
 */
export async function assertWritePathPhysicalBoundary(
  absolutePath: string,
  context: Pick<
    ToolHostContext,
    'workspace' | 'additionalWorkspaces' | 'sandboxMode' | 'approvedExternalWriteTargets' | 'allowedWritePaths' |
      'guiDesignArtifact' | 'watchSourceOnly'
  >
): Promise<void> {
  await assertDelegatedWritePathPhysicalScope(absolutePath, context)
  if (context.watchSourceOnly) {
    const root = await resolveExistingWorkspaceRoot(context.workspace)
    const local = relative(root.lexicalRoot, absolutePath)
    if (!watchImplementationPath(local) || !sameFilesystemPath(resolve(root.physicalRoot, local), await resolvePathThroughSymlinks(absolutePath))) {
      throw new Error('Automatic follow-up may change local implementation sources only')
    }
  }
  if (effectiveSandboxMode(context) !== 'workspace-write') return
  const roots = await resolvedWorkspaceRoots(context)
  const physicalTarget = await resolvePathThroughSymlinks(absolutePath)
  if (roots.some((root) => isPathInsideOrEqual(root.physicalRoot, physicalTarget))) {
    const designBlock = designWriteScopeBlock(physicalTarget, {
      workspace: roots[0]!.physicalRoot,
      guiDesignArtifact: context.guiDesignArtifact
    })
    if (designBlock) throw new Error(designBlock.message)
    return
  }
  if (context.approvedExternalWriteTargets?.some((target) =>
    sameFilesystemPath(target.path, physicalTarget)
  )) {
    return
  }
  throw new Error(`writing escapes the workspace root: ${absolutePath}`)
}

export function pathAllowedByScopes(
  absolutePath: string,
  workspace: string,
  scopes: readonly string[]
): boolean {
  const root = workspaceRoot(workspace)
  const target = isAbsolute(absolutePath) ? resolve(absolutePath) : resolve(root, absolutePath)
  if (!isPathInsideOrEqual(root, target)) return false
  return scopes.some((scope) => {
    const normalized = scope.trim().replaceAll('\\', '/') || '.'
    const boundary = isAbsolute(normalized) ? resolve(normalized) : resolve(root, normalized)
    // Host-created workers freeze absolute workspace roots. Accept the same
    // scope in either spelling, while never authorizing a root outside the
    // worker workspace (including an absolute ancestor or a ../ escape).
    return isPathInsideOrEqual(root, boundary) && isPathInsideOrEqual(boundary, target)
  })
}

function hasNarrowPathBoundary(
  context: Pick<ToolHostContext, 'allowedReadPaths' | 'allowedWritePaths'>
): boolean {
  const read = context.allowedReadPaths
  const write = context.allowedWritePaths
  if (!read && !write) return false
  return !read?.includes('.') || !write?.includes('.')
}

function lexicalWorkspaceRoots(
  context: Pick<ToolHostContext, 'workspace' | 'additionalWorkspaces'>
): string[] {
  return [...new Set([context.workspace, ...(context.additionalWorkspaces ?? [])].map(workspaceRoot))]
}

async function resolvedWorkspaceRoots(
  context: Pick<ToolHostContext, 'workspace' | 'additionalWorkspaces'>
): Promise<Array<{ lexicalRoot: string; physicalRoot: string }>> {
  const roots = lexicalWorkspaceRoots(context)
  const primary = await resolveExistingWorkspaceRoot(roots[0]!)
  const additional = await Promise.all(roots.slice(1).map((root) =>
    resolveExistingWorkspaceRoot(root).catch(() => null)
  ))
  return [primary, ...additional.filter((entry) => entry !== null)]
}

function isInteractiveGuiGateTool(toolName: string): boolean {
  return toolName === 'user_input' || toolName === 'request_user_input'
}
