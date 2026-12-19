import { createHash } from 'node:crypto'
import { lstatSync } from 'node:fs'
import { join } from 'node:path'
import type { HarnessDefinition } from '../../contracts/harness.js'
import { opencodeConfig } from '../gateway-config-templates.js'
import { OPENCODE_DEFINITION } from './opencode.js'
import { devEcoIsolationEnv, explainOpenCodeServiceFailure } from './opencode-service-failure.js'
import type { AgentProviderModule, ProviderEnv, ProviderGatewayConfigInput } from './provider-module.js'
import { homeOf, nonempty, readBoundedFile, readJsonObject, xdgDataHome } from './support.js'

const LIMIT = 64 * 1024
const DUMMY_KEY = 'opencode-oauth-dummy-key'
const DEVECO_APP = 'deveco'
const AGREEMENT_FAILURE = /(?:service agreements changed|product agreements in deveco code|deveco auth consent)/i

const hashText = (value: string): string => createHash('sha256').update(value).digest('hex')

const envName = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(value)

const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}

function plainSecret(value: unknown): value is string {
  return nonempty(value) && value.trim() !== DUMMY_KEY &&
    !/^(?:changeme|your[_-].*(?:key|token).*|\*+|<[^>]+>)$/i.test(value.trim())
}

/**
 * DevEco Code encrypts `access`, `refresh`, `key` and `token` in `auth.json`
 * with AES-256-GCM envelopes. Treat a structurally valid envelope as
 * configured evidence without ever touching local KEK/DEK files.
 */
function encryptedAuthField(value: unknown, allowEmptyCiphertext = false): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const entry = value as Record<string, unknown>
  return entry.algorithm === 'aes-256-gcm' &&
    typeof entry.version === 'number' && Number.isFinite(entry.version) &&
    (allowEmptyCiphertext ? typeof entry.ciphertext === 'string' : nonempty(entry.ciphertext)) &&
    nonempty(entry.iv) && nonempty(entry.authTag) &&
    typeof entry.timeStamp === 'number' && Number.isFinite(entry.timeStamp)
}

function secretValue(value: unknown): boolean {
  return plainSecret(value) || encryptedAuthField(value)
}

function parseJsonObject(text: string): Record<string, unknown> {
  try {
    return object(JSON.parse(text))
  } catch {
    return {}
  }
}

function parseJsoncObject(text: string): Record<string, unknown> {
  if (!text || text === 'unreadable') return {}
  let clean = ''
  let quoted = false
  let escaped = false
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!
    if (quoted) {
      clean += ch
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') quoted = false
      continue
    }
    if (ch === '"') {
      quoted = true
      clean += ch
      continue
    }
    if (ch === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i += 1
      clean += '\n'
    } else if (ch === '/' && text[i + 1] === '*') {
      i += 2
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i += 1
      if (i >= text.length) return {}
      i += 1
      clean += ' '
    } else {
      clean += ch
    }
  }
  let normalized = ''
  quoted = false
  escaped = false
  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i]!
    if (!quoted && ch === ',' && /^[\s]*[}\]]/.test(clean.slice(i + 1))) continue
    normalized += ch
    if (escaped) escaped = false
    else if (quoted && ch === '\\') escaped = true
    else if (ch === '"') quoted = !quoted
  }
  return parseJsonObject(normalized)
}

function devEcoAuthEntryConfigured(value: unknown): boolean {
  const entry = object(value)
  if (entry.type === 'oauth') {
    // Huawei ID OAuth records encrypt access/refresh and may leave refresh empty.
    const refreshOk = entry.refresh === undefined || typeof entry.refresh === 'string' || encryptedAuthField(entry.refresh, true)
    return secretValue(entry.access) && refreshOk &&
      typeof entry.expires === 'number' && Number.isFinite(entry.expires) && entry.expires > 0
  }
  if (entry.type === 'api' || entry.type === 'api_key') return secretValue(entry.key)
  if (entry.type === 'wellknown') return secretValue(entry.key) && secretValue(entry.token)
  return false
}

