import type { ThreadRecord } from '../contracts/threads.js'
import type { Turn } from '../contracts/turns.js'
import type { BrowserController } from '../ports/browser-controller.js'

export const canvasBrowserTurn = (id?: string): boolean => id?.startsWith('canvas-browser:') === true

/** Bind once before the native model loop. No identifiers are recovered from
 * the prompt, link text, tool arguments or a previously running turn. */
export async function bindCanvasBrowser(
  controller: BrowserController | undefined, thread: ThreadRecord, turn: Turn,
  harness: string | undefined, signal: AbortSignal
): Promise<() => Promise<void>> {
  const id = turn.clientRequestId
  const sandbox = turn.sandboxMode ?? thread.sandboxMode
  if (!id || !canvasBrowserTurn(id) || turn.threadId !== thread.id || turn.clientSurface !== 'gui' ||
      turn.agentSurface !== 'code' || thread.roomContext || thread.executionUnit || thread.workspaceMode === 'ade' ||
      turn.imContext || turn.paperContext || turn.guiDesignArtifact || turn.orchestration !== 'direct' ||
      (turn.mode ?? thread.mode) !== 'agent' || (harness ?? turn.harnessId ?? thread.harnessId ?? 'kun') !== 'kun' ||
      !['workspace-write', 'danger-full-access'].includes(sandbox) || !controller?.readiness().available) {
    throw new Error('Canvas control requires a desktop Kun Code agent with Browser Use enabled. No action was taken.')
  }
  const control = (phase: 'bind' | 'release', abort: AbortSignal) => controller.execute({
    threadId: thread.id, turnId: turn.id, signal: abort, action: { action: 'snapshot' },
    canvas: { phase, clientRequestId: id, workspace: thread.workspace }
  })
  let released = false
  const release = async () => {
    if (released) return
    released = true
    // The turn signal may already be cancelled. Main also has a hard idle TTL.
    await control('release', AbortSignal.timeout(2500)).catch(() => undefined)
  }
  try {
    const response = await control('bind', AbortSignal.any([signal, AbortSignal.timeout(12_000)]))
    if (!response.ok || response.code !== 'bound') throw new Error('Canvas browser expired or changed. Reconnect the selected page.')
    signal.throwIfAborted()
    return release
  } catch (error) {
    await release()
    throw error
  }
}
