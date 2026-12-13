import { type AccountSession } from '@kun/extension-api'
import type { ExtensionPrincipal as HostExtensionPrincipal } from '../extensions/host-process.js'
import type { JsonValue } from '../extensions/types.js'
import type { ExtensionPrincipal } from './extension-agent-service.js'

export interface ExtensionHostBrokerOperations {
  completePkceAccountSession(input: {
    principal: ExtensionPrincipal
    sessionId: string
    callbackUrl: string
  }): Promise<AccountSession>;
  disposeExtension(extensionId: string): Promise<void>;
  disposeExtensionWorkspace(extensionId: string, workspaceId: string): Promise<void>;
  disposeHost(hostPrincipalValue: HostExtensionPrincipal): Promise<void>;
  disposeViewSession(viewSessionId: string): number;
  dispose(): Promise<void>;
}
