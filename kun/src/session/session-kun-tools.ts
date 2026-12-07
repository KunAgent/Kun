import {
  unsupported,
  type HarnessCapabilities
} from '../contracts/harness-capabilities.js'
import type { HarnessTransport } from '../contracts/harness.js'
import type { ActingTurnModelRoute, TurnClientSurface } from '../contracts/turns.js'
import type { KunToolBridgeHost } from '../harness/kun-tool-bridge-host.js'
import type { McpServer } from '../runtime/acp/acp-schema.js'
import {
  buildKunToolsMcpInstruction,
  isFastContextAdvertisedForTurn
} from '../runtime/acp/kun-tools-mcp.js'
import { CODEX_KUN_TOOLS_SERVER_NAME } from '../runtime/codex/codex-kun-tools.js'
import type { DelegatedRuntimeCapabilities } from '../runtime/delegated-turn-runtime.js'

const KUN_TOOLS_UNAVAILABLE_MESSAGE =
  'Kun Tools MCP requires a serve-hosted runtime to deliver descriptors'

/** Narrow static legacy capability flags when the runtime cannot deliver Kun Tools grants. */
export function sessionEffectiveLegacyCapabilities(
  base: DelegatedRuntimeCapabilities,
  kunToolsDeliverable: boolean
): DelegatedRuntimeCapabilities {
  if (!base?.kunTools || kunToolsDeliverable) return base
  return { ...base, kunTools: false }
}

/** Mirror `acpStaticCapabilities`: only claim `kunTools` when this runtime can issue descriptors. */
export function sessionEffectiveCapabilitiesV2(
  base: HarnessCapabilities,
  kunToolsDeliverable: boolean
): HarnessCapabilities {
  if (!base?.statuses?.kunTools?.supported || kunToolsDeliverable) return base
  return {
    ...base,
    statuses: {
      ...base.statuses,
      kunTools: unsupported('not-implemented', { message: KUN_TOOLS_UNAVAILABLE_MESSAGE })
    }
  }
}

/** Build the turn-scoped Kun Tools instruction, gated on real `fast_context` wire advertisement. */
export async function resolveSessionKunToolsInstruction(input: {
  transport: HarnessTransport
  harnessId: string
  threadId: string
  turnId: string
  clientSurface: TurnClientSurface
  actingModelRoute?: ActingTurnModelRoute
  kunToolServers?: readonly McpServer[]
  kunToolBridge?: Pick<KunToolBridgeHost, 'listTools'>
}): Promise<string | undefined> {
  if (!input.kunToolServers?.length) return undefined
  const serverName = input.harnessId === 'codex'
    ? CODEX_KUN_TOOLS_SERVER_NAME
    : input.kunToolServers[0]!.name
  const fastContext = await isFastContextAdvertisedForTurn(input.kunToolBridge, {
    threadId: input.threadId,
    turnId: input.turnId,
    harnessId: input.harnessId,
    actingModelRoute: input.actingModelRoute
  })
  return buildKunToolsMcpInstruction(serverName, input.clientSurface, {
    fastContext,
    directTools: input.transport === 'pi-rpc'
  })
}
