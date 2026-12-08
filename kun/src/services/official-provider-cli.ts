import type { spawn, SpawnOptions } from 'node:child_process'
import { spawnOwnedProcess, stopOwnedProcess } from '../process/owned-process.js'
import { createHash, randomUUID } from 'node:crypto'
import { constants, createWriteStream, existsSync } from 'node:fs'
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  rename,
  rm,
  stat
} from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, join, posix, win32 } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import * as yauzl from 'yauzl'
import {
  getProviderCatalogPreset,
  parseAntigravityModelCatalog,
  type AntigravityModelCatalog
} from '@kun/provider-catalog'
import {
  ModelConnectionCliAuthRequestSchema,
  type ModelConnectionCliAuthRequest,
  type ModelConnectionSnapshot
} from '../contracts/model-connections.js'
import type { NativeAgentNetworkPolicy } from '../contracts/native-agent-network.js'
import { createProxyFetch } from '../adapters/model/proxy-fetch.js'
import { GeminiCliOAuthSource } from '../adapters/model/gemini-cli-oauth.js'
import { buildHarnessEnv } from '../harness/harness-env.js'
import { harnessExecutableEnv } from '../harness/harness-executable-env.js'
import { sdkProcessBaseEnv } from '../runtime/agent-sdk/sdk-process-environment.js'
import type { ModelConnectionRegistry } from './model-connection-registry.js'

const MAX_ANTIGRAVITY_BINARY_BYTES = 512 * 1024 * 1024
const CAPTURE_DRAIN_MS = 250

export type OfficialProviderCliId = ModelConnectionCliAuthRequest['provider']

export type OfficialProviderCliCommand = {
  provider: OfficialProviderCliId
  command: string
  args: string[]
  displayName: string
}

type AntigravityAsset = {
  name: string
  sha256: string
  archiveKind: 'tar.gz' | 'zip'
  binaryName: string
}

export const ANTIGRAVITY_CLI_VERSION = '1.5.9'
const ANTIGRAVITY_RELEASE_BASE =
  `https://github.com/google-antigravity/antigravity-cli/releases/download/${ANTIGRAVITY_CLI_VERSION}`

const ANTIGRAVITY_ASSETS: Record<string, AntigravityAsset> = {
  'linux-arm64': {
    name: 'agy_cli_linux_arm64.tar.gz',
    sha256: '3a18c238c7ee6661e43df7e824a7d4c1bed78aeeda09430921a0f1dbfe825bca',
    archiveKind: 'tar.gz',
    binaryName: 'antigravity'
  },
  'linux-x64': {
    name: 'agy_cli_linux_x64.tar.gz',
    sha256: '8b1f5e56779f2434a0af36f1b715a8392a084de550f8c68bc79821f95fabf3fa',
    archiveKind: 'tar.gz',
    binaryName: 'antigravity'
  },
  'darwin-arm64': {
    name: 'agy_cli_mac_arm64.tar.gz',
    sha256: '51fb8eb7e18c53d4665f0043b761f04f4d0d4b2eb046bac6c2dcbe32473b5b2e',
    archiveKind: 'tar.gz',
    binaryName: 'antigravity'
  },
  'darwin-x64': {
    name: 'agy_cli_mac_x64.tar.gz',
    sha256: 'd0fb8e28c233fadbe612fa273d06b6c189932a33f1c16f0d2c1cb6732123d6c3',
    archiveKind: 'tar.gz',
    binaryName: 'antigravity'
  },
  'win32-arm64': {
    name: 'agy_cli_windows_arm64.zip',
    sha256: '9e54f3dc7b89856d8d1d019fd4b1928b69d6b4c5c4628407461ceab0e8404f06',
    archiveKind: 'zip',
    binaryName: 'antigravity.exe'
  },
  'win32-x64': {
    name: 'agy_cli_windows_x64.zip',
    sha256: '14066ebc90e6350ee8922960e561c4831b37700b1827415d63480eef6d1e470b',
    archiveKind: 'zip',
    binaryName: 'antigravity.exe'
  }
}

