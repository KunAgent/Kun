import { spawnOwnedProcess, stopOwnedProcess } from '../process/owned-process.js'
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { constants, createWriteStream } from 'node:fs'
import { access, chmod, copyFile, lstat, mkdir, mkdtemp, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import {
  ClaudeSdkInstallStatusSchema,
  type ClaudeSdkInstallStatus
} from '../contracts/model-connections.js'

const SDK_VERSION = '0.3.193'
const REGISTRY = 'https://registry.npmjs.org'
const MAX_METADATA_BYTES = 1024 * 1024
const MAX_DOWNLOAD_BYTES = 256 * 1024 * 1024
const MAX_BINARY_BYTES = 512 * 1024 * 1024
const TAR_TIMEOUT_MS = 120_000
const MAX_TOKEN_BUFFER_CHARS = 64 * 1024
const TOKEN_PATTERN = /sk-ant-oat[\w-]+/u
const COMPLETE_TOKEN_PATTERN = /(sk-ant-oat[\w-]+)[^\w-]/u

type RegistryIntegrity = {
  algorithm: 'sha512' | 'sha256' | 'sha1'
  expected: Buffer
}

export class ClaudeConnectionService {
  private state: ClaudeSdkInstallStatus = {
    installed: false,
    status: 'idle',
    receivedBytes: 0,
    totalBytes: 0
  }
  private installPromise?: Promise<void>

  constructor(private readonly options: {
    dataDir: string
    fetch?: typeof fetch
  }) {}

  async status(): Promise<ClaudeSdkInstallStatus> {
    const path = await this.resolveBinary()
    return ClaudeSdkInstallStatusSchema.parse({
      ...this.state,
      installed: Boolean(path),
      ...(path ? { path } : {})
    })
  }

  async install(): Promise<ClaudeSdkInstallStatus> {
    const current = await this.status()
    if (current.installed || this.installPromise) return current
    const pkg = platformPackage()
    if (!pkg) {
      this.state = { ...this.state, status: 'error', message: `Unsupported platform: ${process.platform}/${process.arch}` }
      return this.status()
    }
    this.state = { installed: false, status: 'downloading', receivedBytes: 0, totalBytes: 0 }
    this.installPromise = this.download(pkg).then(
      (path) => {
        process.env.KUN_CLAUDE_BINARY = path
        this.state = { ...this.state, installed: true, path, status: 'done' }
      },
      (error) => {
        this.state = { ...this.state, installed: false, status: 'error', message: safeError(error) }
      }
    ).finally(() => { this.installPromise = undefined })
    return this.status()
  }

  async setupToken(timeoutMs = 10 * 60 * 1000, signal?: AbortSignal): Promise<string> {
    if (signal?.aborted) throw new Error('Claude login cancelled')
    const binary = await this.resolveBinary()
    if (!binary) throw new Error('Claude Code is not installed')
    const child = await spawnOwnedProcess(binary, ['setup-token'], {
      stdio: ['ignore', 'pipe', 'pipe'], windowsHide: false, env: process.env
    })
    let abort: (() => void) | undefined
    try {
      return await new Promise<string>((resolve, reject) => {
        let settled = false
        let exitCode: number | null | undefined
        const stdoutDecoder = new StringDecoder('utf8')
        const stderrDecoder = new StringDecoder('utf8')
        let stdout = ''
        let stderr = ''
        let timer: ReturnType<typeof setTimeout> | undefined

        const onStdoutData = (chunk: Buffer | string): void => {
          stdout = appendBounded(stdout, decodeChunk(stdoutDecoder, chunk))
          const token = stdout.match(COMPLETE_TOKEN_PATTERN)?.[1]
          if (token) captureAndStop(token)
        }
        const onStderrData = (chunk: Buffer | string): void => {
          stderr = appendBounded(stderr, decodeChunk(stderrDecoder, chunk))
          const token = stderr.match(COMPLETE_TOKEN_PATTERN)?.[1]
          if (token) captureAndStop(token)
        }
        const onStdoutEnd = (): void => {
          stdout = appendBounded(stdout, stdoutDecoder.end())
          const token = stdout.match(TOKEN_PATTERN)?.[0]
          if (token) captureAndStop(token)
        }
        const onStderrEnd = (): void => {
          stderr = appendBounded(stderr, stderrDecoder.end())
          const token = stderr.match(TOKEN_PATTERN)?.[0]
          if (token) captureAndStop(token)
        }

        const done = (error?: Error, token?: string): void => {
          if (settled) return
          settled = true
          if (timer) clearTimeout(timer)
          child.stdout?.removeListener('data', onStdoutData)
          child.stderr?.removeListener('data', onStderrData)
          child.stdout?.removeListener('end', onStdoutEnd)
          child.stderr?.removeListener('end', onStderrEnd)
          if (error) reject(error)
          else resolve(token!)
        }
        const captureAndStop = (token: string): void => {
          if (settled) return
          void stopOwnedProcess(child).catch(() => undefined)
          done(undefined, token)
        }

        child.stdout?.on('data', onStdoutData)
        child.stderr?.on('data', onStderrData)
        child.stdout?.once('end', onStdoutEnd)
        child.stderr?.once('end', onStderrEnd)
        child.once('error', (error) => done(error))
        child.once('exit', (code) => { exitCode = code })
        child.once('close', (code) => {
          stdout = appendBounded(stdout, stdoutDecoder.end())
          stderr = appendBounded(stderr, stderrDecoder.end())
          const token = stdout.match(TOKEN_PATTERN)?.[0] ?? stderr.match(TOKEN_PATTERN)?.[0]
          if (token) done(undefined, token)
          else done(new Error(`claude setup-token exited with code ${code ?? exitCode ?? 'unknown'}`))
        })
        timer = setTimeout(() => {
          void stopOwnedProcess(child).catch(() => undefined)
          done(new Error('Claude login timed out'))
        }, timeoutMs)
        timer.unref?.()
        abort = (): void => {
          void stopOwnedProcess(child).catch(() => undefined)
          done(new Error('Claude login cancelled'))
        }
        signal?.addEventListener('abort', abort, { once: true })
        if (signal?.aborted) abort()
      })
    } finally {
      if (abort) signal?.removeEventListener('abort', abort)
    }
  }

  private async resolveBinary(): Promise<string | undefined> {
    const candidates = [
      process.env.KUN_CLAUDE_BINARY,
      this.downloadedPath(),
      optionalPackageBinary()
    ].filter((value): value is string => Boolean(value))
    for (const candidate of candidates) {
      try {
        await access(candidate)
        return candidate
      } catch { /* try the next source */ }
    }
    return undefined
  }

  private downloadedPath(): string {
    return join(this.options.dataDir, 'agent-sdk', binaryName())
  }

  private async download(pkg: string): Promise<string> {
    const fetchImpl = this.options.fetch ?? fetch
    const metadata = await fetchImpl(`${REGISTRY}/${pkg}/${SDK_VERSION}`, {
      redirect: 'error',
      signal: AbortSignal.timeout(30_000)
    })
    if (!metadata.ok) {
      await metadata.body?.cancel().catch(() => undefined)
      throw new Error(`Claude SDK registry request failed with HTTP ${metadata.status}`)
    }
    const value = await readBoundedJson(metadata, MAX_METADATA_BYTES) as {
      dist?: { tarball?: unknown; integrity?: unknown; shasum?: unknown }
    }
    const tarballUrl = assertRegistryTarballUrl(value.dist?.tarball)
    const integrity = parseRegistryIntegrity(value.dist)
    const response = await fetchImpl(tarballUrl, {
      redirect: 'error',
      signal: AbortSignal.timeout(30 * 60 * 1000)
    })
    if (!response.ok || !response.body) {
      await response.body?.cancel().catch(() => undefined)
      throw new Error(`Claude SDK download failed with HTTP ${response.status}`)
    }
    const declaredBytes = Number(response.headers.get('content-length'))
    if (Number.isFinite(declaredBytes) && declaredBytes > MAX_DOWNLOAD_BYTES) {
      await response.body.cancel().catch(() => undefined)
      throw new Error('Claude SDK archive exceeds maximum allowed size')
    }
    const totalBytes = Number.isFinite(declaredBytes) && declaredBytes > 0 ? declaredBytes : 0
    const destination = this.downloadedPath()
    const tempDir = await mkdtemp(join(tmpdir(), 'kun-claude-sdk-'))
    const archive = join(tempDir, 'sdk.tgz')
    const extractDir = join(tempDir, 'extract')
    const digest = createHash(integrity.algorithm)
    let receivedBytes = 0
    const counter = new Transform({
      transform: (chunk: Buffer, _encoding, callback) => {
        receivedBytes += chunk.length
        if (receivedBytes > MAX_DOWNLOAD_BYTES) {
          callback(new Error('Claude SDK archive exceeds maximum allowed size'))
          return
        }
        digest.update(chunk)
        this.state = { ...this.state, receivedBytes, totalBytes }
        callback(null, chunk)
      }
    })
    try {
      if (process.platform !== 'win32') await chmod(tempDir, 0o700)
      await pipeline(
        Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]),
        counter,
        createWriteStream(archive, { flags: 'wx', mode: 0o600 })
      )
      const actual = digest.digest()
      if (actual.byteLength !== integrity.expected.byteLength || !timingSafeEqual(actual, integrity.expected)) {
        throw new Error('Claude SDK archive integrity check failed')
      }
      await mkdir(extractDir, { mode: 0o700 })
      await runTar(['-xzf', archive, '-C', extractDir, '--strip-components=1', `package/${binaryName()}`])
      const extracted = join(extractDir, binaryName())
      const info = await lstat(extracted)
      if (!info.isFile() || info.isSymbolicLink() || info.size <= 0 || info.size > MAX_BINARY_BYTES) {
        throw new Error('Downloaded Claude binary is invalid')
      }
      if (process.platform !== 'win32') await chmod(extracted, 0o755)
      await mkdir(dirname(destination), { recursive: true, mode: 0o700 })
      await moveBinaryAtomically(extracted, destination)
      return destination
    } finally {
      await rm(tempDir, { recursive: true, force: true }).catch(() => undefined)
    }
  }
}

