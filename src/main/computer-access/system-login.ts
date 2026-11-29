import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { isIP } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { shell } from 'electron'
import type { SystemLoginProtocol } from '../../shared/computer-access'

/** The address field accepts a host and optional port. The host platform selects the protocol. */
export function systemLoginAddress(value: unknown): string {
  if (typeof value !== 'string' || value.length > 260 || value.trim() !== value) throw Error('INVALID_SYSTEM_LOGIN_ADDRESS')
  const text = value.trim()
  if (isIP(text) === 6 && !text.includes('%')) return '[' + text + ']'
  const match = /^(\[[0-9a-f:.]+\]|[a-z0-9.-]+)(?::([0-9]{1,5}))?$/i.exec(text)
  if (!match) throw Error('INVALID_SYSTEM_LOGIN_ADDRESS')
  const [, host, port] = match
  if (host.startsWith('[')) {
    if (isIP(host.slice(1, -1)) !== 6) throw Error('INVALID_SYSTEM_LOGIN_ADDRESS')
  } else if (host.length > 253 || !host.split('.').every(label => /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/i.test(label)) ||
    /^[\d.]+$/.test(host) && isIP(host) !== 4) throw Error('INVALID_SYSTEM_LOGIN_ADDRESS')
  if (port && (+port < 1 || +port > 65535)) throw Error('INVALID_SYSTEM_LOGIN_ADDRESS')
  return host + (port ? ':' + Number(port) : '')
}

export async function openSystemLogin(protocol: SystemLoginProtocol, value: unknown, current: () => boolean) {
  const address = systemLoginAddress(value)
  const check = () => { if (!current()) throw Error('DESKTOP_WINDOW_INACTIVE') }
  check()
  if (protocol === 'vnc') {
    await shell.openExternal('vnc://' + address).catch(() => { throw Error('SYSTEM_VNC_UNAVAILABLE') })
    return
  }
  const directory = await mkdtemp(join(tmpdir(), 'kun-rdp-'))
  const file = join(directory, 'Kun.rdp')
  const remove = () => rm(directory, { recursive: true, force: true }).catch(() => {})
  try {
    const settings = ['full address:s:' + address, 'prompt for credentials:i:1', 'enablecredsspsupport:i:1',
      'authentication level:i:2', 'redirectclipboard:i:0', 'redirectprinters:i:0', 'drivestoredirect:s:']
    await writeFile(file, '\uFEFF' + settings.join('\r\n') + '\r\n', { encoding: 'utf16le', mode: 0o600 })
    check()
    if (await shell.openPath(file).catch(() => 'failed')) throw Error('SYSTEM_RDP_UNAVAILABLE')
    // The OS returns after dispatch; give the launched client time to read the connection file.
    setTimeout(remove, 60_000).unref()
  } catch (error) { await remove(); throw error }
}
