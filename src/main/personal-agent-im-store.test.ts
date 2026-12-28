import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import { ProtectedPersonalImStore, type PersonalImConnection } from './personal-agent-im-store'
const protection = vi.hoisted(() => ({ assert: vi.fn(), seal: vi.fn(async (value: string) => Buffer.from(value).toString('base64')),
  open: vi.fn(async (value: string) => Buffer.from(value, 'base64').toString()) }))
vi.mock('./personal-agent-im-secrets', () => ({ assertPersonalImSecretStorage: protection.assert,
  protectPersonalImSecret: protection.seal, unprotectPersonalImSecret: protection.open }))
const cleanup: string[] = []
afterEach(async () => { for (const path of cleanup.splice(0)) await rm(path, { recursive: true, force: true }); vi.clearAllMocks() })
it('persists only the protected envelope and round-trips connection identity', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'kun-im-store-')); cleanup.push(directory)
  const file = join(directory, 'im.enc'), store = new ProtectedPersonalImStore(file)
  expect(await store.load()).toEqual([])
  const connection: PersonalImConnection = { id: 'connection', roomId: 'room', cardId: 'card', agentId: 'agent',
    ownerId: 'owner', provider: 'feishu', enabled: true, appId: 'app', appSecret: 'super-secret-value', domain: 'feishu' }
  const telegram: PersonalImConnection = { id: 'tg-conn', roomId: 'room', cardId: 'direct_telegram_11111111-2222-3333-4444-555555555555',
    agentId: 'agent', ownerId: '9001', provider: 'telegram', enabled: true,
    botToken: '123456:super-telegram-secret-token-value-12345', botId: '123456', botUsername: 'kun_bot', telegramOffset: 12 }
  await store.save([connection, telegram])
  expect(protection.seal).toHaveBeenCalledWith(expect.stringContaining('super-secret-value'))
  expect(protection.seal).toHaveBeenCalledWith(expect.stringContaining('super-telegram-secret-token-value-12345'))
  expect(await readFile(file, 'utf8')).not.toContain('super-secret-value')
  expect(await readFile(file, 'utf8')).not.toContain('super-telegram-secret-token-value-12345')
  const encryptedBeforeRead = await readFile(file)
  expect(await store.load()).toEqual([connection, telegram])
  expect(await readFile(file)).toEqual(encryptedBeforeRead)
})
it('does not write anything when OS encryption fails', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'kun-im-store-')); cleanup.push(directory)
  const file = join(directory, 'im.enc'), store = new ProtectedPersonalImStore(file)
  protection.seal.mockImplementationOnce(() => { throw new Error('OS store locked') })
  await expect(store.save([])).rejects.toThrow('OS store locked')
  await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' })
})
it('does not touch the credential file while the OS store is awaiting a response', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'kun-im-store-')); cleanup.push(directory)
  const file = join(directory, 'im.enc'), store = new ProtectedPersonalImStore(file)
  let release!: (value: string) => void
  protection.seal.mockReturnValueOnce(new Promise((resolve) => { release = resolve }))
  const saving = store.save([])
  await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' })
  release('encrypted-fixture')
  await saving
  expect(await readFile(file, 'utf8')).toBe('encrypted-fixture')
})
