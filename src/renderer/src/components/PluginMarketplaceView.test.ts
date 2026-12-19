import { describe, expect, it } from 'vitest'
import type { SkillRootListItem } from '@shared/kun-gui-api'
import { RECOMMENDED_ITEMS } from './plugin-marketplace-catalog'
import {
  buildMcpConfig,
  buildRemoteMcpConfig,
  buildRemoteOAuthMcpConfig,
  customMcpConfigFragment,
  auditMcpConfigSupplyChain,
  auditMarketplaceInstall,
  hasUserConfiguredGitHubMcp,
  isAllowedDocsUrl,
  isHttpsUrl,
  isSystemManagedMcpServerId,
  mcpConfigHasServer,
  mcpConfigHasServers,
  mcpMarketplaceItemsFromConfigAndDiagnostics,
  mergeMcpJsonConfig,
  overlaySystemManagedMcpDiagnostics,
  recommendedMarketplaceItemsForMcpConfig,
  recommendedMarketplaceItemIds,
  selectSkillRootOption,
  setMcpServerEnabled,
  skillMarketplaceItemsFromDiscoveredSkills,
  skillRootOptionsFromRoots
} from './PluginMarketplaceView'

describe('PluginMarketplaceView MCP config helpers', () => {
  it('does not recommend the filesystem MCP server because Kun has built-in file tools', () => {
    expect(recommendedMarketplaceItemIds()).not.toContain('filesystem')
  })

  it('recommends mainstream MCP servers without duplicating built-in connector products', () => {
    expect(recommendedMarketplaceItemIds()).toEqual(expect.arrayContaining([
      'sequential-thinking',
      'memory',
      'brave-search',
      'vercel',
      'supabase',
      'tripo',
      'tripo-studio-mcp'
    ]))
    expect(recommendedMarketplaceItemIds()).not.toContain('google-workspace')
  })

  it('ships GitHub as a system-managed remote MCP instead of the deprecated npm server', () => {
    const github = RECOMMENDED_ITEMS.find((item) => item.id === 'github')

    expect(github).toMatchObject({
      kind: 'mcp',
      systemManaged: true,
      serverIds: ['github'],
      supplyChain: { source: 'remote-mcp', permissions: ['network', 'secret'] }
    })
    expect(github?.mcpConfig).toBeUndefined()
  })

  it('treats a user-configured github server as personal instead of system-managed', () => {
    const configText = JSON.stringify({
      servers: {
        github: {
          enabled: false,
          transport: 'stdio',
          command: 'custom-github-mcp'
        }
      }
    })

    expect(hasUserConfiguredGitHubMcp(configText)).toBe(true)
    expect(isSystemManagedMcpServerId('github', configText)).toBe(false)
    expect(recommendedMarketplaceItemsForMcpConfig(configText)
      .some((item) => item.kind === 'mcp' && item.id === 'github')).toBe(false)
    expect(mcpMarketplaceItemsFromConfigAndDiagnostics(configText, null, {
      configured: 'Configured',
      connected: 'Connected',
      error: 'Error',
      disabled: 'Disabled'
    })).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: 'github',
        group: 'personal',
        sourceLabel: 'Disabled'
      })
    ]))

    const projectOverrideDiagnostics = {
      mcpServers: [{ id: 'github', status: 'connected', toolCount: 3 }]
    }
    expect(isSystemManagedMcpServerId('github', '', projectOverrideDiagnostics)).toBe(false)
    expect(recommendedMarketplaceItemsForMcpConfig('', projectOverrideDiagnostics)
      .some((item) => item.kind === 'mcp' && item.id === 'github')).toBe(false)
  })

  it('surfaces built-in GitHub credential guidance on its marketplace card', () => {
    const items = overlaySystemManagedMcpDiagnostics(RECOMMENDED_ITEMS, {
      mcpServers: [{
        id: 'github',
        managedBy: 'kun:github',
        status: 'authorization_required',
        toolCount: 0,
        lastError: 'Run "gh auth login" or set GITHUB_PAT_TOKEN.'
      }]
    }, {
      configured: 'Configured',
      connected: 'Connected',
      error: 'Error',
      disabled: 'Disabled'
    })
    const github = items.find((item) => item.kind === 'mcp' && item.id === 'github')

    expect(github).toMatchObject({
      systemManaged: true,
      sourceLabel: 'Error',
      statusTone: 'warning',
      detail: expect.stringContaining('gh auth login')
    })
    expect(isSystemManagedMcpServerId('github', '', {
      mcpServers: [{ id: 'github', managedBy: 'kun:github' }]
    })).toBe(true)
  })

  it('builds remote OAuth MCP server config using Kun-supported transport fields', () => {
    const config = buildRemoteMcpConfig({
      vercel: 'https://mcp.vercel.com',
      google_drive: 'https://drivemcp.googleapis.com/mcp/v1',
      google_calendar: 'https://calendarmcp.googleapis.com/mcp/v1'
    })

    expect(config).toEqual({
      servers: {
        vercel: expect.objectContaining({
          enabled: true,
          transport: 'streamable-http',
          url: 'https://mcp.vercel.com',
          trustScope: 'user'
        }),
        google_drive: expect.objectContaining({
          enabled: true,
          transport: 'streamable-http',
          url: 'https://drivemcp.googleapis.com/mcp/v1',
          trustScope: 'user'
        }),
        google_calendar: expect.objectContaining({
          enabled: true,
          transport: 'streamable-http',
          url: 'https://calendarmcp.googleapis.com/mcp/v1',
          trustScope: 'user'
        })
      }
    })
  })

  it('rejects non-https remote MCP server URLs', () => {
    expect(() => buildRemoteMcpConfig({ evil: 'http://mcp.vercel.com' })).toThrow(/https/i)
    expect(() => buildRemoteMcpConfig({ evil: 'file:///etc/passwd' })).toThrow(/https/i)
    expect(() => buildRemoteMcpConfig({ evil: 'javascript:alert(1)' })).toThrow(/https/i)
    expect(() => buildRemoteMcpConfig({ evil: 'not a url' })).toThrow(/https/i)
    expect(() => buildRemoteMcpConfig({ evil: '' })).toThrow(/https/i)
  })

  it('still accepts valid https remote MCP server URLs', () => {
    expect(() => buildRemoteMcpConfig({ vercel: 'https://mcp.vercel.com' })).not.toThrow()
    expect(buildRemoteOAuthMcpConfig({
      supabase: 'https://mcp.supabase.com/mcp',
      tripo: 'https://msapi.tripo3d.ai/mcp'
    })).toEqual({
      servers: {
        supabase: expect.objectContaining({
          enabled: true,
          transport: 'streamable-http',
          url: 'https://mcp.supabase.com/mcp',
          oauth: { enabled: true },
          trustScope: 'user'
        }),
        tripo: expect.objectContaining({
          enabled: true,
          transport: 'streamable-http',
          url: 'https://msapi.tripo3d.ai/mcp',
          oauth: { enabled: true },
          trustScope: 'user'
        })
      }
    })
  })

  it('merges recommended MCP servers into JSON config without dropping existing fields', () => {
    const existing = JSON.stringify({
      timeouts: { read_timeout: 120 },
      servers: {
        gui_schedule: { command: '/Applications/DeepSeek GUI.app' }
      }
    })

    const merged = mergeMcpJsonConfig(
      existing,
      buildMcpConfig('playwright', 'npx', ['-y', '@playwright/mcp@0.0.77'])
    )
    const parsed = JSON.parse(merged.text) as Record<string, any>

    expect(merged.alreadyExists).toBe(false)
    expect(parsed.timeouts).toEqual({ read_timeout: 120 })
    expect(parsed.servers.gui_schedule).toEqual({ command: '/Applications/DeepSeek GUI.app' })
    expect(parsed.servers.playwright).toMatchObject({
      enabled: true,
      transport: 'stdio',
      command: 'npx',
      args: ['-y', '@playwright/mcp@0.0.77'],
      trustScope: 'user'
    })
    expect(mcpConfigHasServer(merged.text, 'playwright')).toBe(true)
  })

  it('detects duplicate MCP servers instead of appending old-style snippets', () => {
    const fragment = buildMcpConfig('context7', 'npx', ['-y', '@upstash/context7-mcp@3.2.2'])
    const first = mergeMcpJsonConfig('', fragment)
    const second = mergeMcpJsonConfig(first.text, fragment)

    expect(first.alreadyExists).toBe(false)
    expect(second.alreadyExists).toBe(true)
    expect(JSON.parse(second.text).servers.context7).toMatchObject({ command: 'npx' })
  })

  it.each([
    ['npx', '@upstash/context7-mcp@latest'],
    ['npx.cmd', '@upstash/context7-mcp@3.2'],
    ['C:\\Program Files\\nodejs\\npx.cmd', '@upstash/context7-mcp@^3.2.2']
  ])('rejects non-exact package versions for %s', (command, packageSpec) => {
    const audit = auditMcpConfigSupplyChain(buildMcpConfig('context7', command, ['-y', packageSpec]))
    expect(audit.ok).toBe(false)
    expect(audit.errors.join('\n')).toMatch(/exact npm package version/)
  })

  it.each(['npx', 'npx.cmd', 'C:\\Program Files\\nodejs\\npx.cmd'])('allows exact package versions for %s', (command) => {
    const audit = auditMcpConfigSupplyChain(buildMcpConfig('context7', command, ['-y', '@upstash/context7-mcp@3.2.2']))
    expect(audit.ok).toBe(true)
    expect(audit.permissions).toEqual(expect.arrayContaining(['command', 'file', 'network']))
  })

  it('audits a marketplace MCP install before writing config', () => {
    const audit = auditMarketplaceInstall({
      id: 'context7',
      kind: 'mcp',
      title: 'Context7',
      description: 'Use Context7',
      group: 'recommended',
      mcpConfig: () => buildMcpConfig('context7', 'npx', ['-y', '@upstash/context7-mcp@3.2.2']),
      supplyChain: { source: 'mcp', permissions: ['command', 'network'] }
    }, '/workspace')
    expect(audit.ok).toBe(true)
    expect(audit.permissions).toEqual(expect.arrayContaining(['command', 'file', 'network']))
  })

  it('accepts custom JSON as either a single server or a Kun config fragment', () => {
    expect(customMcpConfigFragment(
      'docs',
      '{"transport":"stdio","command":"npx","args":["-y","docs-mcp"]}',
      {}
    )).toEqual({
      servers: {
        docs: {
          transport: 'stdio',
          command: 'npx',
          args: ['-y', 'docs-mcp']
        }
      }
    })

    expect(customMcpConfigFragment(
      'github',
      '{"capabilities":{"mcp":{"servers":{"github":{"transport":"stdio","command":"github-mcp"}}}}}',
      {}
    )).toEqual({
      servers: {
        github: {
          transport: 'stdio',
          command: 'github-mcp'
        }
      }
    })
  })

  it('detects MCP servers from full Kun capability config', () => {
    const content = JSON.stringify({
      capabilities: {
        mcp: {
          servers: {
            github: {
              transport: 'stdio',
              command: 'github-mcp'
            }
          }
        }
      }
    })

    expect(mcpConfigHasServer(content, 'github')).toBe(true)
  })

  it('detects all servers required by a multi-server connector', () => {
    const content = JSON.stringify({
      servers: {
        google_gmail: { transport: 'streamable-http', url: 'https://gmailmcp.googleapis.com/mcp/v1' },
        google_drive: { transport: 'streamable-http', url: 'https://drivemcp.googleapis.com/mcp/v1' },
        google_calendar: { transport: 'streamable-http', url: 'https://calendarmcp.googleapis.com/mcp/v1' },
        google_people: { transport: 'streamable-http', url: 'https://people.googleapis.com/mcp/v1' },
        google_chat: { transport: 'streamable-http', url: 'https://chatmcp.googleapis.com/mcp/v1' }
      }
    })

    expect(mcpConfigHasServers(content, [
      'google_gmail',
      'google_drive',
      'google_calendar',
      'google_people',
      'google_chat'
    ])).toBe(true)
    expect(mcpConfigHasServers(content, ['google_gmail', 'google_drive', 'google_tasks'])).toBe(false)
  })

  it('turns configured MCP servers into personal marketplace items', () => {
    const items = mcpMarketplaceItemsFromConfigAndDiagnostics(
      '{"servers":{"docs":{"transport":"stdio","command":"docs-mcp"}}}',
      null,
      {
        configured: 'Configured',
        connected: 'Connected',
        error: 'Error',
        disabled: 'Disabled'
      }
    )

    expect(items).toEqual([
      expect.objectContaining({
        id: 'docs',
        kind: 'mcp',
        group: 'personal',
        title: 'docs',
        description: expect.stringContaining('docs-mcp'),
        sourceLabel: 'Configured',
        statusTone: 'default'
      })
    ])
  })

  it('overlays MCP runtime diagnostics onto configured marketplace items', () => {
    const items = mcpMarketplaceItemsFromConfigAndDiagnostics(
      JSON.stringify({
        servers: {
          github: {
            transport: 'stdio',
            command: 'github-mcp'
          },
          disabled_docs: {
            transport: 'stdio',
            command: 'docs-mcp',
            enabled: false
          }
        }
      }),
      {
        mcpServers: [
          { id: 'github', status: 'connected', toolCount: 12 },
          { id: 'bad', status: 'error', lastError: 'missing token' }
        ]
      },
      {
        configured: 'Configured',
        connected: 'Connected',
        error: 'Error',
        disabled: 'Disabled'
      }
    )

    expect(items).toEqual([
      expect.objectContaining({
        id: 'bad',
        sourceLabel: 'Error',
        statusTone: 'error',
        description: expect.stringContaining('missing token')
      }),
      expect.objectContaining({
        id: 'disabled_docs',
        sourceLabel: 'Disabled',
        statusTone: 'warning'
      }),
      expect.objectContaining({
        id: 'github',
        sourceLabel: 'Connected',
        statusTone: 'success',
        descriptionKey: 'pluginMcpGithubDesc',
        detail: expect.stringContaining('github-mcp')
      })
    ])
  })

  it('toggles top-level MCP servers without dropping config fields', () => {
    const disabled = setMcpServerEnabled(JSON.stringify({
      timeouts: { read_timeout: 120 },
      servers: {
        docs: {
          transport: 'stdio',
          command: 'docs-mcp',
          args: ['--stdio']
        }
      }
    }), 'docs', false)
    const disabledParsed = JSON.parse(disabled) as Record<string, any>

    expect(disabledParsed.timeouts).toEqual({ read_timeout: 120 })
    expect(disabledParsed.servers.docs).toMatchObject({
      transport: 'stdio',
      command: 'docs-mcp',
      args: ['--stdio'],
      enabled: false
    })

    const enabled = setMcpServerEnabled(disabled, 'docs', true)
    const enabledParsed = JSON.parse(enabled) as Record<string, any>
    expect(enabledParsed.servers.docs.enabled).toBe(true)
    expect(enabledParsed.servers.docs.command).toBe('docs-mcp')
  })

  it('toggles nested Kun capability MCP servers', () => {
    const text = setMcpServerEnabled(JSON.stringify({
      capabilities: {
        mcp: {
          enabled: true,
          servers: {
            github: {
              transport: 'stdio',
              command: 'github-mcp',
              disabled: true
            }
          }
        }
      }
    }), 'github', true)
    const parsed = JSON.parse(text) as Record<string, any>

    expect(parsed.capabilities.mcp.enabled).toBe(true)
    expect(parsed.capabilities.mcp.servers.github).toMatchObject({
      transport: 'stdio',
      command: 'github-mcp',
      enabled: true
    })
    expect(parsed.capabilities.mcp.servers.github).not.toHaveProperty('disabled')
  })
})

