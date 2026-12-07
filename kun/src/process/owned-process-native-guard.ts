import { spawn, type ChildProcess } from 'node:child_process'
import { accessSync, constants } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export type OwnedProcessGuard = {
  child: ChildProcess
  scopeOwnerPid?: number
  scopeOwnerBirth?: string
  nativeBinary?: string
  isAlive(): boolean
  request(message: Record<string, unknown>): Promise<void>
}

export type NativeGuardEvents = {
  onGone(pid: number): void
  onReady(guard: OwnedProcessGuard): void
}

function isExecutableFile(filePath: string): boolean {
  try {
    accessSync(filePath, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/**
 * Resolves the compiled native process guard binary on macOS and Linux so
 * supervising process groups costs ~1-2 MB instead of a ~65 MB Electron-as-Node
 * process (Windows uses native Job Objects via kun-owned-launcher.exe).
 */
export function resolveNativeGuardBinary(): string | undefined {
  if (process.platform !== 'darwin' && process.platform !== 'linux') return undefined
  if (process.env.KUN_OWNED_PROCESS_GUARD_NATIVE === '0') return undefined

  const envPath = process.env.KUN_OWNED_PROCESS_GUARD_BIN?.trim()
  if (envPath && isExecutableFile(envPath)) return envPath

  const candidates: string[] = []
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
  if (typeof resourcesPath === 'string' && resourcesPath) {
    candidates.push(join(resourcesPath, 'native', 'owned-process-guard'))
  }

  let cursor = dirname(fileURLToPath(import.meta.url))
  for (let depth = 0; depth < 6; depth += 1) {
    candidates.push(resolve(cursor, 'resources', 'native', 'owned-process-guard'))
    const parent = dirname(cursor)
    if (parent === cursor) break
    cursor = parent
  }

  for (const candidate of candidates) {
    if (isExecutableFile(candidate)) return candidate
  }
  return undefined
}

function setStreamRef(stream: unknown, ref: boolean): void {
  const handle = (stream as { _handle?: { ref?: () => void; unref?: () => void } } | null)?._handle
  if (!handle) return
  if (ref) handle.ref?.()
  else handle.unref?.()
}

export function startNativeGuard(
  binaryPath: string,
  events: NativeGuardEvents
): Promise<OwnedProcessGuard> {
  return new Promise((resolveGuard, rejectGuard) => {
    const child = spawn(binaryPath, ['--kun-owned-process-guard'], {
      stdio: ['pipe', 'pipe', 'ignore'],
      env: {
        LC_ALL: 'C',
        ...(process.env.KUN_PROCESS_STACK_OWNER_PID
          ? { KUN_PROCESS_STACK_OWNER_PID: process.env.KUN_PROCESS_STACK_OWNER_PID }
          : {}),
        ...(process.env.KUN_PROCESS_STACK_OWNER_BIRTH
          ? { KUN_PROCESS_STACK_OWNER_BIRTH: process.env.KUN_PROCESS_STACK_OWNER_BIRTH }
          : {})
      },
      detached: true
    })

    let nextId = 0
    let channelClosed = false
    let buffer = ''
    const pending = new Map<number, { resolve(): void; reject(error: Error): void }>()
    const readyTimer = setTimeout(() => {
      child.kill('SIGKILL')
      rejectGuard(new Error('Owned process guard did not become ready'))
    }, 5000)

    const setChannelRef = (ref: boolean): void => {
      setStreamRef(child.stdin, ref)
      setStreamRef(child.stdout, ref)
    }

    const guard: OwnedProcessGuard = {
      child,
      nativeBinary: binaryPath,
      isAlive: () => child.exitCode === null && child.signalCode === null && !channelClosed,
      request: (message) => new Promise<void>((accept, reject) => {
        if (!guard.isAlive() || !child.stdin || child.stdin.destroyed) {
          reject(new Error('Owned process guard is unavailable'))
          return
        }
        const id = ++nextId
        pending.set(id, { resolve: accept, reject })
        setChannelRef(true)
        child.stdin.write(`${JSON.stringify({ ...message, id })}\n`, (error) => {
          if (!error) return
          pending.delete(id)
          if (!pending.size) setChannelRef(false)
          reject(error)
        })
      })
    }

    const handleMessage = (value: unknown): void => {
      if (!value || typeof value !== 'object') return
      const message = value as {
        ready?: boolean; gone?: number; id?: number; error?: string
        scopeOwnerPid?: number; scopeOwnerBirth?: string
      }
      if (message.ready) {
        clearTimeout(readyTimer)
        child.unref()
        setChannelRef(false)
        guard.scopeOwnerPid = message.scopeOwnerPid
        guard.scopeOwnerBirth = message.scopeOwnerBirth
        events.onReady(guard)
        resolveGuard(guard)
        return
      }
      if (message.gone !== undefined) {
        events.onGone(message.gone)
        return
      }
      if (message.id === undefined) return
      const callback = pending.get(message.id)
      pending.delete(message.id)
      if (!pending.size) setChannelRef(false)
      if (message.error) callback?.reject(new Error(message.error))
      else callback?.resolve()
    }

    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      buffer += chunk
      let newlineIndex = buffer.indexOf('\n')
      while (newlineIndex >= 0) {
        const line = buffer.slice(0, newlineIndex).trim()
        buffer = buffer.slice(newlineIndex + 1)
        if (line) {
          try {
            handleMessage(JSON.parse(line))
          } catch {
            // Ignore malformed stdout lines.
          }
        }
        newlineIndex = buffer.indexOf('\n')
      }
    })

    const fail = (error: Error): void => {
      channelClosed = true
      clearTimeout(readyTimer)
      rejectGuard(error)
      for (const entry of pending.values()) entry.reject(error)
      pending.clear()
    }

    child.stdin?.on('error', () => { channelClosed = true })
    child.stdout?.on('end', () => { channelClosed = true })
    child.once('error', fail)
    child.once('exit', () => fail(new Error('Owned process guard exited')))
  })
}