export function antigravityCliAsset(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): AntigravityAsset | undefined {
  return ANTIGRAVITY_ASSETS[`${platform}-${arch}`]
}

export function antigravityCliBinaryName(
  platform: NodeJS.Platform = process.platform
): string {
  return platform === 'win32' ? 'agy.exe' : 'agy'
}

export function antigravityCliBinaryPath(dataDir: string): string {
  return join(dataDir, 'provider-cli', 'antigravity', antigravityCliBinaryName())
}

export function resolveAntigravityCliCommand(
  dataDir: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): OfficialProviderCliCommand | undefined {
  const executable = antigravityCliBinaryName(platform)
  const pathCandidates = executableCandidates(executable, env, platform)
  const command = [
    join(dataDir, 'provider-cli', 'antigravity', executable),
    ...pathCandidates,
    // Older GUI-managed installs used the full upstream binary name.
    ...executableCandidates(platform === 'win32' ? 'antigravity.exe' : 'antigravity', env, platform)
  ].find((candidate) => existsSync(candidate))
  return command
    ? { provider: 'antigravity', command, args: [], displayName: 'Antigravity CLI' }
    : undefined
}

export function resolveGeminiCliCommand(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): OfficialProviderCliCommand | undefined {
  const executable = platform === 'win32' ? 'gemini.cmd' : 'gemini'
  const command = executableCandidates(executable, env, platform).find((candidate) => existsSync(candidate))
  if (command) {
    return {
      provider: 'gemini-cli',
      command,
      args: [],
      displayName: 'Gemini CLI'
    }
  }
  return undefined
}

function resolveInstallerFetch(
  fetchImpl: typeof fetch | undefined,
  policy: NativeAgentNetworkPolicy | undefined
): typeof fetch {
  if (fetchImpl) return fetchImpl
  const explicitProxy = envValue(process.env, 'HTTPS_PROXY') ?? envValue(process.env, 'HTTP_PROXY') ?? envValue(process.env, 'ALL_PROXY')
  if (explicitProxy?.trim()) return createProxyFetch(explicitProxy.trim()) ?? fetch
  if (policy?.source === 'explicit-required') {
    throw new Error('Installer system proxy rules require explicit HTTP_PROXY/HTTPS_PROXY environment variables.')
  }
  return policy?.source === 'system' ? (createProxyFetch(policy.proxyUrl) ?? fetch) : fetch
}

export async function installAntigravityCli(options: {
  dataDir: string
  fetchImpl?: typeof fetch
  network?: NativeAgentNetworkPolicy
  onProgress?: (receivedBytes: number, totalBytes: number) => void
}): Promise<OfficialProviderCliCommand> {
  const asset = antigravityCliAsset()
  if (!asset) throw new Error(`Antigravity CLI does not support ${process.platform}/${process.arch}`)
  const fetchImpl = resolveInstallerFetch(options.fetchImpl, options.network)
  const temporaryRoot = await mkdtemp(join(tmpdir(), 'kun-antigravity-install-'))
  const archivePath = join(temporaryRoot, asset.name)
  const extractDir = join(temporaryRoot, 'extract')
  const destination = antigravityCliBinaryPath(options.dataDir)
  try {
    const response = await fetchImpl(`${ANTIGRAVITY_RELEASE_BASE}/${asset.name}`, {
      signal: AbortSignal.timeout(30 * 60 * 1000)
    })
    if (!response.ok || !response.body) {
      throw new Error(`Antigravity CLI download failed with HTTP ${response.status}`)
    }
    const totalBytes = Number(response.headers.get('content-length')) || 0
    let receivedBytes = 0
    const digest = createHash('sha256')
    const verifier = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        receivedBytes += chunk.length
        digest.update(chunk)
        options.onProgress?.(receivedBytes, totalBytes)
        callback(null, chunk)
      }
    })
    await pipeline(
      Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]),
      verifier,
      createWriteStream(archivePath, { mode: 0o600 })
    )
    if (digest.digest('hex') !== asset.sha256) {
      throw new Error(`Antigravity CLI checksum mismatch for ${asset.name}`)
    }
    await mkdir(extractDir, { recursive: true, mode: 0o700 })
    if (asset.archiveKind === 'zip') {
      await extractZipBinary(archivePath, extractDir, asset.binaryName)
    } else {
      await runProcess('tar', ['-xzf', archivePath, '-C', extractDir], 60_000)
    }
    const extracted = await findExtractedBinary(extractDir, asset.binaryName)
    const details = await stat(extracted)
    if (!details.isFile() || details.size <= 0) {
      throw new Error(`${asset.binaryName} was not found in ${basename(asset.name)}`)
    }
    await mkdir(dirname(destination), { recursive: true, mode: 0o700 })
    const staged = `${destination}.${randomUUID()}.tmp`
    await copyFile(extracted, staged)
    if (process.platform !== 'win32') await chmod(staged, 0o755)
    try {
      await rename(staged, destination)
    } catch (error) {
      await rm(staged, { force: true }).catch(() => undefined)
      const code = (error as NodeJS.ErrnoException | undefined)?.code
      if (process.platform === 'win32' && (code === 'EBUSY' || code === 'EPERM' || code === 'EACCES')) {
        throw new Error('Antigravity CLI executable is currently in use. Stop active Antigravity sessions and retry installation.')
      }
      throw error
    }
    return {
      provider: 'antigravity',
      command: destination,
      args: [],
      displayName: 'Antigravity CLI'
    }
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true }).catch(() => undefined)
  }
}

