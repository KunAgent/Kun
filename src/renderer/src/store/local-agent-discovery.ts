import type { AdeHarnessRow } from '@shared/ade-harnesses'
import { getProvider } from '../agent/registry'
import { harnessRowAvailable, loadHarnesses, useHarnessStore } from './harness-store'

/** The regular list has a TTL and an in-flight guard. Never poll an idle desktop. */
export function watchLocalAgentCatalog(): (() => void) | undefined {
  if (typeof window === 'undefined' || !window.kunGui?.runtimeRequest || window.kunGui.isRemoteWeb) return
  const scan = (): void => {
    if (!document.hidden) void loadHarnesses(false, { waitMs: 3_000 })
  }
  scan()
  window.addEventListener('focus', scan)
  document.addEventListener('visibilitychange', scan)
  return () => {
    window.removeEventListener('focus', scan)
    document.removeEventListener('visibilitychange', scan)
  }
}

export function localChatAgent(row: AdeHarnessRow): boolean {
  const { definition: def } = row
  return def.builtin && !def.extension && !def.derivedFrom && def.availability !== 'retired' &&
    def.id !== 'kun' && def.transport !== 'native-loop' && def.transport !== 'application' && def.transport !== 'terminal' &&
    def.credentialModes.includes('native-login')
}

/** A forced renderer list alone can still return the runtime's cached 'not installed'. */
export async function rescanLocalAgents(rows: readonly AdeHarnessRow[], disabledIds: readonly string[]): Promise<void> {
  const probe = getProvider().probeHarness
  if (probe) {
    const pending = rows.filter((row) => localChatAgent(row) && !row.status.detecting &&
      !disabledIds.includes(row.definition.id) && !harnessRowAvailable(row))
    await Promise.allSettled(pending.map((row) => probe(row.definition.id)))
  }
  await loadHarnesses(true, { waitMs: 3_000 })
  if (useHarnessStore.getState().rowsError) throw new Error('Agent catalog unavailable')
}
