import { app } from 'electron'
import { relaunchApp } from './relaunch-app'
import { runtimeProcessIsAlive } from '../../kun/src/server/runtime-process-identity.js'
import {
  GUI_UPDATE_BACKUP_GRACE_MS,
  GUI_UPDATE_MAX_HEALTH_ATTEMPTS,
  clearGuiUpdateRecovery,
  clearPendingUpdate,
  clearPendingUpdateResult,
  pendingUpdateHandoffIsRecent,
  readGuiUpdateRecovery,
  readInstallerUpdateTransaction,
  readPendingUpdate,
  readPendingUpdateResult,
  writePendingUpdateResult,
  writeGuiUpdateRecovery,
  type InstallerRecoveryEnvironment,
  type InstallerUpdateTransaction
} from './gui-updater-pending'
import { resolveUpdateTransactionFacts } from './update-transaction-states'
import { finalizeUpdateTransactionAndCleanup, scheduleUpdateRollbackAfterExit } from './update-transaction-helper'

export type UpdateBootstrapRecoveryDeps = {
  platform: NodeJS.Platform
  version: () => string
  scheduleRollback: typeof scheduleUpdateRollbackAfterExit
  relaunch: () => void
  exit: (code: number) => void
  now?: () => number
  terminateInstaller?: (pid: number, processIdentity: string) => void | Promise<void>
  readTransaction?: (match: { oldVersion: string, newVersion: string, installDir?: string }) => Promise<InstallerUpdateTransaction | null>
  installerIsAlive?: typeof runtimeProcessIsAlive
  log?: (message: string) => void
}

const defaultDeps: UpdateBootstrapRecoveryDeps = {
  platform: process.platform,
  version: () => app.getVersion(),
  scheduleRollback: scheduleUpdateRollbackAfterExit,
  relaunch: relaunchApp,
  exit: (code) => app.exit(code),
  terminateInstaller: (pid) => {
    try { process.kill(pid) } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
    }
  }
}

/** A stuck prepared installer must not leave the old GUI and installer spinning forever. */
export const GUI_UPDATE_INSTALLER_STALL_TIMEOUT_MS = 10 * 60_000

export function installerTransactionIsStalled(
  transaction: Pick<InstallerUpdateTransaction, 'phase' | 'updatedAt'>,
  now = Date.now()
): boolean {
  if (transaction.phase !== 'prepared' || !transaction.updatedAt) return false
  const updatedAt = Date.parse(transaction.updatedAt)
  return Number.isFinite(updatedAt) && updatedAt <= now && now - updatedAt >= GUI_UPDATE_INSTALLER_STALL_TIMEOUT_MS
}

type InstallerRecoveryContext = {
  recoveryEnvironment: InstallerRecoveryEnvironment
  backupDir?: string
  transactionState: string
}

/**
 * Resolve the authoritative rollback context. The installer transaction file
 * wins over the GUI result file: a crash between the payload cutover and the
 * installer result write leaves the transaction as the only rollback record.
 */
async function resolveInstallerRecoveryContext(
  deps: UpdateBootstrapRecoveryDeps,
  pending: { oldVersion: string, newVersion: string, installDir?: string }
): Promise<InstallerRecoveryContext | null> {
  const result = await readPendingUpdateResult()
  const resultState = result?.outcome === 'success' ? result.transactionState : undefined
  if (result?.outcome === 'success' && result.recoveryEnvironment) {
    return {
      recoveryEnvironment: result.recoveryEnvironment,
      backupDir: result.backupDir,
      transactionState: resultState ?? ''
    }
  }

  const transaction = await readBootstrapTransaction(deps, pending)
  if (transaction && resolveUpdateTransactionFacts(transaction.phase).countsAsInstalled) {
    return {
      recoveryEnvironment: transaction.recoveryEnvironment,
      backupDir: transaction.backupDir || undefined,
      transactionState: transaction.phase
    }
  }
  return null
}

async function readBootstrapTransaction(deps: UpdateBootstrapRecoveryDeps,
  pending: { oldVersion: string; newVersion: string; installDir?: string }): Promise<InstallerUpdateTransaction | null> {
  try {
    return await (deps.readTransaction ?? ((match) => readInstallerUpdateTransaction(match, { platform: deps.platform })))(pending)
  } catch (error) {
    // Refused elevation is retryable, not proof that rollback authority vanished.
    deps.log?.(`[kun-gui updater] transaction inspection deferred: ${String(error)}`)
    throw error
  }
}

async function startRecoveryFromCommittedUpdate(deps: UpdateBootstrapRecoveryDeps) {
  const pending = await readPendingUpdate()
  if (!pending || deps.version() !== pending.newVersion) return null
  const context = await resolveInstallerRecoveryContext(deps, pending)
  if (!context) return null
  if (!resolveUpdateTransactionFacts(context.transactionState).countsAsInstalled) return null
  return writeGuiUpdateRecovery({
    installedVersion: pending.newVersion,
    oldVersion: pending.oldVersion,
    channel: pending.channel,
    verifiedAt: new Date().toISOString(),
    healthAttempts: 0,
    bootAttempts: 0,
    backupDir: context.backupDir,
    transactionRoot: undefined,
    journalPath: undefined,
    recoveryEnvironment: context.recoveryEnvironment,
    backupExpiresAt: new Date(Date.now() + GUI_UPDATE_BACKUP_GRACE_MS).toISOString()
  })
}