export async function verifyOfficialProviderLogin(options: {
  provider: OfficialProviderCliId
  dataDir: string
  geminiOAuthSource?: GeminiCliOAuthSource
  nativeNetworkEnv?: () => Record<string, string>
  spawnFn?: typeof spawn
}): Promise<string[]> {
  if (options.provider === 'gemini-cli') {
    await (options.geminiOAuthSource ?? new GeminiCliOAuthSource()).accessToken()
    return [...requirePreset('gemini-cli-subscription').models]
  }
  const command = resolveAntigravityCliCommand(options.dataDir)
  if (!command) throw new Error('Antigravity CLI is not installed')
  const output = await captureProcess(
    command.command,
    [...command.args, 'models'],
    60_000,
    options.spawnFn,
    options.nativeNetworkEnv?.()
  )
  const catalog = parseAntigravityModelCatalog(output.stdout)
  const models: string[] = catalog.models.map((model) => model.id)
  if (models.length === 0) {
    if (output.timedOut) throw new Error(`${command.command} login verification timed out`)
    throw new Error(output.stderr.trim() || 'Antigravity CLI login could not be verified')
  }
  return models
}

export type OfficialProviderCliStatus = {
  installed: boolean
  version: string
  directory: string
  path?: string
  download: OfficialProviderCliDownloadState | null
}

export type OfficialProviderCliDownloadState = {
  status: 'downloading' | 'done' | 'error'
  receivedBytes: number
  totalBytes: number
  message?: string
}

export class OfficialProviderCliService {
  private download: OfficialProviderCliDownloadState | null = null
  private installPromise: Promise<OfficialProviderCliDownloadState> | undefined

  constructor(private readonly options: {
    dataDir: string
    fetchImpl?: typeof fetch
    installerNetwork?: () => NativeAgentNetworkPolicy | undefined
    nativeNetworkEnv?: () => Record<string, string>
    legacyBinaryPaths?: readonly string[]
  }) {}

  async status(): Promise<OfficialProviderCliStatus> {
    await this.importLegacyInstall()
    const command = resolveAntigravityCliCommand(this.options.dataDir)
    return {
      installed: Boolean(command),
      version: ANTIGRAVITY_CLI_VERSION,
      directory: dirname(antigravityCliBinaryPath(this.options.dataDir)),
      ...(command ? { path: command.command } : {}),
      download: this.download
    }
  }

