import { ServeExitCode } from './serve.js'
import type { KunServeHandle } from '../server/runtime-factory.js'
import { installProcessCrashBoundary } from '../shared/process-crash-boundary.js'

export function installServeCrashHandlers(getHandle: () => KunServeHandle | null): void {
  installProcessCrashBoundary({
    component: 'serve',
    exitCode: ServeExitCode.runtime,
    close: () => getHandle()?.close()
  })
}