function configProviderKeyConfigured(
  config: Record<string, unknown>,
  env: ProviderEnv,
  references: Set<string>
): boolean {
  let configured = false
  for (const provider of Object.values(object(config.provider))) {
    const rawKey = object(object(provider).options).apiKey
    if (!nonempty(rawKey) || rawKey.startsWith('!')) continue
    const referenced = /^\{env:([A-Z][A-Z0-9_]{0,63})\}$/.exec(rawKey)?.[1]
    if (referenced) {
      references.add(referenced)
      if (plainSecret(env[referenced])) configured = true
    } else if (!rawKey.includes('${') && plainSecret(rawKey)) {
      configured = true
    }
  }
  return configured
}

/** DevEco Code's config files under `$DEVECO_CONFIG_DIR` / `$XDG_CONFIG_HOME/deveco` plus `$DEVECO_CONFIG`. */
export function devEcoConfigFiles(env: ProviderEnv, home: string): string[] {
  const dir = env.DEVECO_CONFIG_DIR || join(env.XDG_CONFIG_HOME || join(home, '.config'), DEVECO_APP)
  return [...new Set([
    ...(env.DEVECO_CONFIG ? [env.DEVECO_CONFIG] : []),
    join(dir, 'config.json'),
    join(dir, 'deveco.json'),
    join(dir, 'deveco.jsonc')
  ])]
}

function boundedFileState(path: string): ['missing'] | ['unreadable', string[]] | ['file', string] {
  try {
    const stat = lstatSync(path, { bigint: true })
    const meta = [stat.dev.toString(), stat.ino.toString(), stat.mode.toString(), stat.size.toString(),
      stat.mtimeNs.toString(), stat.ctimeNs.toString()]
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > BigInt(LIMIT)) return ['unreadable', meta]
    const raw = readBoundedFile(path)
    return raw === 'unreadable' ? ['unreadable', meta] : ['file', raw]
  } catch {
    return ['missing']
  }
}

function hashedFileState(path: string): unknown {
  const state = boundedFileState(path)
  return state[0] === 'file' ? ['file', hashText(state[1])] : state
}

function authFileFingerprint(path: string): unknown {
  const state = boundedFileState(path)
  if (state[0] !== 'file') return state
  let parsed: unknown
  try {
    parsed = JSON.parse(state[1])
  } catch {
    return ['invalid', hashText(state[1])]
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return ['invalid', hashText(state[1])]
  }
  return ['entries', Object.entries(parsed as Record<string, unknown>)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([providerId, value]) => {
      const entry = object(value)
      if (entry.type === 'oauth') {
        // `deveco` refreshes short-lived OAuth tokens in `auth.json` mid-session
        // (atomic rename with fresh AES-256-GCM IV, timestamp, and expiry). Bind
        // only stable configured account fields here; login/logout/account switch
        // is tracked via `token.enc` and entry removal/invalidation.
        return devEcoAuthEntryConfigured(entry)
          ? [
              providerId,
              'oauth:configured',
              entry.isRealName === true,
              typeof entry.accountId === 'string' ? entry.accountId : '',
              typeof entry.enterpriseUrl === 'string' ? entry.enterpriseUrl : ''
            ]
          : [providerId, 'oauth:invalid', hashText(JSON.stringify(value))]
      }
      return [providerId, 'static', hashText(JSON.stringify(value))]
    })]
}

/**
 * Credential identity for DevEco Code that survives automatic Huawei OAuth
 * access-token refreshes in `auth.json` while still invalidating on logout,
 * account switch (`token.enc`), static API-key edits, tampering, or updated
 * service-agreement consent (`product-agreement.json`). Never touches KEK/DEK
 * files (`token.dek` or `keys/`).
 */
