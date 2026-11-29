import { readFile } from 'node:fs/promises'
import { afterEach, expect, it, vi } from 'vitest'
import { openSystemLogin, systemLoginAddress } from './system-login'

const shell = vi.hoisted(() => ({ openExternal: vi.fn(), openPath: vi.fn() }))
vi.mock('electron', () => ({ shell }))
afterEach(() => { vi.clearAllMocks(); vi.useRealTimers() })

it('launches Screen Sharing for an explicit host or IPv6 endpoint', async () => {
  shell.openExternal.mockResolvedValue(undefined)
  await openSystemLogin('vnc', 'mac.local:5901', () => true)
  expect(shell.openExternal).toHaveBeenCalledWith('vnc://mac.local:5901')
  expect(systemLoginAddress('2001:db8::1')).toBe('[2001:db8::1]')
  expect(systemLoginAddress('[2001:db8::1]:5901')).toBe('[2001:db8::1]:5901')
})

it.each(['rdp://host', 'user:password@host', 'host/other', 'host?x=1', 'host\r\nusername:s:foreign',
  '-host', 'host:0', 'host:99999', '[invalid]:3389', '1.2.3.999'])('rejects non-address input %j', async value => {
  await expect(openSystemLogin('rdp', value, () => true)).rejects.toThrow('INVALID_SYSTEM_LOGIN_ADDRESS')
  expect(shell.openPath).not.toHaveBeenCalled()
})

it('lets the OS open and authenticate the RDP connection, then retires its temporary file', async () => {
  vi.useFakeTimers()
  let file = ''
  shell.openPath.mockImplementation(async (path: string) => {
    file = path
    const data = await readFile(path, 'utf16le')
    expect(data).toContain('full address:s:win.local:3390\r\n')
    expect(data).toContain('prompt for credentials:i:1\r\n')
    expect(data).not.toMatch(/username:s:|password 51:b:/i)
    return ''
  })
  await openSystemLogin('rdp', 'win.local:3390', () => true)
  expect(file).toMatch(/\.rdp$/)
  await vi.advanceTimersByTimeAsync(60_000)
  await vi.waitFor(async () => expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' }))
})

it('rechecks the initiating window before handing a file to the system client', async () => {
  const current = vi.fn().mockReturnValueOnce(true).mockReturnValue(false)
  await expect(openSystemLogin('rdp', 'win.local', current)).rejects.toThrow('DESKTOP_WINDOW_INACTIVE')
  expect(shell.openPath).not.toHaveBeenCalled()
})