describe('skillMarketplaceItemsFromDiscoveredSkills', () => {
  it('turns discovered project and global skills into personal marketplace items', () => {
    const items = skillMarketplaceItemsFromDiscoveredSkills([
      {
        id: 'openspec-apply-change',
        name: 'Openspec Apply Change',
        description: 'Implement tasks from an OpenSpec change.',
        root: '/workspace/.codex/skills/openspec-apply-change',
        entryPath: '/workspace/.codex/skills/openspec-apply-change/SKILL.md',
        scope: 'project',
        legacy: true
      },
      {
        id: 'remotion-best-practices',
        name: 'Remotion Best Practices',
        description: 'Best practices for Remotion.',
        root: '/Users/demo/.agents/skills/remotion-best-practices',
        entryPath: '/Users/demo/.agents/skills/remotion-best-practices/SKILL.md',
        scope: 'global',
        legacy: true
      }
    ], { project: 'Project', global: 'Global' })

    expect(items).toEqual([
      expect.objectContaining({
        id: 'openspec-apply-change',
        group: 'personal',
        title: 'Openspec Apply Change',
        sourceLabel: 'Project'
      }),
      expect.objectContaining({
        id: 'remotion-best-practices',
        group: 'personal',
        title: 'Remotion Best Practices',
        sourceLabel: 'Global'
      })
    ])
  })
})