export function devEcoCredentialFingerprint(env: ProviderEnv): string {
  const home = homeOf(env)
  const authPath = join(xdgDataHome(env, home), DEVECO_APP, 'auth.json')
  const configDir = join(env.XDG_CONFIG_HOME || join(home, '.config'), DEVECO_APP)
  const stateDir = join(env.XDG_STATE_HOME || join(home, '.local/state'), DEVECO_APP)
  return hashText(JSON.stringify({
    auth: authFileFingerprint(authPath),
    tokenEnc: hashedFileState(join(configDir, 'token.enc')),
    agreement: hashedFileState(join(stateDir, 'product-agreement.json'))
  }))
}

function devEcoConfigSources(env: ProviderEnv): Record<string, unknown>[] {
  const configs = devEcoConfigFiles(env, homeOf(env)).map((path) => parseJsoncObject(readBoundedFile(path)))
  const inline = env.DEVECO_CONFIG_CONTENT
  if (typeof inline === 'string' && Buffer.byteLength(inline) <= LIMIT) {
    configs.push(parseJsoncObject(inline))
  }
  return configs
}

function devEcoAuthConfigured(
  merged: ProviderEnv,
  native: ProviderEnv,
  files: readonly string[],
  references = new Set<string>()
): boolean {
  const injected = merged.DEVECO_AUTH_CONTENT
  let records: Record<string, unknown>[]
  if (typeof injected === 'string' && injected.length > 0) {
    if (Buffer.byteLength(injected) > LIMIT) {
      records = []
    } else {
      let parsed: unknown
      try { parsed = JSON.parse(injected) } catch { parsed = undefined }
      records = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? [parsed as Record<string, unknown>]
        : files.map((path) => readJsonObject(path))
    }
  } else {
    records = files.map((path) => readJsonObject(path))
  }
  const hasAuth = records.some((entry) => Object.values(entry).some(devEcoAuthEntryConfigured))
  let hasConfigKey = false
  for (const config of devEcoConfigSources(merged)) {
    if (configProviderKeyConfigured(config, native, references)) hasConfigKey = true
  }
  return hasAuth || hasConfigKey
}

function devEcoCredentialEnv(base: ProviderEnv): Record<string, string> {
  const references = new Set<string>()
  for (const config of devEcoConfigSources(base)) {
    configProviderKeyConfigured(config, base, references)
  }
  if (typeof base.DEVECO_CONFIG_CONTENT === 'string' && Buffer.byteLength(base.DEVECO_CONFIG_CONTENT) <= LIMIT) {
    references.add('DEVECO_CONFIG_CONTENT')
  }
  return Object.fromEntries(
    [...references].flatMap((key) =>
      envName(key) && typeof base[key] === 'string' && Buffer.byteLength(base[key]!) <= LIMIT
        ? [[key, base[key]!]]
        : []
    )
  )
}

/**
 * Huawei DevEco Code (`@deveco/deveco-code`) is an OpenCode fork tailored for
 * HarmonyOS development with built-in free models authenticated via a
 * real-name verified Huawei Developer account.
 *
 * Compared with upstream OpenCode:
 * - Command, XDG app dir, config files, DB and env overrides all use `deveco`
 *   (`deveco acp`, `~/.config/deveco/deveco.json(c)`, `~/.local/share/deveco`,
 *   `DEVECO_CONFIG`, `DEVECO_DB`).
 * - ACP `authenticate` is a no-op and `session/new` succeeds with zero models
 *   when signed out, so native-login readiness requires local evidence from
 *   `deveco auth login` (AES-256-GCM encrypted `auth.json`), `DEVECO_API_KEY`,
 *   or a provider key in `deveco.json(c)`.
 */
