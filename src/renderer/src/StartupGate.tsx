import React, { lazy, useCallback, useEffect, useRef, useState } from 'react'
import type {
  DesktopStartupPhase,
  DesktopStartupStatePayload
} from '@shared/desktop-startup-state'
import { requestApplicationReload } from './lib/application-reload'
import kunLogoUrl from './assets/kun_bird.png'
import {
  mergeStartupPhase,
  startupPhaseLabel,
  startupShellAllowsWorkbench
} from './startup-shell'

const StorageRelocationBootView = lazy(async () => {
  const { StorageRelocationBootView: view } = await import('./components/StorageRelocationBootView')
  return { default: view }
})
const RuntimeMigrationRecoveryView = lazy(async () => {
  const { RuntimeMigrationRecoveryView: view } = await import('./components/RuntimeMigrationRecoveryView')
  return { default: view }
})
type AppModule = typeof import('./App')
let preparedWorkbenchApp: AppModule['default'] | null = null
const loadAppModule = (): Promise<AppModule> => import('./App').then((module) => {
  preparedWorkbenchApp = module.default
  return module
})
const LazyWorkbenchApp = lazy(async () => {
  const mod = await loadAppModule()
  return { default: mod.default }
})

let workbenchPreload: Promise<void> | null = null
// Late import keeps this module free of the workbench storage implementation so
// the gate stays part of the small entry chunk. Memoizing the in-flight promise
// (instead of letting the loader reassign itself) makes StrictMode's double
// effect install once; a failed install is forgotten so retry can install again.
let sharedStorageInstall: Promise<void> | null = null

/**
 * Warms the workbench bundle while the splash screen still covers runtime
 * startup. A failed speculative import is dropped instead of cached: the
 * gated boot retries it through withModuleImportRetry and reports the error.
 */
function preloadWorkbenchModules(): Promise<void> {
  workbenchPreload ??= loadAppModule()
    .then((module) => module.preloadWorkbenchApp())
    .catch(() => {
      workbenchPreload = null
    })
  return workbenchPreload
}

export function resetWorkbenchPreloadForTests(): void {
  workbenchPreload = null
  sharedStorageInstall = null
}

const fallback = <div className="kun-startup__fill bg-ds-canvas" />
export const STARTUP_STATE_TIMEOUT_MS = 10_000

export interface StartupGateProps {
  storageRelocationMode: boolean
  runtimeMigrationRecoveryMode: boolean
}

type WorkbenchBootState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready' }

type StartupHandshakeState =
  | { status: 'loading' }
  | { status: 'ready' }
  | { status: 'error'; message: string }

function bootErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message
  return String(error)
}

const MODULE_IMPORT_ERROR =
  /importing a module script failed|failed to fetch dynamically imported module|error loading dynamically imported module/i

export function isModuleScriptImportError(error: unknown): boolean {
  return MODULE_IMPORT_ERROR.test(bootErrorMessage(error))
}

function workbenchBootErrorMessage(error: unknown): string {
  const message = bootErrorMessage(error)
  if (
    isModuleScriptImportError(error) &&
    typeof window !== 'undefined' &&
    window.kunGui?.isRemoteWeb === true
  ) {
    return `${message} The phone browser could not finish loading a workbench script. Retry on a faster network, or rebuild the desktop app.`
  }
  return message
}

export async function withModuleImportRetry<T>(
  run: () => Promise<T>,
  attempts = 3,
  delayMs = 250
): Promise<T> {
  let last: unknown
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await run()
    } catch (error) {
      last = error
      if (attempt === attempts - 1 || !isModuleScriptImportError(error)) throw error
      if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs * (attempt + 1)))
    }
  }
  throw last
}

function StartupErrorView({
  title,
  message,
  detail,
  actionError,
  onRetry,
  onOpenLogs
}: {
  title: string
  message: string
  detail: string
  actionError: string | null
  onRetry: () => void
  onOpenLogs: () => void
}): React.ReactElement {
  return (
    <main className="kun-startup__fill flex items-center justify-center bg-ds-canvas p-8 text-ds-ink">
      <section className="flex w-full max-w-md flex-col items-center gap-4 rounded-2xl border border-ds-border bg-ds-card px-8 py-8 text-center shadow-sm">
        <span className="h-2.5 w-2.5 rounded-full bg-red-500" aria-hidden="true" />
        <h1 className="text-base font-semibold">{title}</h1>
        <p className="text-sm text-ds-faint">{message}</p>
        <p className="w-full break-words rounded-lg bg-ds-canvas px-3 py-2 font-mono text-xs text-ds-faint">
          {detail}
        </p>
        {actionError ? <p role="alert" className="text-xs text-red-600">{actionError}</p> : null}
        <div className="flex flex-wrap items-center justify-center gap-2">
          <button type="button" className="primary-button" onClick={onRetry}>Retry</button>
          <button type="button" className="secondary-button" onClick={onOpenLogs}>
            Open log folder
          </button>
          <button type="button" className="secondary-button" onClick={() => requestApplicationReload()}>
            Reload Kun
          </button>
        </div>
      </section>
    </main>
  )
}

