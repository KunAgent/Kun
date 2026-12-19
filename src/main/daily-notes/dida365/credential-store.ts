import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto'
import { mkdir, open, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { SafeStorage } from 'electron'
import type { DidaAuthMode, DidaRegion } from '../../../shared/daily-notes-dida365'

export type StoredDidaCredential = {
  region: DidaRegion
  authMode: DidaAuthMode
  accessToken: string
  refreshToken?: string
  expiresAt?: number
  clientId?: string
  clientSecret?: string
  redirectUri?: string
  scope?: string
  updatedAt: number
}

const FALLBACK_AAD = Buffer.from('kun-daily-notes-dida365-credential.v1')
const CREDENTIAL_FILE = 'credentials.enc'
const FALLBACK_KEY_FILE = 'fallback-master.key'

async function bounded<T>(operation: Promise<T>, timeoutMs = 15_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([
    operation,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Dida365 credential storage timed out.')), timeoutMs)
    })
  ]).finally(() => {
    if (timer) clearTimeout(timer)
  })
}

async function loadOrCreateFallbackKey(keyPath: string, create: boolean): Promise<Buffer> {
  const parse = (raw: string): Buffer => {
    const key = Buffer.from(raw.trim(), 'base64')
    if (key.length !== 32) throw new Error('Invalid Dida365 fallback encryption key.')
    return key
  }
  try {
    return parse(await readFile(keyPath, 'utf8'))
  } catch (error) {
    if (!create || (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  const key = randomBytes(32)
  await mkdir(dirname(keyPath), { recursive: true, mode: 0o700 })
  try {
    const handle = await open(keyPath, 'wx', 0o600)
    try {
      await handle.writeFile(`${key.toString('base64')}\n`, 'utf8')
    } finally {
      await handle.close()
    }
    return key
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    return parse(await readFile(keyPath, 'utf8'))
  }
}

export class DidaCredentialStore {
  private readonly dir: string
  private readonly credentialPath: string
  private readonly keyPath: string

  constructor(
    notebookDirectory: string,
    private readonly safeStorage?: SafeStorage,
    private readonly platform: NodeJS.Platform = process.platform
  ) {
    this.dir = join(notebookDirectory, '.dida365')
    this.credentialPath = join(this.dir, CREDENTIAL_FILE)
    this.keyPath = join(this.dir, FALLBACK_KEY_FILE)
  }

  private async osEncryptionAvailable(): Promise<boolean> {
    if (!this.safeStorage) return false
    const hasAsync = typeof this.safeStorage.isAsyncEncryptionAvailable === 'function'
    const available =
      this.platform === 'darwin' && hasAsync
        ? await bounded(this.safeStorage.isAsyncEncryptionAvailable())
        : this.safeStorage.isEncryptionAvailable()
    return (
      available &&
      !(
        this.platform === 'linux' &&
        ['basic_text', 'unknown'].includes(this.safeStorage.getSelectedStorageBackend())
      )
    )
  }

  private async encrypt(plaintext: string): Promise<Record<string, unknown>> {
    if (this.safeStorage && (await this.osEncryptionAvailable())) {
      const encrypted =
        this.platform === 'darwin' && typeof this.safeStorage.encryptStringAsync === 'function'
          ? await bounded(this.safeStorage.encryptStringAsync(plaintext))
          : this.safeStorage.encryptString(plaintext)
      return { version: 1, encrypted: encrypted.toString('base64') }
    }
    const nonce = randomBytes(12)
    const cipher = createCipheriv(
      'aes-256-gcm',
      await loadOrCreateFallbackKey(this.keyPath, true),
      nonce
    )
    cipher.setAAD(FALLBACK_AAD)
    const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
    return {
      version: 2,
      mode: 'aes-256-gcm',
      nonce: nonce.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'),
      ciphertext: ciphertext.toString('base64')
    }
  }

  private async decrypt(record: Record<string, unknown>): Promise<string> {
    if (record.version === 1 && typeof record.encrypted === 'string') {
      if (!this.safeStorage || !(await this.osEncryptionAvailable())) {
        throw new Error('OS credential encryption is currently unavailable.')
      }
      const bytes = Buffer.from(record.encrypted, 'base64')
      return this.platform === 'darwin' && typeof this.safeStorage.decryptStringAsync === 'function'
        ? (await bounded(this.safeStorage.decryptStringAsync(bytes))).result
        : this.safeStorage.decryptString(bytes)
    }
    if (
      record.version === 2 &&
      record.mode === 'aes-256-gcm' &&
      typeof record.nonce === 'string' &&
      typeof record.tag === 'string' &&
      typeof record.ciphertext === 'string'
    ) {
      const decipher = createDecipheriv(
        'aes-256-gcm',
        await loadOrCreateFallbackKey(this.keyPath, false),
        Buffer.from(record.nonce, 'base64')
      )
      decipher.setAAD(FALLBACK_AAD)
      decipher.setAuthTag(Buffer.from(record.tag, 'base64'))
      return Buffer.concat([
        decipher.update(Buffer.from(record.ciphertext, 'base64')),
        decipher.final()
      ]).toString('utf8')
    }
    throw new Error('Unrecognized Dida365 credential envelope.')
  }

  async write(credential: StoredDidaCredential): Promise<void> {
    const temp = `${this.credentialPath}.${randomUUID()}.tmp`
    await mkdir(this.dir, { recursive: true, mode: 0o700 })
    try {
      const envelope = await this.encrypt(JSON.stringify(credential))
      await writeFile(temp, JSON.stringify(envelope), { mode: 0o600, flag: 'wx' })
      await rename(temp, this.credentialPath)
    } finally {
      await rm(temp, { force: true }).catch(() => undefined)
    }
  }

  async read(): Promise<StoredDidaCredential | null> {
    let raw: string
    try {
      raw = await readFile(this.credentialPath, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    }
    const parsed = JSON.parse(raw) as Record<string, unknown>
    const plaintext = await this.decrypt(parsed)
    const credential = JSON.parse(plaintext) as StoredDidaCredential
    if (!credential || typeof credential.accessToken !== 'string' || !credential.accessToken.trim()) {
      return null
    }
    return credential
  }

  async clear(): Promise<void> {
    await rm(this.credentialPath, { force: true }).catch(() => undefined)
  }
}