export function devEcoCodeDefinition(opencode: HarnessDefinition): HarnessDefinition {
  const { historySource: _history, setup: _setup, ...shared } = opencode
  return {
    ...shared,
    id: 'deveco-code',
    displayName: 'DevEco Code',
    detect: { command: 'deveco', aliases: [], versionArgs: ['--version'] },
    launch: { command: 'deveco', args: ['acp'], env: {} },
    configurationLocations: [
      { platform: 'any', root: 'home', path: '.config/deveco/deveco.jsonc' },
      { platform: 'any', root: 'home', path: '.config/deveco/deveco.json' }
    ],
    // Generated deveco.json pins a single `kun` provider selected via
    // DEVECO_CONFIG (verified against @deveco/deveco-code 0.2.6).
    gateway: {
      protocol: 'openai-chat',
      env: { baseUrl: 'KUN_GATEWAY_BASE_URL', token: 'KUN_GATEWAY_TOKEN' },
      stripEnv: [
        ...(opencode.gateway?.stripEnv ?? []).filter((key) => key !== 'OPENCODE_CONFIG'),
        'DEVECO_CONFIG',
        'DEVECO_CONFIG_DIR',
        'DEVECO_CONFIG_CONTENT',
        'DEVECO_AUTH_CONTENT',
        'DEVECO_API_KEY'
      ]
    },
    setup: {
      install: [{ platform: 'any', command: 'npm install -g @deveco/deveco-code' }],
      login: {
        command: 'deveco',
        args: ['auth', 'login'],
        note: 'Sign in with a real-name verified Huawei Developer account to use built-in free models (no API key required)'
      },
      docsUrl: 'https://gitcode.com/openharmony-sig/deveco-code'
    }
  }
}

export const DEVECO_CODE_DEFINITION: HarnessDefinition = devEcoCodeDefinition(OPENCODE_DEFINITION)

/** DEVECO_CONFIG names a generated deveco.json with only the `kun` provider. */
function devEcoGatewayConfig(input: ProviderGatewayConfigInput): Record<string, string> | undefined {
  if (input.protocol !== 'openai-chat') return undefined
  return { DEVECO_CONFIG: input.writeConfigFile(join(input.dir, 'deveco.json'), opencodeConfig(input.baseUrl, input.model, input.tokenEnv)) }
}

export const DEVECO_CODE_MODULE: AgentProviderModule = {
  definition: DEVECO_CODE_DEFINITION,
  credentials: {
    requireEvidence: true,
    envKeys: ['DEVECO_AUTH_CONTENT', 'DEVECO_API_KEY'],
    evidenceEnvKeys: ['DEVECO_API_KEY'],
    pointerEnvKeys: ['DEVECO_CONFIG_DIR', 'DEVECO_CONFIG'],
    env: (base) => devEcoCredentialEnv(base),
    files: (env, home) => [join(xdgDataHome(env, home), DEVECO_APP, 'auth.json')],
    profileFiles: (env, home) => devEcoConfigFiles(env, home),
    configured: (context) => devEcoAuthConfigured(context.merged, context.native, context.files()),
    fingerprint: (env) => devEcoCredentialFingerprint(env),
    fingerprintOwnsCredentialFiles: true
  },
  update: { command: 'deveco', packageName: '@deveco/deveco-code' },
  gatewayConfig: devEcoGatewayConfig,
  acp: { isolationEnv: devEcoIsolationEnv, liveSteering: true },
  explainFailure: (message, _authRequired, context) =>
    /local credentials cannot be decrypted/i.test(message)
      ? {
          detail: 'DevEco Code cannot decrypt its saved local credentials. Run `deveco auth reset` and then `deveco auth login` in a terminal, then check again.',
          authRequired: true
        }
      : AGREEMENT_FAILURE.test(message)
        ? {
            detail: 'DevEco Code requires accepting updated service agreements before it can respond. Run `deveco` (or `deveco auth consent`) in a terminal to review and accept them, then retry.',
            authRequired: false
          }
        : explainOpenCodeServiceFailure({
            displayName: 'DevEco Code',
            command: 'deveco',
            apps: [DEVECO_APP],
            configFile: 'deveco.json',
            configEnv: 'DEVECO_CONFIG',
            dotDir: '.deveco'
          }, message, context)
}