/**
 * Owns the full renderer lifecycle for the single React root. Startup state and
 * workbench bootstrap failures are independently retryable.
 */
export function StartupGate({
  storageRelocationMode,
  runtimeMigrationRecoveryMode
}: StartupGateProps): React.ReactElement {
  const [phase, setPhase] = useState<DesktopStartupPhase>('bootstrapping')
  const [phaseDetail, setPhaseDetail] = useState<string | undefined>(undefined)
  const [startupHandshake, setStartupHandshake] = useState<StartupHandshakeState>({
    status: 'loading'
  })
  const [startupAttempt, setStartupAttempt] = useState(0)
  const [recoveryActionError, setRecoveryActionError] = useState<string | null>(null)
  const [boot, setBoot] = useState<WorkbenchBootState>({ status: 'idle' })
  // One boot attempt at a time. A duplicated effect (StrictMode, or a state
  // flush that still sees `boot.status === 'idle'`) joins the attempt already
  // in flight instead of invalidating it, and every attempt always publishes a
  // terminal ready/error state so the gate can never stay on the splash.
  const bootInFlightRef = useRef<Promise<void> | null>(null)

  useEffect(() => {
    if (storageRelocationMode || runtimeMigrationRecoveryMode) return
    setStartupHandshake({ status: 'loading' })
    setRecoveryActionError(null)
    const startup = window.kunGui?.startup
    if (!startup) {
      setStartupHandshake({
        status: 'error',
        message: 'The desktop startup API is unavailable.'
      })
      return
    }
    let active = true
    let observedPhase = false
    let timeout: ReturnType<typeof setTimeout> | null = null
    let unsubscribe: (() => void) | null = null
    const dispose = (): void => {
      if (!active) return
      active = false
      if (timeout) clearTimeout(timeout)
      unsubscribe?.()
    }
    const acceptPhase = (next: DesktopStartupPhase, detail?: string): void => {
      if (!active) return
      observedPhase = true
      if (timeout) {
        clearTimeout(timeout)
        timeout = null
      }
      setPhase((current) => mergeStartupPhase(current, next))
      setPhaseDetail(detail)
      setStartupHandshake({ status: 'ready' })
    }
    const acceptPayload = (payload: DesktopStartupStatePayload): void => {
      acceptPhase(payload.phase, payload.detail)
    }
    const fail = (error: unknown): void => {
      if (!active || observedPhase) return
      const message = bootErrorMessage(error)
      dispose()
      setStartupHandshake({ status: 'error', message })
    }
    try {
      unsubscribe = startup.onState(acceptPayload)
    } catch (error) {
      fail(error)
      return dispose
    }
    if (!observedPhase) {
      timeout = setTimeout(() => {
        fail(new Error(`Desktop startup state timed out after ${STARTUP_STATE_TIMEOUT_MS}ms.`))
      }, STARTUP_STATE_TIMEOUT_MS)
    }
    try {
      void startup.getState().then(acceptPayload, fail)
    } catch (error) {
      fail(error)
    }
    return dispose
  }, [storageRelocationMode, runtimeMigrationRecoveryMode, startupAttempt])

  const openLogs = useCallback(() => {
    setRecoveryActionError(null)
    const openLogDir = window.kunGui?.openLogDir
    if (typeof openLogDir !== 'function') {
      setRecoveryActionError('The desktop log folder API is unavailable.')
      return
    }
    void openLogDir().then((result) => {
      if (!result.ok) setRecoveryActionError(result.message || 'Failed to open the log folder.')
    }, (error) => setRecoveryActionError(bootErrorMessage(error)))
  }, [])

  const retryStartup = useCallback(() => {
    setStartupAttempt((attempt) => attempt + 1)
  }, [])

  const startWorkbench = useCallback(() => {
    if (bootInFlightRef.current) return
    setBoot({ status: 'loading' })
    bootInFlightRef.current = (async () => {
      try {
        await withModuleImportRetry(async () => {
          // Shared business storage must exist before the store boots against
          // it. The workbench chunk itself is already warmed by the splash
          // preload, so this import resolves from the module cache instead of
          // serializing a download behind the install.
          await installSharedBusinessStorageOnce()
          const app = await loadAppModule()
          await app.prepareWorkbenchApp()
        })
        setBoot({ status: 'ready' })
      } catch (error) {
        setBoot({ status: 'error', message: workbenchBootErrorMessage(error) })
      } finally {
        bootInFlightRef.current = null
      }
    })()
  }, [])

  useEffect(() => {
    if (storageRelocationMode || runtimeMigrationRecoveryMode) return
    if (startupHandshake.status !== 'ready') return
    if (!startupShellAllowsWorkbench(phase)) return
    // 'idle' starts automatically once the shell allows the workbench;
    // 'error' only restarts through the explicit retry action.
    if (boot.status !== 'idle') return
    startWorkbench()
  }, [
    phase,
    boot.status,
    startupHandshake.status,
    storageRelocationMode,
    runtimeMigrationRecoveryMode,
    startWorkbench
  ])

  useEffect(() => {
    if (storageRelocationMode || runtimeMigrationRecoveryMode) return
    // Desktop keeps the splash while the runtime starts; use that window to
    // download the workbench bundle instead of waiting for the ready phase.
    // Remote web pages are excluded so a phone never pulls the desktop chunk.
    if (window.kunGui?.isRemoteWeb === true) return
    void preloadWorkbenchModules()
  }, [storageRelocationMode, runtimeMigrationRecoveryMode])

  if (storageRelocationMode) {
    return (
      <React.Suspense fallback={fallback}>
        <StorageRelocationBootView />
      </React.Suspense>
    )
  }
  if (runtimeMigrationRecoveryMode) {
    return (
      <React.Suspense fallback={fallback}>
        <RuntimeMigrationRecoveryView />
      </React.Suspense>
    )
  }
  if (startupHandshake.status === 'error') {
    return (
      <StartupErrorView
        title="Failed to read Kun startup state"
        message="The desktop startup channel could not be initialized. Retry the connection or reload Kun."
        detail={startupHandshake.message}
        actionError={recoveryActionError}
        onRetry={retryStartup}
        onOpenLogs={openLogs}
      />
    )
  }
  if (boot.status === 'ready') {
    const WorkbenchApp = preparedWorkbenchApp ?? LazyWorkbenchApp
    return (
      <React.Suspense fallback={fallback}>
        <WorkbenchApp />
      </React.Suspense>
    )
  }
  if (boot.status === 'error') {
    return (
      <StartupErrorView
        title="Failed to start Kun workbench"
        message="The workbench could not finish starting up. Check the desktop runtime, then try again."
        detail={boot.message}
        actionError={recoveryActionError}
        onRetry={startWorkbench}
        onOpenLogs={openLogs}
      />
    )
  }
  const recovering = phase === 'recovery_required'
  if (recovering) {
    return (
      <main className="kun-startup" data-recovery="true">
        <section className="kun-startup__content" role="alert" aria-live="assertive">
          <img
            className="kun-startup__logo"
            data-motion="paused"
            data-testid="kun-startup-logo"
            src={kunLogoUrl}
            width="96"
            height="96"
            alt=""
            aria-hidden="true"
            draggable={false}
          />
          <h1 className="kun-startup__title">{startupPhaseLabel(phase)}</h1>
          {phaseDetail ? <p className="kun-startup__detail">{phaseDetail}</p> : null}
          <p className="kun-startup__hint">
            Startup stopped before Kun could finish preparing the workspace.
          </p>
          {recoveryActionError ? <p className="text-xs text-red-600">{recoveryActionError}</p> : null}
          <div className="flex flex-wrap items-center justify-center gap-2">
            <button type="button" className="primary-button" onClick={() => requestApplicationReload()}>
              Retry
            </button>
            <button type="button" className="secondary-button" onClick={openLogs}>
              Open log folder
            </button>
            <button type="button" className="secondary-button" onClick={() => requestApplicationReload()}>
              Reload Kun
            </button>
          </div>
        </section>
      </main>
    )
  }
  const statusTitle = phase === 'ready'
    ? 'Opening your workspace...'
    : startupPhaseLabel(phase)
  return (
    <main className="kun-startup" data-recovery="false">
      <section
        className="kun-startup__content"
        role="status"
        aria-live="polite"
        aria-busy="true"
      >
        <img
          className="kun-startup__logo"
          data-motion="running"
          data-testid="kun-startup-logo"
          src={kunLogoUrl}
          width="96"
          height="96"
          alt=""
          aria-hidden="true"
          draggable={false}
        />
        <h1 className="kun-startup__title">{statusTitle}</h1>
        {phaseDetail ? <p className="kun-startup__detail">{phaseDetail}</p> : null}
      </section>
    </main>
  )
}

// The install is launched lazily so the gate chunk never pulls the storage
// implementation, and the in-flight promise is memoized so concurrent callers
// (StrictMode double effects, a retried boot) share one install.
function installSharedBusinessStorageOnce(): Promise<void> {
  if (sharedStorageInstall) return sharedStorageInstall
  const pending = import('./lib/shared-business-storage')
    .then(({ installSharedBusinessStorage }) => installSharedBusinessStorage())
  sharedStorageInstall = pending
  void pending.catch(() => {
    // Forget a failed install so the explicit retry path can install again.
    if (sharedStorageInstall === pending) sharedStorageInstall = null
  })
  return pending
}
