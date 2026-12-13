/**
 * Antigravity readiness: `agy models` lists the signed-in account's models
 * without sending a prompt. agy 1.3 starts a language server (~4 s), fetches
 * the catalog, then waits for that server's shutdown (up to ~5 s more), so a
 * healthy run takes 7-13 s and more on a busy machine. The list comes from
 * stdout lines `<id>\t<display name>`.
 */
import { tmpdir } from 'node:os'
import { ANTIGRAVITY_CLI_EFFORTS } from '@kun/provider-catalog'
import type { HarnessTestHandshake } from '../contracts/harness-test.js'
import type { HarnessModelCatalog, HarnessModelInfo } from '../contracts/harness-models.js'
import { redactApprovalSensitiveText } from '../domain/approval.js'
import { spawnCaptured, type SpawnCaptured } from './harness-detector.js'

export const AGY_MODELS_TIMEOUT_MS = 30_000
// Once model rows have arrived and stdout goes quiet, stop waiting on lingering
// language-server shutdown or Windows Job descendants.
export const AGY_MODELS_IDLE_GRACE_MS = 1_500
const MODEL_ID = /^[a-z][a-z0-9]*(?:[-.][a-z0-9]+)+$/i

/** Model ids from `agy models`; the first column when the output is tabular. */
export function agyModelIds(stdout: string): string[] {
  const rows = stdout.split('\n').map((line) => line.split('\t')[0]!.trim()).filter((id) => MODEL_ID.test(id))
  if (rows.length) return [...new Set(rows)]
  return [...new Set(stdout.match(/\b[a-z][a-z0-9]*(?:[-.][a-z0-9]+)+\b/gi) ?? [])]
}

const EFFORT_SUFFIX = /-(low|medium|high|xhigh)$/i

/**
 * agy lists one row per model and effort (`gemini-3.8-flash-high`). The
 * runtime strips that suffix and passes the effort separately
 * (normalizeAntigravityModel / normalizeAntigravityEffort), so the catalog
 * holds base models with their effort levels; models without a suffix take
 * no effort (agy rejects one for Claude).
 */
export function agyModelCatalog(stdout: string): HarnessModelCatalog {
  const info = new Map<string, HarnessModelInfo & { reasoningEfforts: string[] }>()
  for (const line of stdout.split('\n')) {
    const [rawId, rawName] = line.split('\t')
    const id = rawId?.trim() ?? ''
    if (!MODEL_ID.test(id)) continue
    const effort = id.match(EFFORT_SUFFIX)?.[1]?.toLowerCase()
    const base = effort ? id.slice(0, -effort.length - 1) : id
    const name = rawName?.trim()
    const displayName = effort && name ? name.replace(new RegExp(`\\s*\\(${effort}\\)$`, 'i'), '') : name
    const entry = info.get(base) ?? { id: base, ...(displayName ? { displayName } : {}), reasoningEfforts: [] }
    if (effort && !entry.reasoningEfforts.includes(effort)) entry.reasoningEfforts.push(effort)
    info.set(base, entry)
  }
  const modelInfo = [...info.values()].map((entry) => ({ ...entry,
    reasoningEfforts: ANTIGRAVITY_CLI_EFFORTS.filter((effort) => entry.reasoningEfforts.includes(effort)) }))
  return { models: modelInfo.map((entry) => entry.id), modelInfo }
}

type Result = Awaited<ReturnType<SpawnCaptured>>

/** Run `agy models` from a writable temp cwd without auto-update and settle after stdout goes quiet. */
export async function runAgyModelsProbe(
  command: string,
  options: {
    timeoutMs?: number
    signal?: AbortSignal
    env?: Record<string, string | undefined>
    spawn?: SpawnCaptured
    idleGraceMs?: number
  } = {}
): Promise<Result> {
  const stop = new AbortController()
  const signal = options.signal ? AbortSignal.any([options.signal, stop.signal]) : stop.signal
  const idleGraceMs = options.idleGraceMs ?? AGY_MODELS_IDLE_GRACE_MS
  let settledEarly = false
  let lastStdout = ''
  let lastStderr = ''
  let idleTimer: ReturnType<typeof setTimeout> | undefined
  const clearIdle = (): void => {
    if (!idleTimer) return
    clearTimeout(idleTimer)
    idleTimer = undefined
  }
  try {
    const result = await (options.spawn ?? spawnCaptured)(command, ['models'], {
      cwd: tmpdir(),
      timeoutMs: options.timeoutMs ?? AGY_MODELS_TIMEOUT_MS,
      signal,
      env: { ...options.env, AGY_CLI_DISABLE_AUTO_UPDATE: 'true' },
      onStdout: (stdout) => {
        lastStdout = stdout
        if (options.signal?.aborted || stop.signal.aborted) return
        if (agyModelIds(stdout).length === 0) return
        clearIdle()
        idleTimer = setTimeout(() => {
          if (options.signal?.aborted || stop.signal.aborted) return
          settledEarly = true
          stop.abort()
        }, idleGraceMs)
        idleTimer.unref?.()
      },
      onStderr: (stderr) => { lastStderr = stderr }
    })
    return settledEarly ? { stdout: lastStdout || result.stdout, stderr: lastStderr || result.stderr, exitCode: 0, timedOut: false } : result
  } catch (error) {
    if (settledEarly && !options.signal?.aborted) {
      return { stdout: lastStdout, stderr: lastStderr, exitCode: 0, timedOut: false }
    }
    throw error
  } finally {
    clearIdle()
  }
}

export function agyModelsHandshake(result: Result, timeoutMs = AGY_MODELS_TIMEOUT_MS):
  Omit<HarnessTestHandshake, 'durationMs'> & { catalog?: HarnessModelCatalog } {
  const tabular = agyModelCatalog(result.stdout)
  // Base ids for the catalog; the raw per-effort ids stay valid for a model
  // saved before (the runtime strips the suffix).
  const models = [...new Set([...tabular.models, ...agyModelIds(result.stdout)])]
  // A complete list printed before agy finished its own shutdown still counts.
  const ok = models.length > 0 && (result.exitCode === 0 || result.timedOut)
  const stderr = redactApprovalSensitiveText(result.stderr).replace(/\s+/g, ' ').trim().slice(-240)
  const detail = ok ? 'Local agy models check; no model prompt sent'
    : result.timedOut
      ? `agy models did not finish within ${Math.round(timeoutMs / 1000)}s. Run \`agy models\` in a terminal: it should list your models; if it waits, check sign-in and network or proxy access.`
      : result.exitCode !== 0
        ? `agy models exited with code ${result.exitCode ?? 'unknown'}${stderr ? `: ${stderr}` : ''}`
        : 'agy models listed no models. Sign in with agy (or check your plan), then check again.'
  return { ok, supported: true, models, protocol: 'antigravity-models', detail, ...(ok && tabular.models.length ? { catalog: tabular } : {}) }
}
