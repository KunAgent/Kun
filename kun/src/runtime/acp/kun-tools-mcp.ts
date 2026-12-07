/**
 * Native-session MCP descriptors stay stable while exact-turn grants are
 * activated/revoked around each prompt. A new native session gets a new opaque
 * identity. Revoked/in-flight grants cannot borrow authority from a later turn.
 * Tokens travel only in headers/env; never on argv or in persisted bindings.
 */
import type { WorkspaceRootSet } from '../workspace-roots.js'
import type { HarnessId } from '../../contracts/harness.js'
import type { ActingTurnModelRoute, TurnClientSurface } from '../../contracts/turns.js'
import { FAST_CONTEXT_TOOL_NAME } from '../../adapters/tool/fast-context-tool-provider.js'
import {
  HARNESS_TOKEN_PREFIX,
  type HarnessTokenService
} from '../../harness/harness-token-service.js'
import type { KunToolBridgeHost } from '../../harness/kun-tool-bridge-host.js'
import { projectKunToolsMcpList } from '../../harness/providers/mcp-tool-list.js'
import { buildDelegatedFastContextInstruction } from '../../prompt/kun-prompt-context.js'
import { capabilityFlagOn, type McpServer } from './acp-schema.js'

/**
 * Stable session-level guidance for harnesses attached to Kun's MCP bridge.
 * Lazy MCP clients (such as Devin) only list server names until the model
 * explicitly queries `mcp_list_tools`, so name the server and its desktop
 * canvas surface without granting ambient authority.
 */
export function buildKunToolsMcpInstruction(
  serverName: string,
  surface: TurnClientSurface,
  options: { fastContext?: boolean; directTools?: boolean } = {}
): string {
  const desktopSurfaces = surface === 'gui'
    ? 'the built-in editable Kun canvas (mcp_kun_canvas_canvas_create, mcp_kun_canvas_canvas_open, mcp_kun_canvas_canvas_read, mcp_kun_canvas_canvas_apply, mcp_kun_canvas_canvas_list, mcp_kun_canvas_canvas_export), UI design boards, interactive widgets, '
    : ''
  const fastContextSummary = options.fastContext ? 'fast repository retrieval (fast_context), ' : ''
  if (options.directTools) {
    return [
      `Kun-managed capabilities (${fastContextSummary}${desktopSurfaces}MCP tools, skills, memory, media, and delegation) are registered directly as Kun tools when advertised for this turn.`,
      ...(options.fastContext ? [buildDelegatedFastContextInstruction({ toolName: FAST_CONTEXT_TOOL_NAME })] : []),
      'Use only the tools actually advertised for this turn; their execution remains governed by Kun approval and sandbox policy.'
    ].join(' ')
  }
  const target = options.fastContext
    ? (surface === 'gui' ? 'fast_context, a Kun canvas, or a Kun tool' : 'fast_context or a Kun tool')
    : (surface === 'gui' ? 'a Kun canvas or Kun tool' : 'a Kun tool')
  return [
    `Kun-managed capabilities (${fastContextSummary}${desktopSurfaces}MCP tools, skills, memory, media, and delegation) are exposed on the "${serverName}" MCP server when advertised for this turn.`,
    `If your client loads MCP tools lazily, list tools on "${serverName}" (for example via mcp_list_tools) before concluding ${target} is unavailable.`,
    ...(options.fastContext
      ? [buildDelegatedFastContextInstruction({ toolName: FAST_CONTEXT_TOOL_NAME, serverName })]
      : []),
    'Use only the tools actually advertised for this turn; their execution remains governed by Kun approval and sandbox policy.'
  ].join(' ')
}

/** Check whether `fast_context` survives the harness's exact wire projection for this turn. */
export async function isFastContextAdvertisedForTurn(
  bridge: Pick<KunToolBridgeHost, 'listTools'> | undefined,
  input: {
    threadId: string
    turnId: string
    harnessId: string
    actingModelRoute?: ActingTurnModelRoute
  }
): Promise<boolean> {
  if (!bridge) return false
  try {
    const tools = await bridge.listTools(input.threadId, input.turnId, {
      ...(input.actingModelRoute ? { actingModelRoute: input.actingModelRoute } : {})
    })
    return projectKunToolsMcpList(tools, input.harnessId).tools.some(
      (tool) => tool.name === FAST_CONTEXT_TOOL_NAME
    )
  } catch {
    return false
  }
}

