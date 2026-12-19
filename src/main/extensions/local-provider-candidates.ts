import { lstat, open, readdir, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'
import type {
  LocalProviderExtensionCandidate,
  LocalProviderExtensionCandidateList
} from '../../shared/extension-ipc'

export const LOCAL_PROVIDERS_DIR_NAME = 'local-providers'
const EXTENSION_MANIFEST_FILE = 'kun-extension.json'
const MAX_CANDIDATES = 64
const MAX_MANIFEST_BYTES = 256 * 1024
const PUBLISHER_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/
const LOCAL_ID_PATTERN = /^[a-z][a-z0-9-]{0,63}$/
const RESERVED_PUBLISHERS = new Set(['builtin', 'kun', 'openai', 'system'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function readStringList(value: unknown, maxItems: number, maxLength: number): string[] {
  if (!Array.isArray(value)) return []
  const items: string[] = []
  for (const entry of value) {
    if (typeof entry !== 'string') continue
    const trimmed = entry.trim()
    if (!trimmed) continue
    items.push(trimmed.slice(0, maxLength))
    if (items.length >= maxItems) break
  }
  return items
}

async function readBoundedManifestText(filePath: string): Promise<string> {
  const details = await lstat(filePath)
  if (!details.isFile() || details.isSymbolicLink()) {
    throw new Error('kun-extension.json must be a regular file')
  }
  if (details.size > MAX_MANIFEST_BYTES) {
    throw new Error('kun-extension.json exceeds maximum size limit')
  }
  const handle = await open(filePath, 'r')
  try {
    const buffer = Buffer.alloc(details.size)
    const { bytesRead } = await handle.read(buffer, 0, details.size, 0)
    return buffer.subarray(0, bytesRead).toString('utf8')
  } finally {
    await handle.close()
  }
}

function summarizeManifestCandidate(input: {
  directoryPath: string
  directoryName: string
  raw: unknown
}): LocalProviderExtensionCandidate | null {
  const relativeDirectory = `${LOCAL_PROVIDERS_DIR_NAME}/${input.directoryName}`
  if (!isRecord(input.raw)) {
    return {
      path: input.directoryPath,
      relativeDirectory,
      directoryName: input.directoryName,
      displayName: input.directoryName,
      activationEvents: [],
      permissions: [],
      providerIds: [],
      modelCount: 0,
      valid: false,
      error: 'kun-extension.json must contain a JSON object'
    }
  }
  const contributes = isRecord(input.raw.contributes) ? input.raw.contributes : undefined
  const modelProviders = Array.isArray(contributes?.modelProviders) ? contributes.modelProviders : []
  if (modelProviders.length === 0) return null

  const publisher = typeof input.raw.publisher === 'string' ? input.raw.publisher.trim() : ''
  const name = typeof input.raw.name === 'string' ? input.raw.name.trim() : ''
  const version = typeof input.raw.version === 'string' ? input.raw.version.trim() : ''
  const main = typeof input.raw.main === 'string' ? input.raw.main.trim() : ''
  const displayName =
    (typeof input.raw.displayName === 'string' && input.raw.displayName.trim()) ||
    (isRecord(modelProviders[0]) && typeof modelProviders[0].displayName === 'string' && modelProviders[0].displayName.trim()) ||
    name ||
    input.directoryName
  const description = typeof input.raw.description === 'string' && input.raw.description.trim()
    ? input.raw.description.trim().slice(0, 512)
    : undefined
  const activationEvents = readStringList(input.raw.activationEvents, 32, 160)
  const permissions = readStringList(input.raw.permissions, 64, 160)
  const providerIds = modelProviders
    .map((item) => (isRecord(item) && typeof item.id === 'string' ? item.id.trim() : ''))
    .filter((id) => id.length > 0)
  const modelCount = modelProviders.reduce((sum, item) => {
    if (!isRecord(item) || !Array.isArray(item.models)) return sum
    return sum + item.models.length
  }, 0)

  const errors: string[] = []
  if (input.raw.manifestVersion !== 1) errors.push('manifestVersion must be 1')
  if (!PUBLISHER_PATTERN.test(publisher)) errors.push('invalid publisher')
  else if (RESERVED_PUBLISHERS.has(publisher)) errors.push(`reserved publisher: ${publisher}`)
  if (!LOCAL_ID_PATTERN.test(name)) errors.push('invalid name')
  if (!version) errors.push('missing version')
  if (!main) errors.push('missing main entrypoint')
  if (providerIds.length === 0) errors.push('missing modelProviders[].id')

  const extensionId = publisher && name ? `${publisher}.${name}` : undefined
  return {
    path: input.directoryPath,
    relativeDirectory,
    directoryName: input.directoryName,
    ...(extensionId ? { extensionId } : {}),
    displayName: displayName.slice(0, 128),
    ...(version ? { version: version.slice(0, 64) } : {}),
    ...(description ? { description } : {}),
    ...(main ? { main: main.slice(0, 160) } : {}),
    activationEvents,
    permissions,
    providerIds,
    modelCount,
    valid: errors.length === 0,
    ...(errors.length > 0 ? { error: errors.join('; ') } : {})
  }
}

/**
 * Lists direct child extension folders under `<workspaceRoot>/local-providers/`
 * that declare at least one `contributes.modelProviders` entry.
 * Read-only: never executes extension code or mutates registry state.
 */
export async function listLocalProviderExtensionCandidates(
  workspaceRoot: string
): Promise<LocalProviderExtensionCandidateList> {
  const rootDirectory = join(resolve(workspaceRoot), LOCAL_PROVIDERS_DIR_NAME)
  let entries: string[]
  try {
    const rootDetails = await lstat(rootDirectory)
    if (!rootDetails.isDirectory() || rootDetails.isSymbolicLink()) {
      return { rootDirectory, candidates: [] }
    }
    entries = (await readdir(rootDirectory)).sort((left, right) => left.localeCompare(right))
  } catch {
    return { rootDirectory, candidates: [] }
  }

  const candidates: LocalProviderExtensionCandidate[] = []
  for (const directoryName of entries) {
    if (candidates.length >= MAX_CANDIDATES) break
    if (!directoryName || directoryName.startsWith('.')) continue
    const directoryPath = join(rootDirectory, directoryName)
    let dirDetails
    try {
      dirDetails = await lstat(directoryPath)
    } catch {
      continue
    }
    if (!dirDetails.isDirectory() || dirDetails.isSymbolicLink()) continue

    const manifestPath = join(directoryPath, EXTENSION_MANIFEST_FILE)
    let text: string
    try {
      text = await readBoundedManifestText(manifestPath)
    } catch (error) {
      const code = isRecord(error) && typeof error.code === 'string' ? error.code : undefined
      if (code === 'ENOENT') continue
      candidates.push({
        path: directoryPath,
        relativeDirectory: `${LOCAL_PROVIDERS_DIR_NAME}/${directoryName}`,
        directoryName,
        displayName: directoryName,
        activationEvents: [],
        permissions: [],
        providerIds: [],
        modelCount: 0,
        valid: false,
        error: error instanceof Error ? error.message : String(error)
      })
      continue
    }

    try {
      const parsed: unknown = JSON.parse(text)
      const candidate = summarizeManifestCandidate({ directoryPath, directoryName, raw: parsed })
      if (candidate) candidates.push(candidate)
    } catch (error) {
      candidates.push({
        path: directoryPath,
        relativeDirectory: `${LOCAL_PROVIDERS_DIR_NAME}/${directoryName}`,
        directoryName,
        displayName: directoryName,
        activationEvents: [],
        permissions: [],
        providerIds: [],
        modelCount: 0,
        valid: false,
        error: error instanceof Error ? `Invalid JSON: ${error.message}` : 'Invalid JSON'
      })
    }
  }

  return { rootDirectory, candidates }
}

/**
 * Resolves `candidatePath` only when it is a real, non-symlink direct child
 * directory inside `<workspaceRoot>/local-providers/`. Prevents arbitrary path
 * opening or symlink escapes.
 */
export async function resolveSafeLocalProviderDirectory(
  workspaceRoot: string,
  candidatePath: string
): Promise<string | null> {
  const trimmed = candidatePath.trim()
  if (!trimmed || trimmed.length > 4096) return null
  const rootDirectory = join(resolve(workspaceRoot), LOCAL_PROVIDERS_DIR_NAME)
  try {
    const rootDetails = await lstat(rootDirectory)
    if (!rootDetails.isDirectory() || rootDetails.isSymbolicLink()) return null
    const canonicalRoot = await realpath(rootDirectory)
    const resolvedTarget = resolve(trimmed)
    const rel = relative(rootDirectory, resolvedTarget)
    if (!rel || rel.startsWith('..') || isAbsolute(rel) || rel.includes('/') || rel.includes('\\')) {
      return null
    }
    const targetDetails = await lstat(resolvedTarget)
    if (!targetDetails.isDirectory() || targetDetails.isSymbolicLink()) return null
    const canonicalTarget = await realpath(resolvedTarget)
    const canonicalRel = relative(canonicalRoot, canonicalTarget)
    if (!canonicalRel || canonicalRel.startsWith('..') || isAbsolute(canonicalRel) || canonicalRel.includes('/') || canonicalRel.includes('\\')) {
      return null
    }
    return canonicalTarget
  } catch {
    return null
  }
}