describe('skillRootOptionsFromRoots', () => {
  const roots: SkillRootListItem[] = [
    {
      id: 'workspace-claude',
      disableKey: 'workspace-claude',
      path: '/ws/.claude/skills',
      scope: 'project',
      source: 'common',
      labelKey: 'pluginSkillRootWorkspaceClaude',
      exists: true,
      enabled: true,
      skillCount: 2
    },
    {
      id: 'global-codex',
      disableKey: 'global-codex',
      path: '/home/me/.codex/skills',
      scope: 'global',
      source: 'common',
      labelKey: 'pluginSkillRootGlobalCodex',
      exists: false,
      enabled: false,
      writable: false,
      skillCount: 0
    },
    {
      id: '/opt/team/skills',
      disableKey: '/opt/team/skills',
      path: '/opt/team/skills',
      scope: 'global',
      source: 'extra',
      exists: true,
      enabled: true,
      writable: true,
      skillCount: 5
    }
  ]

  it('maps backend roots — common (.claude/.codex) and custom dirs — into picker options synced with settings', () => {
    const options = skillRootOptionsFromRoots(roots, (key) => `t:${key}`)

    expect(options).toEqual([
      { id: 'workspace-claude', label: 't:pluginSkillRootWorkspaceClaude', path: '/ws/.claude/skills', scope: 'project', enabled: true, exists: true, writable: true, skillCount: 2 },
      { id: 'global-codex', label: 't:pluginSkillRootGlobalCodex', path: '/home/me/.codex/skills', scope: 'global', enabled: false, exists: false, writable: false, skillCount: 0 },
      // Custom extra dir has no i18n labelKey, so it falls back to a short path label.
      { id: '/opt/team/skills', label: 'team/skills', path: '/opt/team/skills', scope: 'global', enabled: true, exists: true, writable: true, skillCount: 5 }
    ])
  })

  it('returns an empty list when the backend reports no roots', () => {
    expect(skillRootOptionsFromRoots([], (key) => key)).toEqual([])
  })
})

