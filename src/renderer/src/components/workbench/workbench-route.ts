import { isRemoteWeb } from '../../lib/remote-mobile'

/**
 * Standalone Design and Rooms are no longer active workbench destinations.
 * Keep the legacy route values readable, but project them through the Code
 * shell: Design as a Kun surface, Rooms as Code conversations.
 */
export function normalizeWorkbenchRoute(route: string, remoteWeb = isRemoteWeb()): string {
  if (route === 'canvas') return remoteWeb ? 'chat' : route
  if (route === 'wardrobe') return remoteWeb ? route : 'chat'
  if (route === 'design' || route === 'ade') return 'chat'
  if (route === 'rooms') return 'agent-chat'
  return new Set([
    'chat', 'agent-chat', 'write', 'papers', 'settings', 'plugins', 'extensions', 'claw', 'board', 'schedule', 'workflow', 'artifacts', 'colab'
  ]).has(route) ? route : 'chat'
}
