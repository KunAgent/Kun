import { app } from 'electron'
import {
  gotSingleInstanceLock,
  mainState,
  runningClawScheduleMcpServer
} from './main-app-context'
import { installRemoteIpcRegistry } from './remote/remote-ipc-registry'
import { releaseRuntimeDataRecoveryMigrationLock } from './main-migrations'
import {
  runtimeShutdown,
  stopCheckpointCleanupTimer,
  stopManagedRuntimesForQuit
} from './main-lifecycle'
import { stopRuntimeWatchdog } from './main-runtime-health'
import { requestProviderMutationFlush } from './provider-mutation-barrier'
import { exitSecondaryDesktopInstance, startMainApp } from './main-ready'
import { desktopProcessStack } from './runtime/desktop-process-stack'
import { notifyApplicationQuitting } from './app-quit-signal'
import { desktopSessionPower } from './remote-desktop/session-power'
import { beginOwnedProcessShutdown } from '../../kun/src/process/owned-process.js'
import { installMacosNativeExitGuard } from './runtime/macos-native-exit-guard'
import {
  packagedUpdateHandoffSmokeFailure,
  packagedUpdateHandoffSmokeRequested,
  runPackagedUpdateHandoffSmoke
} from './packaged-update-handoff-smoke'

export function startDesktopMainEntry(): void {
  if (!gotSingleInstanceLock) {
    void exitSecondaryDesktopInstance()
    return
  }
  // Record every ipcMain.handle channel before any registration so the Remote
  // gateway can dispatch browser invokes through the same handlers.
  installRemoteIpcRegistry()
  if (runningClawScheduleMcpServer) {
    // The MCP SDK (and its ajv validator) is only needed in this server mode.
    void import('./claw-schedule-mcp-server').then(
      ({ runClawScheduleMcpServerFromArgv }) => runClawScheduleMcpServerFromArgv(process.argv)
    ).catch((error) => {
      console.error('[claw-schedule-mcp] server failed:', error)
      process.exit(1)
    })
  } else if (packagedUpdateHandoffSmokeRequested()) {
    void runPackagedUpdateHandoffSmoke().then(
      () => app.exit(0),
      (error) => {
        process.stderr.write(`${packagedUpdateHandoffSmokeFailure(error)}\n`)
        app.exit(70)
      }
    )
  } else {
    void startMainApp()
  }

  app.on('window-all-closed', () => {
    app.quit()
  })

  let quitBarrierPromise: Promise<void> | null = null
  let quitBarrierCompleted = false
  let quitCleanupConfirmed = false
  installMacosNativeExitGuard(app, () => quitBarrierCompleted && quitCleanupConfirmed)

  app.on('before-quit', (event) => {
    if (quitBarrierCompleted) return
    event.preventDefault()
    if (quitBarrierPromise) return
    notifyApplicationQuitting()
    desktopSessionPower.shutdown()
    desktopProcessStack.beginStop(true)
    beginOwnedProcessShutdown()
    stopRuntimeWatchdog()
    stopCheckpointCleanupTimer()
    console.info('[kun-gui] application quit: cleanup starting')
    quitBarrierPromise = (async () => {
      try {
        await Promise.all([
          mainState.stopLocalSimulator?.(),
          import('./remote-simulator/engine').then((m) => m.stopBuiltinSimulatorEngines())
        ])
          .catch(() => console.warn('[kun-gui] simulator cleanup was not confirmed'))
        await import('./remote-terminal/engine').then((m) => m.stopBuiltinTerminalEngines())
          .catch(error => console.warn('[kun-gui] terminal cleanup was not confirmed; process guard will retry:', error))
        await import('./remote-desktop/engine').then((m) => m.stopBuiltinDesktopEngines())
          .catch(error => console.warn('[kun-gui] desktop cleanup was not confirmed:', error))
        try {
          mainState.protectedCredentialSurface?.dispose()
        } catch (error) {
          console.warn('[kun-gui] credential surface cleanup failed:', error)
        }
        try {
          const mutationFlush = await requestProviderMutationFlush(() => mainState.mainWindow)
          if (!mutationFlush.ok) {
            console.warn('[kun-gui] provider mutation flush did not complete before quit:', {
              errorCode: mutationFlush.errorCode,
              pendingProviderIds: mutationFlush.pendingProviderIds,
              mutationKinds: mutationFlush.mutationKinds
            })
          }
        } catch (error) {
          console.warn('[kun-gui] pre-quit resource cleanup failed:', error)
        }
        stopRuntimeWatchdog()
        stopCheckpointCleanupTimer()
        // Even an update-prepared quit must release the final session reservation.
        await stopManagedRuntimesForQuit().then(() => {
          quitCleanupConfirmed = runtimeShutdown.isStoppedForQuit
        }).catch((error) => {
          console.warn('[kun-gui] failed to stop Kun runtime:', error)
        })
        if (runtimeShutdown.isStoppedForQuit) {
          try { releaseRuntimeDataRecoveryMigrationLock() } catch (error) {
            console.error('[kun-gui] failed to release Runtime data recovery lock during quit:', error)
          }
        }
      } finally {
        quitBarrierCompleted = true
        console.info(`[kun-gui] application quit: cleanup confirmed=${quitCleanupConfirmed}`)
        app.quit()
      }
    })()
  })
}