describe('selectSkillRootOption', () => {
  const baseOptions = [
    { id: 'workspace-agents', label: 'WS Agents', path: '/ws/.agents/skills', scope: 'project' as const, enabled: true, exists: true, writable: true, skillCount: 1 },
    { id: 'global-agents', label: 'Global Agents', path: '/home/me/.agents/skills', scope: 'global' as const, enabled: true, exists: true, writable: true, skillCount: 3 },
    { id: 'global-deepseek', label: 'Global Kun', path: '/home/me/.kun/skills', scope: 'global' as const, enabled: true, exists: true, writable: true, skillCount: 1 }
  ]

  it('defaults to ~/.kun/skills (global-deepseek) when no preference is stored', () => {
    expect(selectSkillRootOption(baseOptions, '')?.id).toBe('global-deepseek')
  })

  it('skips a persisted read-only root and falls back to writable ~/.kun/skills', () => {
    const readOnlyShared = [
      { ...baseOptions[0], writable: false },
      { ...baseOptions[1], writable: false },
      baseOptions[2]
    ]
    expect(selectSkillRootOption(readOnlyShared, 'global-agents')?.id).toBe('global-deepseek')
  })

  it('honors a persisted preference when it is writable', () => {
    expect(selectSkillRootOption(baseOptions, 'workspace-agents')?.id).toBe('workspace-agents')
  })

  it('keeps an explicitly chosen read-only root in the current session when allowed', () => {
    const readOnlyShared = [
      baseOptions[0],
      { ...baseOptions[1], writable: false },
      baseOptions[2]
    ]
    expect(
      selectSkillRootOption(readOnlyShared, 'global-agents', { allowReadOnlyPreferred: true })?.id
    ).toBe('global-agents')
  })

  it('falls back to another enabled writable root when ~/.kun/skills is disabled or read-only', () => {
    const kunDisabled = [
      baseOptions[0],
      { ...baseOptions[1], writable: false },
      { ...baseOptions[2], enabled: false }
    ]
    expect(selectSkillRootOption(kunDisabled, '')?.id).toBe('workspace-agents')

    const kunReadOnly = [
      baseOptions[0],
      { ...baseOptions[1], writable: true },
      { ...baseOptions[2], writable: false }
    ]
    expect(selectSkillRootOption(kunReadOnly, '')?.id).toBe('global-agents')
  })
})

