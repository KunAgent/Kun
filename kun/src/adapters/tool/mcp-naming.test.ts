import { describe, expect, it } from 'vitest'
import type { McpServerConfig } from '../../contracts/capabilities.js'
import { isMcpServerTrusted, isMcpServerVisible } from './mcp-naming.js'

function makeServer(overrides: Partial<McpServerConfig> = {}): McpServerConfig {
  return {
    enabled: true,
    transport: 'stdio',
    command: 'node',
    args: [],
    url: undefined,
    headers: {},
    env: {},
    workspaceRoots: [],
    trustScope: 'workspace',
    trustedWorkspaceRoots: [],
    timeoutMs: 30_000,
    ...overrides
  }
}

describe('mcp-naming workspace root matching', () => {
  it('ignores empty and whitespace-only roots so they never match arbitrary paths', () => {
    const emptyTrusted = makeServer({ trustedWorkspaceRoots: ['', '   ', '\t'] })
    expect(isMcpServerTrusted(emptyTrusted, '/etc/passwd')).toBe(false)
    expect(isMcpServerTrusted(emptyTrusted, '/tmp/project')).toBe(false)
    expect(isMcpServerTrusted(emptyTrusted, '')).toBe(false)

    const emptyVisible = makeServer({ trustScope: 'user', workspaceRoots: ['', '  '] })
    expect(isMcpServerVisible(emptyVisible, '/tmp/project')).toBe(false)

    const unrestricted = makeServer({ trustScope: 'user', workspaceRoots: [] })
    expect(isMcpServerVisible(unrestricted, '/tmp/project')).toBe(true)
  })

  it('normalizes traversal segments, duplicate slashes, and trailing separators', () => {
    const server = makeServer({ trustedWorkspaceRoots: ['/tmp/project/'] })
    expect(isMcpServerTrusted(server, '/tmp/project')).toBe(true)
    expect(isMcpServerTrusted(server, '/tmp//project/./sub')).toBe(true)
    expect(isMcpServerTrusted(server, '/tmp/project/../other')).toBe(false)
    expect(isMcpServerTrusted(server, '/tmp/project-other')).toBe(false)
    expect(isMcpServerTrusted(server, '   ')).toBe(false)
  })

  it('handles Windows paths consistently even on POSIX hosts', () => {
    const server = makeServer({ trustedWorkspaceRoots: ['C:\\Users\\Alice\\Project\\'] })
    expect(isMcpServerTrusted(server, 'c:/users/alice/project')).toBe(true)
    expect(isMcpServerTrusted(server, 'C:\\Users\\Alice\\Project\\Sub')).toBe(true)
    expect(isMcpServerTrusted(server, 'C:\\Users\\Alice\\Project\\..\\Other')).toBe(false)
    expect(isMcpServerTrusted(server, 'C:\\Users\\Alice\\Project2')).toBe(false)
    expect(isMcpServerTrusted(server, 'D:\\Users\\Alice\\Project')).toBe(false)
    expect(isMcpServerTrusted(server, '/users/alice/project')).toBe(false)
  })

  it('handles Windows forward-slash drive roots and UNC roots', () => {
    const driveRoot = makeServer({ trustedWorkspaceRoots: ['C:/Work/Repo'] })
    expect(isMcpServerTrusted(driveRoot, 'c:/work/repo/pkg')).toBe(true)
    expect(isMcpServerTrusted(driveRoot, 'c:/work/repo-2')).toBe(false)

    const uncRoot = makeServer({ trustedWorkspaceRoots: ['\\\\server\\share\\repo'] })
    expect(isMcpServerTrusted(uncRoot, '\\\\SERVER\\SHARE\\repo\\nested')).toBe(true)
    expect(isMcpServerTrusted(uncRoot, '\\\\server\\share\\repo\\..\\other')).toBe(false)
  })

  it('matches case-insensitively on macOS', () => {
    const server = makeServer({ trustedWorkspaceRoots: ['/tmp/MyProject'] })
    expect(isMcpServerTrusted(server, '/tmp/myproject/sub')).toBe(process.platform === 'darwin')
  })
})