function decodeChunk(decoder: StringDecoder, chunk: Buffer | string): string {
  return Buffer.isBuffer(chunk) ? decoder.write(chunk) : chunk
}

function appendBounded(current: string, addition: string): string {
  if (!addition) return current
  const combined = `${current}${addition}`
  return combined.length > MAX_TOKEN_BUFFER_CHARS
    ? combined.slice(-MAX_TOKEN_BUFFER_CHARS)
    : combined
}

function assertRegistryTarballUrl(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new Error('Claude SDK registry response has no tarball')
  }
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error('Claude SDK registry tarball URL is invalid')
  }
  if (url.protocol !== 'https:' || url.origin !== REGISTRY || url.username || url.password || url.hash) {
    throw new Error(`Claude SDK tarball URL must use ${REGISTRY}`)
  }
  return url.toString()
}

function parseRegistryIntegrity(
  dist: { integrity?: unknown; shasum?: unknown } | undefined
): RegistryIntegrity {
  if (dist?.integrity !== undefined) {
    if (typeof dist.integrity !== 'string' || !dist.integrity.trim()) {
      throw new Error('Claude SDK registry response has an invalid integrity digest')
    }
    let sha256Candidate: RegistryIntegrity | undefined
    for (const token of dist.integrity.trim().split(/\s+/u)) {
      const match = /^(sha512|sha256)-([A-Za-z0-9+/]+={0,2})$/u.exec(token)
      if (!match) continue
      const algorithm = match[1] as 'sha512' | 'sha256'
      const expected = Buffer.from(match[2]!, 'base64')
      const expectedLength = algorithm === 'sha512' ? 64 : 32
      if (expected.byteLength !== expectedLength) continue
      if (algorithm === 'sha512') return { algorithm, expected }
      sha256Candidate ??= { algorithm, expected }
    }
    if (sha256Candidate) return sha256Candidate
    throw new Error('Claude SDK registry response has an unsupported or invalid integrity digest')
  }
  if (typeof dist?.shasum === 'string' && /^[a-f0-9]{40}$/iu.test(dist.shasum.trim())) {
    return { algorithm: 'sha1', expected: Buffer.from(dist.shasum.trim(), 'hex') }
  }
  throw new Error('Claude SDK registry response is missing a valid integrity digest')
}

