import type { AdeHarnessReadiness, AdeHarnessTestResult } from '@shared/ade-harnesses'

/**
 * The most recent readiness check for one connection, kept so the result is
 * still there after the page is left, and so a result the runtime kept with
 * its proof shows up after a restart of the window.
 */
export type LastCheck = {
  readiness?: AdeHarnessReadiness
  evidence?: ReturnType<typeof handshakeEvidence>
  /** An `agentEnablement.` key or a raw message; empty when the check passed. */
  error: string
  errorDetail: string
  /** Epoch milliseconds the check finished. */
  at: number
  /** The connection the check was for; a result for another connection is never shown. */
  profileKey: string
}

/** Keep only the facts missing from persisted proofs, never account or handshake output. */
export function handshakeEvidence(result: AdeHarnessTestResult, id: string, profileKey: string) {
  if (result.level !== 'handshake' || result.harnessId !== id || result.readiness?.profileKey !== profileKey ||
    result.detect?.status?.harnessId !== id) return undefined
  const handshake = result.handshake
  const capabilities = handshake?.ok && handshake.supported ? handshake.capabilities : undefined
  return {
    transport: result.transport, version: result.detect.status.version,
    supported: handshake?.supported, ok: handshake?.ok, protocolVersion: handshake?.protocolVersion,
    imageInput: capabilities?.imageInput, nativeResume: capabilities?.sessionResume
  }
}

export function checkFromProof(readiness: AdeHarnessReadiness, profileKey: string): LastCheck {
  const at = Date.parse(readiness.checkedAt)
  return { readiness, error: '', errorDetail: '', at: Number.isFinite(at) ? at : 0, profileKey }
}

/** The newest check that belongs to `profileKey`. */
export function newestCheck(profileKey: string, ...candidates: ReadonlyArray<LastCheck | undefined>): LastCheck | undefined {
  let newest: LastCheck | undefined
  for (const candidate of candidates) {
    if (!candidate || candidate.profileKey !== profileKey) continue
    if (!newest || candidate.at >= newest.at) newest = candidate
  }
  return newest
}