export function installerOwnsUpdateCutover(
  transaction: InstallerUpdateTransaction | null,
  isAlive: typeof runtimeProcessIsAlive = runtimeProcessIsAlive
): boolean {
  return Boolean(transaction?.installerPid && transaction.installerProcessIdentity &&
    ['prepared', 'payload_switched', 'awaiting_health', 'cleanup_pending', 'rolling_back'].includes(transaction.phase) &&
    isAlive(transaction.installerPid, {
      startedAt: transaction.installerProcessIdentity.slice('win32-v1:'.length),
      processIdentity: transaction.installerProcessIdentity
    }))
}

/** Runs before services and the Kun runtime load so startup crashes count. */
export async function recoverUpdateBeforeRuntimeStart(
  deps: UpdateBootstrapRecoveryDeps = defaultDeps
): Promise<boolean> {
  if (deps.platform !== 'win32') return false
  const now = deps.now?.() ?? Date.now()
  const [pending, result] = await Promise.all([readPendingUpdate(), readPendingUpdateResult()])
  let transaction: InstallerUpdateTransaction | null = null
  let inspectionDeferred = false
  if (pending) {
    try { transaction = await readBootstrapTransaction(deps, pending) }
    catch {
      inspectionDeferred = true
      if (!await readGuiUpdateRecovery() && result?.outcome !== 'success') {
        // Unknown cutover ownership must not start Runtime or discard authority.
        deps.exit(0)
        return true
      }
      transaction = null
    }
    const recentHandoff = Boolean(!result && pending && deps.version() === pending.oldVersion &&
      pendingUpdateHandoffIsRecent(pending, now))
    const installerOwnsCutover = installerOwnsUpdateCutover(transaction, deps.installerIsAlive)
    if (installerOwnsCutover && transaction && installerTransactionIsStalled(transaction, now)) {
      deps.log?.('[kun-gui updater] prepared installer exceeded its bounded handoff deadline; terminating owned installer')
      try {
        await deps.terminateInstaller?.(transaction.installerPid!, transaction.installerProcessIdentity!)
      } catch (error) {
        deps.log?.(`[kun-gui updater] could not terminate stalled installer: ${String(error)}`)
      }
      try {
        await writePendingUpdateResult({
          outcome: 'aborted',
          code: 'installer_timeout',
          message: 'The Windows update installer stopped responding during the prepared stage; recovery will retry safely.',
          phase: 'prepared',
          transactionState: 'prepared',
          rollbackOutcome: 'not_started',
          backupDir: transaction.backupDir || undefined,
          recoveryEnvironment: transaction.recoveryEnvironment
        })
      } catch (error) {
        deps.log?.(`[kun-gui updater] could not record stalled installer result: ${String(error)}`)
      }
      deps.exit(0)
      return true
    }
    if (installerOwnsCutover || (recentHandoff && (!transaction || transaction.phase === 'prepared'))) {
      // Do not clear pending recovery or arm runtime/watchdog recovery while
      // the exact installer still owns cutover. Health probes use a separate entry.
      deps.log?.('[kun-gui updater] startup deferred while the update installer handoff is active')
      deps.exit(0)
      return true
    }
  }
  // Refused inspection cannot authorize summary-only cleanup or charge a
  // failed new-payload boot to the old executable that is already running.
  if (pending && inspectionDeferred && deps.version() === pending.oldVersion) return false
  if (pending && transaction?.phase === 'rolled_back' && deps.version() === pending.oldVersion) {
    // The old payload is already restored. Retrying administrative cleanup must
    // neither count as another failed new-payload boot nor request rollback again.
    try {
      const outcome = await finalizeUpdateTransactionAndCleanup({ environment: transaction.recoveryEnvironment,
        backupDir: transaction.backupDir }, { platform: deps.platform })
      if (outcome.kind === 'unconfirmed') deps.log?.('[kun-gui updater] restored payload cleanup is deferred')
    } catch (error) { deps.log?.(`[kun-gui updater] restored payload cleanup deferred: ${String(error)}`) }
    return false
  }
  if (pending && result?.outcome === 'success' && deps.version() === pending.oldVersion) {
    await Promise.all([clearGuiUpdateRecovery(), clearPendingUpdate(), clearPendingUpdateResult()])
    return false
  }
  const recovery = await readGuiUpdateRecovery() ?? await startRecoveryFromCommittedUpdate(deps)
  if (!recovery) return false

  if (Date.now() >= Date.parse(recovery.backupExpiresAt)) {
    // An expired grace window must not silently drop the recovery record:
    // without it the running payload loses its only rollback owner. Log and
    // keep the record so runtime reconciliation performs the expiry decision
    // (finalize, rollback, or block) with the full helper available.
    deps.log?.('[kun-gui updater] update backup grace window expired before runtime start')
    return false
  }

  const bootAttempts = (recovery.bootAttempts ?? 0) + 1
  await writeGuiUpdateRecovery({ ...recovery, bootAttempts })
  if (bootAttempts < GUI_UPDATE_MAX_HEALTH_ATTEMPTS || !recovery.recoveryEnvironment) return false

  try {
    await deps.scheduleRollback(recovery.recoveryEnvironment)
  } catch (error) {
    console.error('[kun-gui updater] failed to recover update before runtime start:', error)
    return false
  }
  deps.exit(0)
  return true
}
