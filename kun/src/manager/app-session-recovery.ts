import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { z } from 'zod'
import { sameAppSessionOwner, type AppSessionOwner } from '../contracts/app-session-owner.js'
import { requireRuntimeProcessIdentity, runtimeProcessIsAlive } from '../server/runtime-process-identity.js'
import {
  AppSessionConflictError, AppSessionParticipantSchema, AppSessionReservationSchema,
  canonicalSessionPath, isAppSessionParticipantFile, type AppSessionReservation
} from './app-session-reservation.js'
import { readManagerHandoffDiscoveryStrict, removeManagerDiscovery, withManagerStartLock } from './manager-discovery.js'

type Reservation = z.infer<typeof AppSessionReservationSchema>
type Participant = z.infer<typeof AppSessionParticipantSchema>

/** Stop a dead application's recorded consumers before its data writer.
 * An unresponsive HTTP endpoint is not identity evidence. */
export async function retireOrphanedAppSessionManager(input: AppSessionReservation['profile'] & {
  signal?: AbortSignal
  expectedOwner?: AppSessionOwner
  graceMs?: number
  exitTimeoutMs?: number
}): Promise<void> {
  const profile = {
    dataDir: await canonicalSessionPath(input.dataDir),
    controlDir: await canonicalSessionPath(input.controlDir),
    settingsPath: await canonicalSessionPath(input.settingsPath)
  }
  const paths = [...new Set([join(profile.dataDir, '.app-session'),
    join(profile.controlDir, '.app-session'), `${profile.settingsPath}.kun-app-session`])].sort()
  // Use the same ordered election locks as acquisition. Hold them until the
  // exact process exits; a competing desktop must not replace the evidence.
  const lock = (index: number): Promise<void> => index === paths.length
    ? recover()
    : withManagerStartLock(`${paths[index]}.election`, () => lock(index + 1), input.signal)
  await lock(0)

  async function recover(): Promise<void> {
    input.signal?.throwIfAborted()
    const states = await Promise.all(paths.map(readReservation))
    // An unreadable record is not evidence that its owner exited. Stopping
    // processes on unknown ownership is destructive, so the claim path repairs
    // that path instead: it verifies live owners and archives the rest.
    if (states.some((state) => state.kind === 'unreadable')) return
    const records = states.map((state) => state.kind === 'record' ? state.value : null)
    const reservation = records.find((record) => record !== null)
    if (!reservation) return
    if (input.expectedOwner && !sameAppSessionOwner(input.expectedOwner, reservation.owner)) {
      throw new AppSessionConflictError(profile.dataDir, 'application session changed before recovery')
    }
    for (const record of records) {
      if (!record || record.token !== reservation.token || !sameAppSessionOwner(record.owner, reservation.owner) ||
        Object.entries(profile).some(([key, value]) => record[key as keyof typeof profile] !== value)) {
        throw new Error('Application session recovery could not verify all profile reservations')
      }
    }
    const assertOwnerExited = () => {
      input.signal?.throwIfAborted()
      const owner = reservation.owner
      if (runtimeProcessIsAlive(owner.ownerPid, {
        startedAt: owner.ownerStartedAt, processIdentity: owner.ownerProcessIdentity
      })) throw new AppSessionConflictError(profile.dataDir, `application pid ${owner.ownerPid} is still running; close it before retrying`)
    }
    assertOwnerExited()
    const snapshots = await Promise.all(paths.map(readParticipants))
    const verified = verifiedLiveParticipants(snapshots)
    const live = verified.targets
    if (live.length === 0) return
    const manager = await readManagerHandoffDiscoveryStrict(profile.controlDir)
    if (manager && (!manager.appOwner || !sameAppSessionOwner(manager.appOwner, {
      ...reservation.owner, generation: manager.appOwner.generation
    }) || await canonicalSessionPath(manager.dataDir) !== profile.dataDir ||
      await canonicalSessionPath(manager.settingsPath) !== profile.settingsPath)) {
      throw new Error('Leftover Manager does not match the recorded application session')
    }
    const managers = live.filter((entry) => entry.instanceId.startsWith('manager-'))
    const runtimes = live.filter((entry) => !entry.instanceId.startsWith('manager-'))
    // Manager close unpublishes discovery before the process exits. If exit
    // stalls, the dead owner, all canonical claims and verified process birth
    // identities still authorize explicit recovery. An existing discovery must
    // agree with those claims; an invalid record is rejected by the strict read.
    if (manager && (managers.some((entry) => !manager.appOwner || entry.pid !== manager.pid ||
      entry.instanceId !== `manager-${manager.appOwner.generation}`) ||
      (runtimeProcessIsAlive(manager.pid, manager) && !managers.some((entry) => entry.pid === manager.pid)))) {
      throw new Error('Leftover Manager does not match the recorded application session')
    }
    const assertEvidence = async () => {
      assertOwnerExited()
      for (const path of paths) {
        const current = await readReservation(path)
        if (current.kind !== 'record' || JSON.stringify(current.value) !== JSON.stringify(reservation)) {
          throw new Error('Application session changed during recovery; retry to recheck ownership')
        }
      }
      const current = await readManagerHandoffDiscoveryStrict(profile.controlDir)
      if (current && JSON.stringify(current) !== JSON.stringify(manager)) {
        throw new Error('Manager identity changed during recovery')
      }
      const remaining = await Promise.all(paths.map(readParticipants))
      const remainingVerified = verifiedLiveParticipants(remaining)
      if (remainingVerified.records.some((entry) => !verified.records.some((original) => sameParticipant(entry, original))) ||
        verified.records.some((entry) => runtimeProcessIsAlive(entry.pid, entry) &&
          remaining.some((snapshot) => !snapshot.some((current) => sameParticipant(entry, current))))) {
        throw new Error('Application participants changed during recovery')
      }
      assertOwnerExited()
    }
    const signalParticipant = async (participant: Participant, signal: NodeJS.Signals) => {
      await assertEvidence()
      // The liveness helper deliberately treats inspection failures as alive.
      // Sending a signal requires positive birth identity, including at escalation.
      if (!verifySignalTarget(participant)) return
      input.signal?.throwIfAborted()
      try { process.kill(participant.pid, signal) } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
      }
    }
    const stopParticipants = async (participants: Participant[], graceMs: number) => {
      for (const participant of participants) await signalParticipant(participant, 'SIGTERM')
      await waitForExit(participants, graceMs, input.signal)
      for (const participant of participants) {
        if (runtimeProcessIsAlive(participant.pid, participant)) await signalParticipant(participant, 'SIGKILL')
      }
      await waitForExit(participants, input.exitTimeoutMs ?? 2_000, input.signal)
      const remaining = participants.filter((entry) => runtimeProcessIsAlive(entry.pid, entry))
      if (remaining.length) {
        throw new Error(`Leftover Kun processes did not exit (pid ${remaining.map((entry) => entry.pid).join(', ')}); ownership has been preserved`)
      }
    }
    // Verify the entire set before stopping anything. Records in all canonical
    // claims, not a port scan or stale PID alone, grant orphan recovery authority.
    for (const participant of live) verifySignalTarget(participant)
    // Leave time for serve's own 10-second cleanup deadline before escalation.
    await stopParticipants(runtimes, input.graceMs ?? 15_000)
    await assertEvidence()
    // A Manager may co-host the desktop Runtime in-process, whose shutdown
    // takes up to 10 seconds before Manager closes its stores.
    const managerGraceMs = input.graceMs ?? (runtimes.length === 0 || verified.hasCoHostedRuntime ? 15_000 : 3_000)
    await stopParticipants(managers, managerGraceMs)
    await assertEvidence()
    if (manager) await removeManagerDiscovery(profile.controlDir, manager.instanceId, manager)
    // Acquisition reclaims the dead session claims. Never remove business data.
  }
}

