import { AsyncLocalStorage } from 'node:async_hooks'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

/** The desktop main process publishes this binding for the lifetime of one runtime.
 * A previous run's selection cannot authorize a notebook after restart. */
export async function accountNoteDirectory(owner?: string): Promise<string | undefined> {
  const binding = process.env.KUN_TODO_BINDING,
    session = process.env.KUN_TODO_SESSION
  if (!binding || !session) return undefined
  try {
    const value = JSON.parse(await readFile(binding, 'utf8'))
    if (
      value.session !== session ||
      typeof value.owner !== 'string' ||
      !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value.owner) ||
      (owner !== undefined && owner !== value.owner)
    )
      return undefined
    return join(dirname(binding), value.owner, 'daily-notes')
  } catch {
    return undefined
  }
}

const remoteDirectory = new AsyncLocalStorage<string>()
export const verifiedRemoteNoteDirectory = () => remoteDirectory.getStore()
export async function withRemoteNoteDirectory<T>(
  request: Request,
  input: unknown,
  run: () => Promise<T>
): Promise<T> {
  const session = process.env.KUN_TODO_SESSION
  const proof = request.headers.get('X-Kun-Todo-Session')
  if (!proof) return run()
  if (!session || proof !== session) throw Error('AUTHORIZATION_REQUIRED')
  const envelope = input as { accountId?: unknown; call?: { method?: unknown } }
  if (
    typeof envelope?.accountId !== 'string' ||
    typeof envelope?.call?.method !== 'string' ||
    !(envelope.call.method.startsWith('daily.notes.') || envelope.call.method === 'request.get')
  )
    return run()
  const directory = await accountNoteDirectory(envelope.accountId)
  if (!directory) throw Error('AUTHORIZATION_REQUIRED')
  return remoteDirectory.run(directory, run)
}