  install(): Promise<OfficialProviderCliDownloadState> {
    if (this.installPromise) return this.installPromise
    this.download = { status: 'downloading', receivedBytes: 0, totalBytes: 0 }
    this.installPromise = installAntigravityCli({
      dataDir: this.options.dataDir,
      ...(this.options.fetchImpl ? { fetchImpl: this.options.fetchImpl } : {}),
      ...(this.options.installerNetwork ? { network: this.options.installerNetwork() } : {}),
      onProgress: (receivedBytes, totalBytes) => {
        this.download = { status: 'downloading', receivedBytes, totalBytes }
      }
    }).then(() => {
      const previous = this.download
      return this.download = {
        status: 'done',
        receivedBytes: previous?.receivedBytes ?? 0,
        totalBytes: previous?.totalBytes ?? 0
      }
    }, (error: unknown) => {
      const previous = this.download
      return this.download = {
        status: 'error',
        receivedBytes: previous?.receivedBytes ?? 0,
        totalBytes: previous?.totalBytes ?? 0,
        message: error instanceof Error ? error.message : String(error)
      }
    }).finally(() => {
      this.installPromise = undefined
    })
    return this.installPromise
  }

  async models(spawnFn?: typeof spawn): Promise<AntigravityModelCatalog> {
    await this.importLegacyInstall()
    const command = resolveAntigravityCliCommand(this.options.dataDir)
    if (!command) throw new Error('Antigravity CLI is not installed')
    const output = await captureProcess(
      command.command,
      [...command.args, 'models'],
      60_000,
      spawnFn,
      this.options.nativeNetworkEnv?.()
    )
    const catalog = parseAntigravityModelCatalog(output.stdout)
    if (catalog.models.length === 0) {
      if (output.timedOut) throw new Error(`${command.command} login verification timed out`)
      throw new Error(output.stderr.trim() || 'Antigravity CLI returned no subscription models')
    }
    return catalog
  }

  private async importLegacyInstall(): Promise<void> {
    const destination = antigravityCliBinaryPath(this.options.dataDir)
    if (existsSync(destination)) return
    for (const source of this.options.legacyBinaryPaths ?? legacyAntigravityBinaryPaths()) {
      if (!await trustedLegacyBinary(source)) continue
      try {
        await mkdir(dirname(destination), { recursive: true, mode: 0o700 })
        await copyFile(source, destination, constants.COPYFILE_EXCL)
        if (process.platform !== 'win32') await chmod(destination, 0o755)
        return
      } catch {
        if (existsSync(destination)) return
      }
    }
  }
}

function legacyAntigravityBinaryPaths(): string[] {
  const binary = antigravityCliBinaryName()
  const home = homedir()
  return process.platform === 'darwin'
    ? [join(home, 'Library', 'Application Support', 'Kun', 'antigravity-cli', binary)]
    : process.platform === 'win32'
      ? [join(process.env.APPDATA ?? join(home, 'AppData', 'Roaming'), 'Kun', 'antigravity-cli', binary)]
      : [join(process.env.XDG_CONFIG_HOME ?? join(home, '.config'), 'Kun', 'antigravity-cli', binary)]
}

async function trustedLegacyBinary(path: string): Promise<boolean> {
  try {
    const parent = await lstat(dirname(path))
    const file = await lstat(path)
    const owned = typeof process.getuid !== 'function'
      || (parent.uid === process.getuid() && file.uid === process.getuid())
    return owned
      && parent.isDirectory()
      && !parent.isSymbolicLink()
      && file.isFile()
      && !file.isSymbolicLink()
      && file.nlink === 1
      && file.size > 0
      && file.size <= MAX_ANTIGRAVITY_BINARY_BYTES
  } catch {
    return false
  }
}

export class OfficialProviderAuthService {
  constructor(private readonly options: {
    dataDir: string
    registry: ModelConnectionRegistry
    geminiOAuthSource?: GeminiCliOAuthSource
    nativeNetworkEnv?: () => Record<string, string>
    spawnFn?: typeof spawn
  }) {}