type ReservationState =
  | { kind: 'record'; value: Reservation }
  | { kind: 'missing' }
  | { kind: 'unreadable' }

async function readReservation(path: string): Promise<ReservationState> {
  let text: string
  try { text = await readFile(join(path, 'owner.json'), 'utf8') } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { kind: 'missing' }
    throw error
  }
  try { return { kind: 'record', value: AppSessionReservationSchema.parse(JSON.parse(text)) } }
  catch { return { kind: 'unreadable' } }
}

async function readParticipants(path: string): Promise<Participant[]> {
  const entries = await readdir(path)
  return Promise.all(entries.filter(isAppSessionParticipantFile).sort().map(async (name) =>
    AppSessionParticipantSchema.parse(JSON.parse(await readFile(join(path, name), 'utf8')))))
}

function sameParticipant(left: Participant, right: Participant): boolean {
  return left.pid === right.pid && left.instanceId === right.instanceId &&
    left.startedAt === right.startedAt && left.processIdentity === right.processIdentity
}

type VerifiedLiveParticipants = {
  targets: Participant[]
  records: Participant[]
  hasCoHostedRuntime: boolean
}

function participantKey(entry: Participant): string {
  return `${entry.pid}\0${entry.instanceId}\0${entry.startedAt}\0${entry.processIdentity}`
}

