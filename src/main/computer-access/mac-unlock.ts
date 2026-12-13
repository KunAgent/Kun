import { randomBytes } from 'node:crypto'
import {
  DESKTOP_UNLOCK_CAPABILITY, sealDesktopUnlockPassword, type DesktopParams, type DesktopResults
} from '@kun/remote-protocol'

export type UnlockOperation = 'desktop.access.get' | 'desktop.unlock.status' | 'desktop.unlock.prepare' | 'desktop.unlock.submit'
type Invoke = <M extends UnlockOperation>(method: M, params: DesktopParams[M]) => Promise<DesktopResults[M]>

/** Only the trusted desktop process gets this interface. The viewer never receives a challenge or password. */
export function macUnlock(name: string, hostId: string, invoke: Invoke) {
  async function status() {
    const state = await invoke('desktop.unlock.status', {})
    if (state.lockState !== 'locked') return state.lockState
    if (!state.unlockAllowed) return 'permission'
    if (!state.inputReady) return 'accessibility'
    const access = await invoke('desktop.access.get', {})
    if (!access.enabled || !access.controlAllowed || !access.capabilities.includes(DESKTOP_UNLOCK_CAPABILITY)) return 'permission'
    return access.busy ? 'busy' : 'ready'
  }
  async function submit(password: string) {
    if (typeof password !== 'string' || !password || /[\0\r\n]/.test(password) || Buffer.byteLength(password) > 256)
      throw Error('INVALID_UNLOCK_PASSWORD')
    const state = await status()
    if (state === 'unlocked') return
    if (state !== 'ready') throw Error('DESKTOP_UNLOCK_UNAVAILABLE')
    const challenge = await invoke('desktop.unlock.prepare', {})
    const secretKey = randomBytes(32), nonce = randomBytes(24)
    let box
    try {
      box = sealDesktopUnlockPassword({
        challengeId: challenge.challengeId, hostId, hostPublicKey: challenge.publicKey, password, secretKey, nonce
      })
    } finally {
      password = ''
      secretKey.fill(0)
      nonce.fill(0)
    }
    // An ambiguous reply must never cause a second password submission.
    await invoke('desktop.unlock.submit', box)
    if ((await invoke('desktop.unlock.status', {})).lockState !== 'unlocked') throw Error('DESKTOP_UNLOCK_INTERRUPTED')
  }
  return { name, status, submit }
}