  async complete(raw: unknown): Promise<ModelConnectionSnapshot> {
    const input = ModelConnectionCliAuthRequestSchema.parse(raw)
    await this.options.registry.assertRevision(input.expectedRevision)
    const models = await verifyOfficialProviderLogin({
      provider: input.provider,
      dataDir: this.options.dataDir,
      ...(this.options.geminiOAuthSource
        ? { geminiOAuthSource: this.options.geminiOAuthSource }
        : {}),
      ...(this.options.nativeNetworkEnv
        ? { nativeNetworkEnv: this.options.nativeNetworkEnv }
        : {}),
      ...(this.options.spawnFn ? { spawnFn: this.options.spawnFn } : {})
    })
    const preset = requirePreset(
      input.provider === 'gemini-cli'
        ? 'gemini-cli-subscription'
        : 'gemini-subscription'
    )
    const selectedModel = input.model && models.includes(input.model)
      ? input.model
      : models[0] ?? preset.models[0]
    if (!selectedModel) throw new Error(`${preset.name} returned no models`)
    return this.options.registry.connectAuthenticated({
      expectedRevision: input.expectedRevision,
      id: preset.id,
      name: preset.name,
      presetSource: preset.id,
      kind: preset.kind,
      authType: preset.authType,
      ...(preset.baseUrl ? { baseUrl: preset.baseUrl } : {}),
      endpointFormat: preset.endpointFormat,
      models,
      selectedModel,
      select: input.select,
      externalAuthVerified: true
    })
  }
}

function requirePreset(id: string) {
  const preset = getProviderCatalogPreset(id)
  if (!preset) throw new Error(`provider preset is unavailable: ${id}`)
  return preset
}

function envValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const lower = name.toLowerCase()
  for (const [key, value] of Object.entries(env)) {
    if (key.toLowerCase() === lower && value !== undefined) return value
  }
  return undefined
}

export function antigravityExecutableCandidates(
  executable: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform
): string[] {
  return executableCandidates(executable, env, platform)
}

function executableCandidates(
  executable: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform
): string[] {
  const isWin = platform === 'win32'
  const pathApi = isWin ? win32 : posix
  const rawPath = envValue(env, 'PATH') ?? ''
  const fromPath = rawPath
    .split(pathApi.delimiter)
    .map((directory) => isWin ? directory.trim().replace(/^"(.*)"$/u, '$1').trim() : directory)
    .filter(Boolean)
    .map((directory) => pathApi.join(directory, executable))
  const home = envValue(env, 'HOME') || envValue(env, 'USERPROFILE') || homedir()
  const appData = envValue(env, 'APPDATA')
  const localAppData = envValue(env, 'LOCALAPPDATA')
  return [
    ...fromPath,
    pathApi.join(home, '.local', 'bin', executable),
    ...(platform === 'darwin'
      ? [pathApi.join('/opt/homebrew/bin', executable), pathApi.join('/usr/local/bin', executable)]
      : isWin
        ? [
            pathApi.join(localAppData || pathApi.join(home, 'AppData', 'Local'), 'agy', 'bin', executable),
            ...(appData ? [pathApi.join(appData, 'npm', executable)] : []),
            pathApi.join(home, '.bun', 'bin', executable)
          ]
        : [pathApi.join('/usr/local/bin', executable), pathApi.join('/usr/bin', executable)])
  ]
}

async function findExtractedBinary(root: string, binaryName: string): Promise<string> {
  const direct = join(root, binaryName)
  if (existsSync(direct)) return direct
  const nested = join(root, 'bin', binaryName)
  if (existsSync(nested)) return nested
  throw new Error(`${binaryName} was not found in the Antigravity archive`)
}

async function extractZipBinary(
  archivePath: string,
  destination: string,
  binaryName: string
): Promise<void> {
  const archive = await yauzl.openPromise(archivePath, {
    lazyEntries: true,
    decodeStrings: true,
    validateEntrySizes: true,
    strictFileNames: true,
    autoClose: false
  })
  try {
    let found = false
    for await (const entry of archive.eachEntry()) {
      const normalized = entry.fileName.replaceAll('\\', '/')
      if (normalized.endsWith('/') || basename(normalized) !== binaryName) continue
      if (entry.uncompressedSize > MAX_ANTIGRAVITY_BINARY_BYTES) {
        throw new Error('Antigravity CLI archive entry exceeds the size limit')
      }
      const target = join(destination, binaryName)
      const input = await archive.openReadStreamPromise(entry)
      await pipeline(input, createWriteStream(target, { flags: 'wx', mode: 0o700 }))
      found = true
      break
    }
    if (!found) throw new Error(`${binaryName} was not found in the Antigravity archive`)
  } finally {
    archive.close()
  }
}