function verifiedLiveParticipants(snapshots: Participant[][]): VerifiedLiveParticipants {
  const byPid = new Map<number, Participant[]>()
  const records: Participant[] = []
  const candidates = new Map(snapshots.flat().map((entry) => [participantKey(entry), entry]))
  for (const entry of candidates.values()) {
    if (!runtimeProcessIsAlive(entry.pid, entry)) continue
    if (snapshots.some((snapshot) => !snapshot.some((current) => sameParticipant(entry, current)))) {
      throw new Error('Application participant identities do not match all profile reservations')
    }
    records.push(entry)
    const group = byPid.get(entry.pid)
    if (group) group.push(entry)
    else byPid.set(entry.pid, [entry])
  }
  const targets: Participant[] = []
  let hasCoHostedRuntime = false
  for (const [pid, group] of byPid) {
    if (group.length === 1) {
      targets.push(group[0]!)
      continue
    }
    const expectedIdentity = group[0]!.processIdentity
    if (group.some((entry) => entry.processIdentity !== expectedIdentity)) {
      throw new Error(`Application participant birth identities conflict for pid ${pid}`)
    }
    const managerEntries = group.filter((entry) => entry.instanceId.startsWith('manager-'))
    if (managerEntries.length > 1) {
      throw new Error(`Multiple Manager participant records share pid ${pid}`)
    }
    if (managerEntries.length === 0) {
      throw new Error(`Conflicting Runtime participant records share pid ${pid}`)
    }
    // Pre-fix sessions recorded both manager-<gen> and its in-process co-hosted
    // Runtime(s) under one PID and birth identity. All records matched across
    // every claim above, so collapse them onto the Manager target.
    hasCoHostedRuntime = true
    targets.push(managerEntries[0]!)
  }
  return { targets, records, hasCoHostedRuntime }
}

function verifySignalTarget(participant: Participant): boolean {
  if (!runtimeProcessIsAlive(participant.pid, participant)) return false
  try {
    if (participant.pid !== process.pid && requireRuntimeProcessIdentity(participant.pid) === participant.processIdentity) return true
  } catch (error) {
    if (!runtimeProcessIsAlive(participant.pid, participant)) return false
    throw error
  }
  throw new Error(`Leftover Kun process identity could not be verified (pid ${participant.pid})`)
}

async function waitForExit(participants: Participant[], timeoutMs: number, signal?: AbortSignal): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (participants.some((entry) => runtimeProcessIsAlive(entry.pid, entry)) && Date.now() < deadline) {
    signal?.throwIfAborted()
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  signal?.throwIfAborted()
}
