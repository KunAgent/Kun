import { app, protocol } from 'electron'
import { installProcessCrashBoundary } from '../../kun/src/shared/process-crash-boundary'
import { reportDesktopFatal } from './desktop-fatal-log'
import { installFromMacDmg, isMacDmgLaunch } from './macos-dmg-install'
import { registerAppSchemes } from './privileged-schemes'
import { acceptWidgetAppLaunch } from './widget-apps/activation'
import {
  appendUpdateHealthProgress,
  UPDATE_HEALTH_INTERNAL_TIMEOUT_MS,
  updateHealthDiagnosticBasePath,
  writeUpdateHealthBootstrapFailure
} from './update-health-bootstrap'

installProcessCrashBoundary({ component: 'desktop', onFatal: reportDesktopFatal, exit: (code) => app.exit(code) })
registerAppSchemes(protocol)
// Launch Services may deliver a cold URL while the desktop entry is still importing.
app.on('open-url', (event, url) => {
  if (acceptWidgetAppLaunch(url)) event.preventDefault()
})

const HEALTH_PATH_ARG = '--kun-update-health-check='
const HEALTH_TOKEN_ARG = '--kun-update-health-token='
const HEALTH_TARGET_ARG = '--kun-update-target='

function bootstrapArgumentValue(prefix: string): string {
  for (const argument of process.argv) {
    const offset = argument.indexOf(prefix)
    if (offset < 0) continue
    const remainder = argument.slice(offset + prefix.length).trimStart()
    if (!remainder) return ''
    const quote = remainder[0] === '"' || remainder[0] === "'" ? remainder[0] : ''
    if (quote) {
      const end = remainder.indexOf(quote, 1)
      return (end < 0 ? remainder.slice(1) : remainder.slice(1, end)).trim()
    }
    const nextFlag = remainder.search(/\s+--[A-Za-z0-9-]+=/u)
    return (nextFlag < 0 ? remainder : remainder.slice(0, nextFlag)).trim()
  }
  return ''
}

const bootstrapHealthRequest = {
  resultPath: bootstrapArgumentValue(HEALTH_PATH_ARG),
  token: bootstrapArgumentValue(HEALTH_TOKEN_ARG),
  target: bootstrapArgumentValue(HEALTH_TARGET_ARG)
}

if (bootstrapHealthRequest.resultPath) {
  app.on('window-all-closed', () => {
    // The probe destroys its hidden renderer before checking the Runtime.
    // Keep this short-lived process alive until the explicit app.exit below.
  })
  const healthStartedAt = new Date().toISOString()
  const healthDeadlineAt = Date.now() + UPDATE_HEALTH_INTERNAL_TIMEOUT_MS
  const reportProgress = (
    phase: string,
    detail?: Record<string, string | number | boolean | null | undefined>
  ): void => {
    try {
      appendUpdateHealthProgress({
        resultPath: bootstrapHealthRequest.resultPath,
        target: bootstrapHealthRequest.target,
        startedAt: healthStartedAt,
        phase,
        detail
      })
    } catch (error) {
      console.error('[kun-gui update health] failed to record progress:', error)
    }
  }
  reportProgress('bootstrap')
  void import('./update-health-check')
    .then(async ({ readUpdateHealthRequest, runUpdateHealthCheck }) => {
      const request = readUpdateHealthRequest()
      if (!request) throw new Error('The update health request disappeared during startup.')
      await runUpdateHealthCheck(request, {
        deadlineAt: healthDeadlineAt,
        diagnosticBasePath: updateHealthDiagnosticBasePath(request.resultPath),
        reportProgress
      })
    })
    .then(
      () => app.exit(0),
      (error) => {
        try {
          writeUpdateHealthBootstrapFailure({
            error,
            executablePath: process.execPath,
            ...bootstrapHealthRequest,
            argv: process.argv,
            startedAt: healthStartedAt,
            version: app.getVersion()
          })
        } catch (writeError) {
          console.error('[kun-gui update health] failed to record bootstrap failure:', writeError)
        }
        console.error('[kun-gui update health] failed:', error)
        app.exit(71)
      }
    )
} else if (isMacDmgLaunch()) {
  // Importing the desktop entry already migrates user data and takes the single-instance lock.
  void installFromMacDmg().catch((error) => {
    console.error('[kun-gui] macOS installer failed to start:', error)
    app.exit(1)
  })
} else {
  void import('./main-desktop-entry').then(
    ({ startDesktopMainEntry }) => startDesktopMainEntry(),
    (error) => {
      console.error('[kun-gui] desktop entry failed to load:', error)
      app.exit(1)
    }
  )
}