async function readBoundedJson(response: Response, maxBytes: number): Promise<unknown> {
  const declared = Number(response.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => undefined)
    throw new Error('Claude SDK registry metadata exceeds maximum allowed size')
  }
  if (!response.body) throw new Error('Claude SDK registry response is empty')
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const next = await reader.read()
      if (next.done) break
      total += next.value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined)
        throw new Error('Claude SDK registry metadata exceeds maximum allowed size')
      }
      chunks.push(next.value)
    }
  } finally {
    reader.releaseLock()
  }
  return JSON.parse(Buffer.concat(chunks, total).toString('utf8')) as unknown
}

async function moveBinaryAtomically(source: string, destination: string): Promise<void> {
  try {
    await rename(source, destination)
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== 'EXDEV') throw error
    const staged = `${destination}.${randomUUID()}.tmp`
    try {
      await copyFile(source, staged, constants.COPYFILE_EXCL)
      if (process.platform !== 'win32') await chmod(staged, 0o755)
      await rename(staged, destination)
    } catch (stageError) {
      await rm(staged, { force: true }).catch(() => undefined)
      throw stageError
    }
  }
}

async function runTar(args: string[]): Promise<void> {
  const child = await spawnOwnedProcess('tar', args, { stdio: 'ignore', windowsHide: true, shell: false })
  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (error?: Error): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (error) reject(error)
      else resolve()
    }
    const timer = setTimeout(() => {
      void stopOwnedProcess(child).catch(() => undefined)
      finish(new Error('tar timed out'))
    }, TAR_TIMEOUT_MS)
    timer.unref?.()
    child.once('error', finish)
    child.once('exit', (code) => finish(code === 0 ? undefined : new Error(`tar exited with code ${code}`)))
  })
}

function platformPackage(): string | undefined {
  const platform = process.platform === 'darwin' ? 'darwin'
    : process.platform === 'win32' ? 'win32'
      : process.platform === 'linux' ? 'linux' : undefined
  const arch = process.arch === 'arm64' ? 'arm64' : process.arch === 'x64' ? 'x64' : undefined
  return platform && arch ? `@anthropic-ai/claude-agent-sdk-${platform}-${arch}` : undefined
}

function binaryName(): string { return process.platform === 'win32' ? 'claude.exe' : 'claude' }

function optionalPackageBinary(): string | undefined {
  const pkg = platformPackage()
  if (!pkg) return undefined
  const kunRoot = fileURLToPath(new URL('../../', import.meta.url))
  return join(kunRoot, 'node_modules', pkg, binaryName())
}

function safeError(error: unknown): string { return error instanceof Error ? error.message : String(error) }