async function runProcess(command: string, args: string[], timeoutMs: number): Promise<void> {
  const child = await spawnOwnedProcess(command, args, { stdio: 'ignore', windowsHide: true, shell: false })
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
      void stopOwnedProcess(child).catch(reject)
      finish(new Error(`${command} timed out`))
    }, timeoutMs)
    child.once('error', finish)
    child.once('exit', (code) => finish(
      code === 0 ? undefined : new Error(`${command} exited with code ${code ?? 'unknown'}`)
    ))
  })
}

async function captureProcess(
  command: string,
  args: string[],
  timeoutMs: number,
  spawnFn?: typeof spawn,
  networkEnv?: Record<string, string>
): Promise<{ stdout: string; stderr: string; timedOut: boolean }> {
  const options: SpawnOptions = {
    cwd: tmpdir(),
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    shell: false,
    env: buildHarnessEnv({
      base: harnessExecutableEnv(sdkProcessBaseEnv()),
      add: { ...networkEnv, AGY_CLI_DISABLE_AUTO_UPDATE: 'true' }
    })
  }
  const child = spawnFn ? spawnFn(command, args, options) : await spawnOwnedProcess(command, args, options)
  return new Promise((resolve, reject) => {
    const stdoutDecoder = new StringDecoder('utf8')
    const stderrDecoder = new StringDecoder('utf8')
    let stdout = ''
    let stderr = ''
    let settled = false
    let timedOut = false
    const finish = (error?: Error): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      stdout = `${stdout}${stdoutDecoder.end()}`.slice(-256 * 1024)
      stderr = `${stderr}${stderrDecoder.end()}`.slice(-64 * 1024)
      if (error) reject(error)
      else resolve({ stdout, stderr, timedOut })
    }
    const timer = setTimeout(() => {
      timedOut = true
      if (spawnFn) child.kill()
      else void stopOwnedProcess(child, { graceMs: 0 }).catch(() => undefined)
      // Preserve stdout collected before timeout so complete `agy models` output still counts.
      finish()
    }, timeoutMs)
    timer.unref?.()
    child.stdout?.on('data', (chunk: Buffer | string) => {
      const text = Buffer.isBuffer(chunk) ? stdoutDecoder.write(chunk) : chunk
      stdout = `${stdout}${text}`.slice(-256 * 1024)
    })
    child.stderr?.on('data', (chunk: Buffer | string) => {
      const text = Buffer.isBuffer(chunk) ? stderrDecoder.write(chunk) : chunk
      stderr = `${stderr}${text}`.slice(-64 * 1024)
    })
    child.once('error', finish)
    child.once('exit', (code) => {
      const finalize = () => finish(
        code === 0 ? undefined : new Error(stderr.trim() || `${command} exited with code ${code ?? 'unknown'}`)
      )
      const openStreams = timedOut ? [] : [child.stdout, child.stderr].filter(
        (stream): stream is NonNullable<typeof stream> => Boolean(stream && !stream.readableEnded && !stream.destroyed)
      )
      if (!openStreams.length) { finalize(); return }
      let remaining = openStreams.length
      let done = false
      const drainTimer = setTimeout(() => {
        if (done) return
        done = true
        finalize()
      }, CAPTURE_DRAIN_MS)
      drainTimer.unref?.()
      for (const stream of openStreams) {
        let streamDone = false
        const settleStream = () => {
          if (streamDone || done) return
          streamDone = true
          stream.removeListener('end', settleStream)
          stream.removeListener('close', settleStream)
          stream.removeListener('error', settleStream)
          remaining -= 1
          if (remaining <= 0) {
            done = true
            clearTimeout(drainTimer)
            finalize()
          }
        }
        stream.once('end', settleStream)
        stream.once('close', settleStream)
        stream.once('error', settleStream)
      }
    })
  })
}
