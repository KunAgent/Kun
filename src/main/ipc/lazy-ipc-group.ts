import type { IpcMain, IpcMainInvokeEvent } from 'electron'

type IpcInvokeHandler = (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown

export type LazyIpcGroupOptions = {
  ipcMain: Pick<IpcMain, 'handle'> & Partial<Pick<IpcMain, 'removeHandler'>>
  channels: readonly string[]
  register: () => Promise<void> | void
}

export type LazyIpcGroupHandle = {
  ensureLoaded: () => Promise<void>
}

// Serialize temporary `ipcMain.handle` interception per `ipcMain` instance so
// concurrent first-invokes across different lazy domains never clobber or leak
// each other's wrapper.
const registrationLocks = new WeakMap<object, Promise<void>>()

async function withIpcRegistrationLock<T>(target: object, task: () => Promise<T>): Promise<T> {
  const previous = registrationLocks.get(target) ?? Promise.resolve()
  let release!: () => void
  const current = new Promise<void>((resolve) => {
    release = resolve
  })
  const tail = previous.then(() => current)
  registrationLocks.set(target, tail)
  await previous
  try {
    return await task()
  } finally {
    release()
    if (registrationLocks.get(target) === tail) {
      registrationLocks.delete(target)
    }
  }
}

/**
 * Registers lightweight placeholder handlers synchronously so channel
 * discovery (including the Remote gateway registry) sees every channel at
 * startup, while deferring heavy domain module imports until first invoke.
 */
export function registerLazyIpcGroup({
  ipcMain,
  channels,
  register
}: LazyIpcGroupOptions): LazyIpcGroupHandle {
  let loadedHandlers: Map<string, IpcInvokeHandler> | null = null
  let loadPromise: Promise<Map<string, IpcInvokeHandler>> | null = null

  const ensureLoaded = async (): Promise<Map<string, IpcInvokeHandler>> => {
    if (loadedHandlers) return loadedHandlers
    if (!loadPromise) {
      loadPromise = withIpcRegistrationLock(ipcMain, async () => {
        if (loadedHandlers) return loadedHandlers
        const captured = new Map<string, IpcInvokeHandler>()
        const originalHandle = ipcMain.handle
        const originalRemoveHandler = ipcMain.removeHandler
        ipcMain.handle = ((channel: string, listener: IpcInvokeHandler) => {
          captured.set(channel, listener)
          originalRemoveHandler?.call(ipcMain, channel)
          return originalHandle.call(ipcMain, channel, listener)
        }) as typeof ipcMain.handle
        try {
          await register()
        } finally {
          ipcMain.handle = originalHandle
        }
        loadedHandlers = captured
        return captured
      }).catch((error) => {
        loadPromise = null
        throw error
      })
    }
    return loadPromise
  }

  for (const channel of channels) {
    ipcMain.handle(channel, async (event, ...args) => {
      const handlers = await ensureLoaded()
      const handler = handlers.get(channel)
      if (!handler) {
        throw new Error(`Lazy IPC handler for "${channel}" was not registered.`)
      }
      return handler(event, ...args)
    })
  }

  return {
    ensureLoaded: async () => {
      await ensureLoaded()
    }
  }
}