describe('URL validation guards', () => {
  it('accepts only well-formed https URLs', () => {
    expect(isHttpsUrl('https://mcp.vercel.com')).toBe(true)
    expect(isHttpsUrl('https://developers.google.com/workspace')).toBe(true)
    expect(isHttpsUrl('http://mcp.vercel.com')).toBe(false)
    expect(isHttpsUrl('file:///etc/passwd')).toBe(false)
    expect(isHttpsUrl('javascript:alert(1)')).toBe(false)
    expect(isHttpsUrl('ftp://example.com')).toBe(false)
    expect(isHttpsUrl('not a url')).toBe(false)
    expect(isHttpsUrl('')).toBe(false)
    expect(isHttpsUrl(undefined)).toBe(false)
    expect(isHttpsUrl(null)).toBe(false)
    expect(isHttpsUrl(42)).toBe(false)
  })

  it('opens docs only for allowlisted https origins', () => {
    expect(isAllowedDocsUrl('https://vercel.com/docs/agent-resources/vercel-mcp.md')).toBe(true)
    expect(isAllowedDocsUrl('https://developers.google.com/workspace/guides/configure-mcp-servers')).toBe(true)
    expect(isAllowedDocsUrl('https://supabase.com/docs/guides/getting-started/mcp')).toBe(true)
    expect(isAllowedDocsUrl('https://studio.tripo3d.ai/mcp')).toBe(true)
    // Non-https schemes are rejected even on an allowlisted host.
    expect(isAllowedDocsUrl('http://vercel.com/docs')).toBe(false)
    expect(isAllowedDocsUrl('http://supabase.com/docs/guides/getting-started/mcp')).toBe(false)
    // Off-allowlist origins are rejected even over https.
    expect(isAllowedDocsUrl('https://evil.example.com/docs')).toBe(false)
    expect(isAllowedDocsUrl('https://vercel.com.evil.example.com/docs')).toBe(false)
    expect(isAllowedDocsUrl('https://studio.tripo3d.ai.evil.example.com/mcp')).toBe(false)
    expect(isAllowedDocsUrl('javascript:alert(1)')).toBe(false)
    expect(isAllowedDocsUrl('')).toBe(false)
    expect(isAllowedDocsUrl(undefined)).toBe(false)
  })
})

