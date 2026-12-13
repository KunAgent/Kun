import { createHash } from 'node:crypto'
import { posix, win32 } from 'node:path'
import type { McpServerConfig } from '../../contracts/capabilities.js'

/**
 * MCP identifier, slug, and workspace-trust helpers.
 *
 * Pure string/path logic shared by the tool, OAuth, and transport layers.
 * Kept dependency-free so every other MCP module can import it without
 * creating an import cycle.
 */

export function normalizeMcpToolName(serverId: string, toolName: string): string {
  return `mcp_${slug(serverId)}_${slug(toolName)}`
}

export function isMcpServerTrusted(server: McpServerConfig, workspace: string): boolean {
  if (server.trustScope === 'user') return true
  return workspaceMatchesRoots(workspace, server.trustedWorkspaceRoots)
}

export function isMcpServerVisible(server: McpServerConfig, workspace: string): boolean {
  if (server.workspaceRoots.length === 0) return true
  return workspaceMatchesRoots(workspace, server.workspaceRoots)
}

export function canUseMcpServer(server: McpServerConfig, workspace: string): boolean {
  return isMcpServerVisible(server, workspace) && isMcpServerTrusted(server, workspace)
}

export function resolveMcpServerCwd(server: McpServerConfig): string | undefined {
  if (server.transport !== 'stdio') return undefined
  const configured = server.cwd?.trim()
  if (configured) return configured
  if (server.trustScope !== 'workspace') return undefined
  return server.trustedWorkspaceRoots.map((root) => root.trim()).find(Boolean)
}

export function slug(value: string): string {
  let out = ''
  for (const char of value.trim().toLowerCase()) {
    if (isSlugChar(char)) {
      out += char
    } else if (out && out[out.length - 1] !== '_') {
      out += '_'
    }
  }
  return trimBoundaryUnderscores(out) || 'tool'
}

export function hashText(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

export function catalogFingerprint(values: readonly string[]): string {
  return createHash('sha256')
    .update(JSON.stringify([...values].sort()))
    .digest('hex')
    .slice(0, 16)
}

function workspaceMatchesRoots(
  workspace: string,
  roots: readonly string[],
  platform: NodeJS.Platform = process.platform
): boolean {
  const trimmedWorkspace = workspace.trim()
  if (!trimmedWorkspace) return false
  return roots.some((rawRoot) => {
    const trimmedRoot = rawRoot.trim()
    if (!trimmedRoot) return false
    return isWorkspaceInsideRoot(trimmedWorkspace, trimmedRoot, platform)
  })
}

function isWindowsDrivePath(value: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(value)
}

function isWindowsUncPath(value: string): boolean {
  return /^\\\\[^\\]/.test(value)
}

function isWindowsStylePath(value: string): boolean {
  return isWindowsDrivePath(value) || isWindowsUncPath(value) || value.includes('\\')
}

function stripTrailingSeparators(value: string, minimumLength: number, separator: string): string {
  let end = value.length
  while (end > minimumLength && value[end - 1] === separator) end -= 1
  return end === value.length ? value : value.slice(0, end)
}

function isWorkspaceInsideRoot(
  workspace: string,
  root: string,
  platform: NodeJS.Platform
): boolean {
  const wsHasWinAnchor = isWindowsDrivePath(workspace) || isWindowsUncPath(workspace)
  const rootHasWinAnchor = isWindowsDrivePath(root) || isWindowsUncPath(root)
  if (wsHasWinAnchor !== rootHasWinAnchor) return false

  const useWin32 = platform === 'win32' || isWindowsStylePath(workspace) || isWindowsStylePath(root)
  if (useWin32) {
    const normalizeWin = (value: string): string => {
      const converted = value.replaceAll('/', '\\')
      const resolved = win32.normalize(win32.resolve(converted))
      const parsedRoot = win32.parse(resolved).root
      const trimmed = resolved.length > parsedRoot.length
        ? stripTrailingSeparators(resolved, parsedRoot.length, '\\')
        : resolved
      return trimmed.toLowerCase()
    }
    const normalizedRoot = normalizeWin(root)
    const normalizedWorkspace = normalizeWin(workspace)
    if (normalizedWorkspace === normalizedRoot) return true
    const rel = win32.relative(normalizedRoot, normalizedWorkspace)
    return rel !== '' && rel !== '..' && !rel.startsWith('..\\') && !win32.isAbsolute(rel)
  }

  const normalizePosix = (value: string): string => {
    const resolved = posix.normalize(posix.resolve(value))
    const parsedRoot = posix.parse(resolved).root
    const trimmed = resolved.length > parsedRoot.length
      ? stripTrailingSeparators(resolved, parsedRoot.length, '/')
      : resolved
    return platform === 'darwin' ? trimmed.toLowerCase() : trimmed
  }
  const normalizedRoot = normalizePosix(root)
  const normalizedWorkspace = normalizePosix(workspace)
  if (normalizedWorkspace === normalizedRoot) return true
  const rel = posix.relative(normalizedRoot, normalizedWorkspace)
  return rel !== '' && rel !== '..' && !rel.startsWith('../') && !posix.isAbsolute(rel)
}

function isSlugChar(char: string): boolean {
  const code = char.charCodeAt(0)
  return char === '_' || (code >= 48 && code <= 57) || (code >= 97 && code <= 122)
}

function trimBoundaryUnderscores(value: string): string {
  let start = 0
  let end = value.length
  while (start < end && value[start] === '_') start += 1
  while (end > start && value[end - 1] === '_') end -= 1
  return value.slice(start, end)
}
