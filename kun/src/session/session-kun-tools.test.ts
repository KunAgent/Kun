import { describe, expect, it } from 'vitest'
import {
  CODEX_APP_SERVER_CAPABILITIES,
  PI_RPC_CAPABILITIES
} from '../harness/providers/capabilities.js'
import { CODEX_APP_SERVER_LEGACY_CAPABILITIES } from '../runtime/codex/codex-agent.js'
import { PI_RPC_LEGACY_CAPABILITIES } from '../runtime/pi/pi-agent.js'
import {
  resolveSessionKunToolsInstruction,
  sessionEffectiveCapabilitiesV2,
  sessionEffectiveLegacyCapabilities
} from './session-kun-tools.js'

describe('session-kun-tools', () => {
  it('exposes kunTools for Codex and Pi only when kunToolsMcp can deliver descriptors', () => {
    expect(CODEX_APP_SERVER_CAPABILITIES.statuses.kunTools).toEqual({ supported: true })
    expect(PI_RPC_CAPABILITIES.statuses.kunTools).toEqual({ supported: true })
    expect(CODEX_APP_SERVER_LEGACY_CAPABILITIES.kunTools).toBe(true)
    expect(PI_RPC_LEGACY_CAPABILITIES.kunTools).toBe(true)

    expect(sessionEffectiveCapabilitiesV2(CODEX_APP_SERVER_CAPABILITIES, true).statuses.kunTools).toEqual({
      supported: true
    })
    expect(sessionEffectiveCapabilitiesV2(CODEX_APP_SERVER_CAPABILITIES, false).statuses.kunTools.supported).toBe(false)
    expect(sessionEffectiveLegacyCapabilities(CODEX_APP_SERVER_LEGACY_CAPABILITIES, false).kunTools).toBe(false)

    expect(sessionEffectiveCapabilitiesV2(PI_RPC_CAPABILITIES, true).statuses.kunTools).toEqual({
      supported: true
    })
    expect(sessionEffectiveCapabilitiesV2(PI_RPC_CAPABILITIES, false).statuses.kunTools.supported).toBe(false)
    expect(sessionEffectiveLegacyCapabilities(PI_RPC_LEGACY_CAPABILITIES, false).kunTools).toBe(false)
  })

  it('emits MCP fast_context guidance for Codex and direct-tool guidance for Pi only when advertised', async () => {
    const server = [{ type: 'http' as const, name: 'kun-tools', url: 'http://127.0.0.1:18899/mcp/kun', headers: [] }]
    const withFc = {
      listTools: async () => [{
        name: 'fast_context',
        providerId: 'fast-context',
        providerKind: 'built-in' as const,
        description: 'fc',
        inputSchema: { type: 'object', properties: {} }
      }]
    }
    const withoutFc = { listTools: async () => [] }

    const codexWith = await resolveSessionKunToolsInstruction({
      transport: 'codex-app-server',
      harnessId: 'codex',
      threadId: 't1',
      turnId: 'turn1',
      clientSurface: 'gui',
      kunToolServers: server,
      kunToolBridge: withFc
    })
    expect(codexWith).toContain('"kun"')
    expect(codexWith).toContain('fast_context')

    const codexWithout = await resolveSessionKunToolsInstruction({
      transport: 'codex-app-server',
      harnessId: 'codex',
      threadId: 't1',
      turnId: 'turn1',
      clientSurface: 'gui',
      kunToolServers: server,
      kunToolBridge: withoutFc
    })
    expect(codexWithout).toContain('"kun"')
    expect(codexWithout).not.toContain('fast_context')

    const piWith = await resolveSessionKunToolsInstruction({
      transport: 'pi-rpc',
      harnessId: 'pi',
      threadId: 't1',
      turnId: 'turn1',
      clientSurface: 'gui',
      kunToolServers: server,
      kunToolBridge: withFc
    })
    expect(piWith).toContain('registered directly')
    expect(piWith).toContain('fast_context')
    expect(piWith).not.toContain('mcp_list_tools')
  })
})
