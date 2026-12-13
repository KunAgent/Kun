import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { access } from 'node:fs/promises'
import { constants } from 'node:fs'
import { delimiter } from 'node:path'
import { SIMULATOR_LIMITS } from '@kun/remote-protocol'
import type { Current } from './backend'
import type { EncodeSimulatorFrame } from '../remote-simulator/adapter'
import { check, commandFailed, fail, iosTemp, startIosCommand, type RunIosCommand } from './ios-tools'

export async function localAxe() {
  for (const root of [...(process.env.PATH ?? '').split(delimiter), '/opt/homebrew/bin', '/usr/local/bin']) {
    if (!root.startsWith('/')) continue
    const path = join(root, 'axe')
    if (await access(path, constants.X_OK).then(() => true, () => false)) return path
  }
}

export class IosSimctl {
  constructor(private readonly run: RunIosCommand = startIosCommand, private readonly axe = localAxe) {}

  async screenshot(udid: string, current: Current, encode: EncodeSimulatorFrame) {
    return iosTemp('kun-ios-shot-', async dir => {
      const path = join(dir, 'frame.png')
      const result = await this.run('/usr/bin/xcrun', ['simctl', 'io', udid, 'screenshot', '--type=png', path], current).done
      check(current)
      try {
        if (!result.ok || (await stat(path)).size > 12 * 1024 * 1024) fail('SIMULATOR_FRAME_TIMEOUT')
        const frame = encode(await readFile(path))
        if (frame.width <= 0 || frame.height <= 0 || frame.image.length > SIMULATOR_LIMITS.frameBytes) fail('SIMULATOR_INVALID_FRAME')
        check(current)
        return { ...frame, capturedAt: Date.now() }
      } catch (error) {
        check(current)
        if (error instanceof Error && error.message === 'SIMULATOR_INVALID_FRAME') throw error
        return fail('SIMULATOR_FRAME_TIMEOUT')
      }
    })
  }

  async unicode(udid: string, current: Current) {
    const axe = await this.axe()
    check(current)
    if (!axe) return
    const [copy, key] = await Promise.all([
      this.run('/usr/bin/xcrun', ['simctl', 'help', 'pbcopy'], current, { timeout: 2_000 }).done,
      this.run(axe, ['key-combo', '--help'], current, { timeout: 2_000 }).done
    ])
    check(current)
    const flags = key.stdout.toString('utf8')
    if (!copy.ok || !key.ok || !flags.includes('--modifiers') || !flags.includes('--key')) return
    return async (text: string) => {
      check(current)
      // Keep the payload out of argv and logs. simctl addresses the exact simulator pasteboard.
      // Never restore a lossy plain-text snapshot over the user's possibly rich clipboard.
      const bytes = Buffer.from(text, 'utf8')
      if (!bytes.length || bytes.length > 800 || bytes.toString('utf8') !== text || /[\x00-\x1f\x7f-\x9f]/.test(text)) fail('SIMULATOR_INVALID_INPUT')
      const staged = await this.run('/usr/bin/xcrun', ['simctl', 'pbcopy', udid], current, { input: bytes, timeout: 5_000 }).done
      check(current)
      if (!staged.ok) fail('SIMULATOR_IOS_PASTE_FAILED')
      const paste = await this.run(axe, ['key-combo', '--modifiers', '227', '--key', '25', '--udid', udid], current, { timeout: 8_000 }).done
      check(current)
      if (!paste.ok) fail(commandFailed)
    }
  }
}