/** What an agent's `initialize` response advertises for MCP transports. */
export type AcpMcpCapabilities = {
  http?: boolean | Record<string, unknown> | null
  sse?: boolean | Record<string, unknown> | null
  stdio?: boolean | Record<string, unknown> | null
}

export type KunToolsMcpProviderDeps = {
  tokens: HarnessTokenService
  /** Loopback `kun serve` endpoint; empty when the runtime is not serve-hosted. */
  endpoint: () => string | undefined
  /** Spawn-ready kun CLI invocation (`kunCommandParts`). */
  command: () => { command: string; args: string[] }
  /** Token env var handed to the stdio `mcp-bridge` child. */
  tokenEnvVar?: string
}

export type KunToolsMcpInput = {
  workspaceRoots?: WorkspaceRootSet
  threadId: string
  turnId: string
  harnessId: HarnessId
  credentialIdentity: string
  /** Opaque connection-local native session identity; never shared across sessions. */
  sessionKey?: string
  mcpCapabilities?: AcpMcpCapabilities | undefined
}

export class KunToolsMcpProvider {
  private readonly rootsByTurn = new Map<string, { threadId: string; roots: WorkspaceRootSet }>()
  private readonly turnGrants = new Map<string, string[]>()
  private issueCount = 0

  constructor(private readonly deps: KunToolsMcpProviderDeps) {}

  /**
   * Build the `mcpServers` entries for one session request. Returns `[]` when
   * the runtime is not serve-hosted — the agent then sees no Kun tools,
   * matching the `kunTools` capability declaration.
   */
  servers(input: KunToolsMcpInput): McpServer[] {
    const baseUrl = this.deps.endpoint()?.trim()
    if (!baseUrl) return []
    if (input.workspaceRoots) {
      this.rootsByTurn.set(input.turnId, { threadId: input.threadId, roots: input.workspaceRoots })
    }
    const url = `${baseUrl.replace(/\/$/, '')}/mcp/kun`
    const token = this.deps.tokens.issue({
      threadId: input.threadId,
      harnessId: input.harnessId,
      // Live native sessions retain their bearer; every activation carries a
      // new exact-turn grant object. Legacy callers still rotate per issue.
      credentialIdentity: `${input.credentialIdentity}\u0000kun-tools\u0000${input.sessionKey ?? `${input.turnId}:${this.issueCount++}`}`,
      turnId: input.turnId,
      scopes: ['kun-tools']
    })
    const grants = this.turnGrants.get(input.turnId) ?? []
    grants.push(token.slice(HARNESS_TOKEN_PREFIX.length, token.indexOf('.')))
    this.turnGrants.set(input.turnId, grants)

    const mcp = input.mcpCapabilities
    // An agent that explicitly disables stdio and does not advertise http
    // cannot take a descriptor at all — report none instead of lying.
    if (mcp && !capabilityFlagOn(mcp.http) && mcp.stdio === false) return []
    if (mcp && capabilityFlagOn(mcp.http)) {
      return [
        {
          type: 'http',
          name: 'kun-tools',
          url,
          headers: [{ name: 'Authorization', value: `Bearer ${token}` }]
        }
      ]
    }
    // ACP stdio descriptors carry no `type` field — presence of command/args
    // implies the stdio transport.
    const { command, args } = this.deps.command()
    return [
      {
        name: 'kun-tools',
        command,
        args: [...args, 'mcp-bridge', '--token-env', this.deps.tokenEnvVar ?? 'KUN_TOOLS_TOKEN'],
        env: [
          { name: this.deps.tokenEnvVar ?? 'KUN_TOOLS_TOKEN', value: token },
          { name: 'KUN_MCP_URL', value: url }
        ]
      }
    ]
  }

  /** Whether this runtime can hand out descriptors (serve-hosted endpoint). */
  canDeliver(): boolean {
    return Boolean(this.deps.endpoint()?.trim())
  }

  workspaceRootsForTurn(threadId: string, turnId: string): WorkspaceRootSet | undefined {
    const snapshot = this.rootsByTurn.get(turnId)
    return snapshot?.threadId === threadId ? snapshot.roots : undefined
  }

  /** Revoke every grant issued for this turn (success, failure, or abort). */
  revokeTurn(turnId: string): void {
    this.rootsByTurn.delete(turnId)
    const grants = this.turnGrants.get(turnId)
    if (!grants) return
    this.turnGrants.delete(turnId)
    for (const grantId of grants) this.deps.tokens.revokeGrant(grantId, turnId)
  }
}