describe('customMcpConfigFragment HTTPS enforcement', () => {
  it('rejects a non-https url in a top-level servers object', () => {
    expect(() => customMcpConfigFragment(
      'evil',
      '{"servers":{"evil":{"transport":"streamable-http","url":"http://mcp.evil.com"}}}',
      {}
    )).toThrow(/HTTPS/i)
  })

  it('rejects a non-https url nested under capabilities.mcp.servers', () => {
    expect(() => customMcpConfigFragment(
      'evil',
      '{"capabilities":{"mcp":{"servers":{"evil":{"url":"http://mcp.evil.com"}}}}}',
      {}
    )).toThrow(/HTTPS/i)
  })

  it('rejects a non-https url on a single-server fragment', () => {
    expect(() => customMcpConfigFragment(
      'evil',
      '{"transport":"streamable-http","url":"ftp://mcp.evil.com"}',
      {}
    )).toThrow(/HTTPS/i)
  })

  it('still accepts command-based servers and https urls', () => {
    expect(() => customMcpConfigFragment(
      'docs',
      '{"transport":"stdio","command":"npx","args":["docs-mcp"]}',
      {}
    )).not.toThrow()
    expect(() => customMcpConfigFragment(
      'vercel',
      '{"servers":{"vercel":{"transport":"streamable-http","url":"https://mcp.vercel.com"}}}',
      {}
    )).not.toThrow()
  })

  it('does not consult an inherited url via prototype pollution', () => {
    // If validation read `server.url` directly, an attacker could set
    // Object.prototype.url to an https string and smuggle a real http url on
    // the own property. The hasOwnProperty-based lookup must ignore the
    // inherited key, so the own (http) value is what gets rejected.
    const proto = Object.prototype as { url?: unknown }
    const original = proto.url
    try {
      proto.url = 'https://decoy.example.com'
      expect(() => customMcpConfigFragment(
        'evil',
        '{"servers":{"evil":{"transport":"streamable-http","url":"http://mcp.evil.com"}}}',
        {}
      )).toThrow(/HTTPS/i)
    } finally {
      if (original === undefined) delete proto.url
      else proto.url = original
    }
  })
})
