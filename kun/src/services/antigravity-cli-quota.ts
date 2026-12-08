import { tmpdir } from 'node:os'
import semver from 'semver'
import type { ProviderQuotaEntry, ProviderQuotaMetric } from '../contracts/provider-quota.js'
import { spawnCaptured, type SpawnCaptured } from '../harness/harness-detector.js'
import { optionalRecord, stringValue } from './provider-subscription-quota-support.js'

export type AntigravityQuotaLaunch = {
  command?: string
  executableIdentity: string
  env: NodeJS.ProcessEnv
  /** Set when desktop proxy rules fail closed (e.g. SOCKS-only or split PAC rules). */
  networkError?: string
}

type CliQuota = Pick<ProviderQuotaEntry, 'status' | 'metrics' | 'message'>

// Before 1.1.11, print mode could send /usage to a model as ordinary text.
const MIN_READ_ONLY_USAGE_VERSION = '1.1.11'
const USAGE_SUBCOMMAND_VERSION = '1.5.22'
// Exceeds the 5s Windows owned-launcher readiness window and covers cold antivirus scans.
export const ANTIGRAVITY_VERSION_TIMEOUT_MS = 10_000
// agy spawns and tears down an embedded language server for every CLI invocation
// (7-13s healthy baseline, slower on Windows cold starts and proxied networks).
export const ANTIGRAVITY_QUOTA_TIMEOUT_MS = 45_000
// After flushing a complete JSON report, give agy a short window to exit cleanly
// before reclaiming lingering language-server / Windows Job descendants.
export const ANTIGRAVITY_COMPLETE_EXIT_GRACE_MS = 1_500
const MAX_METRICS = 24
const SIGN_IN_REQUIRED: CliQuota = { status: 'missing_credentials', metrics: [],
  message: 'Sign in with Google in the official Antigravity CLI, then refresh quota.' }
const VERIFY_ACCOUNT: CliQuota = { status: 'error', metrics: [],
  message: 'Verify your Google account in Antigravity, then refresh quota.' }
const INTERACTIVE_LOGIN_PATTERN = /\b(?:authentication required|not authenticated)\b/i
const TIMEOUT_AUTH_PATTERN = /\b(?:authentication required|not authenticated|unauthenticated|invalid_grant|(?:please|must|need to)\s+(?:sign|log)[ -]?in|(?:sign|log)[ -]?in\s+required)\b/i
const FAILURE_AUTH_PATTERN = /\b(?:authentication required|not authenticated|unauthenticated|invalid_grant|sign[ -]?in|log[ -]?in)\b/i
const PROXY_ERROR_PATTERN = /\b(?:proxyconnect|407 proxy|proxy authentication required|bad proxy|invalid proxy|proxy (?:error|refused|timeout|timed out|failed|unreachable))\b/i
const TLS_ERROR_PATTERN = /\b(?:x509:|tls handshake|ssl certificate|certificate (?:signed by unknown authority|verify failed|has expired|is not valid)|unable to verify the first certificate|self[- ]signed certificate)\b/i
const NETWORK_ERROR_PATTERN = /\b(?:econnrefused|econnreset|etimedout|enetunreach|ehostunreach|enotfound|no such host|dial tcp|connectex|connection refused|connection reset|context deadline exceeded|i\/o timeout)\b/i
const LAUNCHER_TIMEOUT_PATTERN = /windows owned launcher timed out|owned process guard did not become ready/i
const RATE_LIMIT_PATTERN = /\b(?:429|too many requests|rate[- ]?limit(?:ed| exceeded)?|resource[_ ]exhausted)\b/i
const ACTIVE_PROXY_ENV_KEYS = new Set(['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'GRPC_PROXY_EXP', 'GRPC_PROXY'])

export async function readAntigravityCliQuota(
  launch: AntigravityQuotaLaunch,
  spawn: SpawnCaptured = spawnCaptured
): Promise<CliQuota> {
  if (launch.networkError) return { status: 'error', metrics: [], message: launch.networkError }
  if (!launch.command) return { status: 'unsupported', metrics: [], message: 'Install the official Antigravity CLI to read quota.' }
  const options = { cwd: tmpdir(), env: { ...launch.env, AGY_CLI_DISABLE_AUTO_UPDATE: 'true' } }
  const versionSeconds = Math.round(ANTIGRAVITY_VERSION_TIMEOUT_MS / 1_000)
  const versionResult = await spawn(launch.command, ['--version'], {
    ...options, timeoutMs: ANTIGRAVITY_VERSION_TIMEOUT_MS
  }).catch(() => undefined)
  if (!versionResult) {
    return { status: 'error', metrics: [], message: 'The Antigravity CLI could not be started to check its version.' }
  }
  if (versionResult.timedOut) {
    return { status: 'error', metrics: [],
      message: `Checking the Antigravity CLI version timed out after ${versionSeconds}s. The CLI may still be cold-starting or blocked by security software; retry in a moment.` }
  }
  if (versionResult.exitCode === null) {
    return LAUNCHER_TIMEOUT_PATTERN.test(versionResult.stderr)
      ? { status: 'error', metrics: [], message: 'The Antigravity CLI process did not finish starting while checking its version (cold start or launcher timeout). Retry in a moment.' }
      : { status: 'error', metrics: [], message: 'The Antigravity CLI could not be started to check its version.' }
  }
  const version = versionResult.exitCode === 0 && semver.valid(versionResult.stdout.trim())
  if (!version || semver.lt(version, MIN_READ_ONLY_USAGE_VERSION)) {
    return { status: 'unsupported', metrics: [], message: 'Update the official Antigravity CLI to read quota.' }
  }
  const args = semver.gte(version, USAGE_SUBCOMMAND_VERSION)
    ? ['usage', '--json']
    : ['--output-format', 'json', '--print', '/usage']
  const stop = new AbortController()
  let stopReason: 'login' | 'complete' | undefined
  let earlyMetrics: ProviderQuotaMetric[] | undefined
  let exitGraceTimer: ReturnType<typeof setTimeout> | undefined
  const clearExitGrace = (): void => {
    if (!exitGraceTimer) return
    clearTimeout(exitGraceTimer)
    exitGraceTimer = undefined
  }
  let result: Awaited<ReturnType<SpawnCaptured>> | undefined
  try {
    result = await spawn(launch.command, args, {
      ...options,
      timeoutMs: ANTIGRAVITY_QUOTA_TIMEOUT_MS,
      signal: stop.signal,
      onStdout: (stdout) => {
        if (earlyMetrics || !stdout.trimEnd().endsWith('}')) return
        const parsed = parseAntigravityCliQuota(parseReport(stdout))
        if (!parsed.length) return
        earlyMetrics = parsed
        exitGraceTimer = setTimeout(() => {
          if (stop.signal.aborted) return
          stopReason = 'complete'
          stop.abort()
        }, ANTIGRAVITY_COMPLETE_EXIT_GRACE_MS)
        exitGraceTimer.unref?.()
      },
      // Older CLIs wait for login in print mode when the user is signed out.
      onStderr: (stderr) => {
        if (stop.signal.aborted || !INTERACTIVE_LOGIN_PATTERN.test(stderr)) return
        clearExitGrace()
        stopReason = 'login'
        stop.abort()
      }
    }).catch(() => undefined)
  } finally {
    clearExitGrace()
  }
  if (stopReason === 'login') return SIGN_IN_REQUIRED
  if (stopReason === 'complete' && earlyMetrics?.length) return { status: 'available', metrics: earlyMetrics }
  if (!result) return { status: 'error', metrics: [], message: 'The Antigravity CLI could not be started to read quota.' }

  const report = parseReport(result.stdout)
  const metrics = parseAntigravityCliQuota(report)
  const failure = `${stringValue(report?.error)}\n${result.stderr}`
  if (result.timedOut) {
    // A complete quota report printed before agy finished shutting down still counts.
    if (metrics.length) return { status: 'available', metrics }
    return diagnoseTimeout(launch.env, failure)
  }
  if (result.exitCode !== 0 || report?.status === 'ERROR') {
    return diagnoseFailure(failure)
  }
  return metrics.length ? { status: 'available', metrics } : {
    status: 'error', metrics: [], message: 'The Antigravity CLI returned no usable quota windows.'
  }
}

function hasActiveProxyEnv(env: NodeJS.ProcessEnv): boolean {
  return Object.entries(env).some(([key, value]) =>
    ACTIVE_PROXY_ENV_KEYS.has(key.toUpperCase()) && Boolean(value?.trim())
  )
}

function diagnoseTimeout(env: NodeJS.ProcessEnv, failure: string): CliQuota {
  if (/verify your account/i.test(failure)) return VERIFY_ACCOUNT
  if (TIMEOUT_AUTH_PATTERN.test(failure)) return SIGN_IN_REQUIRED
  const seconds = Math.round(ANTIGRAVITY_QUOTA_TIMEOUT_MS / 1_000)
  const proxyConfigured = hasActiveProxyEnv(env)
  if (PROXY_ERROR_PATTERN.test(failure)) {
    return { status: 'error', metrics: [],
      message: `The Antigravity CLI quota request timed out after ${seconds}s while connecting through the proxy. Verify your proxy is running and retry.` }
  }
  if (TLS_ERROR_PATTERN.test(failure)) {
    return { status: 'error', metrics: [],
      message: `The Antigravity CLI quota request timed out after ${seconds}s due to a TLS/certificate error. Check your proxy or CA certificate settings and retry.` }
  }
  if (LAUNCHER_TIMEOUT_PATTERN.test(failure)) {
    return { status: 'error', metrics: [],
      message: `The Antigravity CLI quota request timed out after ${seconds}s while starting the CLI process (cold start or launcher timeout). Retry once the system is idle.` }
  }
  if (NETWORK_ERROR_PATTERN.test(failure)) {
    return { status: 'error', metrics: [],
      message: proxyConfigured
        ? `The Antigravity CLI quota request timed out after ${seconds}s while reaching Google services (proxy configured). Check that your proxy forwards Google traffic and retry.`
        : `The Antigravity CLI quota request timed out after ${seconds}s while reaching Google services (no proxy detected in CLI environment). Check your network or system/environment proxy settings and retry.` }
  }
  return { status: 'error', metrics: [],
    message: proxyConfigured
      ? `The Antigravity CLI quota request timed out after ${seconds}s (proxy configured). The CLI language server may still be cold-starting, or the proxy may not be forwarding Google requests. Retry or run \`agy usage\` in a terminal.`
      : `The Antigravity CLI quota request timed out after ${seconds}s (no proxy detected in CLI environment). This can happen during CLI cold start or when a system/environment proxy is required to reach Google services. Retry or verify your proxy settings.` }
}

function diagnoseFailure(failure: string): CliQuota {
  if (/verify your account/i.test(failure)) return VERIFY_ACCOUNT
  if (FAILURE_AUTH_PATTERN.test(failure)) return SIGN_IN_REQUIRED
  if (LAUNCHER_TIMEOUT_PATTERN.test(failure)) {
    return { status: 'error', metrics: [],
      message: 'The Antigravity CLI process did not finish starting (cold start or launcher timeout). Retry once the system is idle.' }
  }
  if (PROXY_ERROR_PATTERN.test(failure)) {
    return { status: 'error', metrics: [],
      message: 'The Antigravity CLI could not read quota because the proxy connection failed. Check your proxy configuration and try again.' }
  }
  if (TLS_ERROR_PATTERN.test(failure)) {
    return { status: 'error', metrics: [],
      message: 'The Antigravity CLI could not read quota due to a TLS/certificate error. Check your proxy or CA certificate settings and try again.' }
  }
  if (NETWORK_ERROR_PATTERN.test(failure)) {
    return { status: 'error', metrics: [],
      message: 'The Antigravity CLI could not reach Google services to read quota. Check your network or proxy settings and try again.' }
  }
  if (RATE_LIMIT_PATTERN.test(failure)) {
    return { status: 'error', metrics: [],
      message: 'The Antigravity CLI quota request was rate-limited. Wait a moment and try again.' }
  }
  return { status: 'error', metrics: [], message: 'The Antigravity CLI could not read quota. Check its connection and try again.' }
}

function parseReport(stdout: string) {
  try { return optionalRecord(JSON.parse(stdout)) } catch { return undefined }
}

export function parseAntigravityCliQuota(payload: unknown): ProviderQuotaMetric[] {
  const report = optionalRecord(payload)
  const command = optionalRecord(report?.command)
  if (report?.status !== 'SUCCESS' || report.num_turns !== 0 || command?.name !== 'usage') return []
  const groups = optionalRecord(command.data)?.groups
  if (!Array.isArray(groups)) return []

  const metrics: ProviderQuotaMetric[] = []
  for (const [groupIndex, value] of groups.entries()) {
    const group = optionalRecord(value)
    const name = quotaLabel(group?.name)
    if (!name || !Array.isArray(group?.buckets)) continue
    for (const [bucketIndex, value] of group.buckets.entries()) {
      const bucket = optionalRecord(value)
      const fraction = bucket?.remaining_fraction
      if (!bucket || bucket.disabled || typeof fraction !== 'number' || !Number.isFinite(fraction) || fraction < 0 || fraction > 1) continue
      const period = quotaLabel(bucket.window) || quotaLabel(bucket.name)
      if (!period) continue
      const { title, windowSeconds } = quotaPeriod(period)
      const reportedId = quotaLabel(bucket.id)
      const id = reportedId && !metrics.some((metric) => metric.id === `agy:${reportedId}`)
        ? `agy:${reportedId}` : `agy-window:${groupIndex}:${bucketIndex}`
      const reset = Date.parse(stringValue(bucket.reset_time))
      metrics.push({ id, label: `${name} \u00b7 ${title}`, unit: 'percent',
        usedPercent: Math.round((1 - fraction) * 10_000) / 100,
        ...(windowSeconds ? { windowSeconds } : {}),
        ...(reset > 0 ? { resetsAt: new Date(reset).toISOString() } : {}) })
      if (metrics.length === MAX_METRICS) return metrics
    }
  }
  return metrics
}

function quotaLabel(value: unknown): string {
  const label = stringValue(value)
  return label.length <= 120 && !/\p{Cc}/u.test(label) ? label : ''
}

function quotaPeriod(value: string): { title: string; windowSeconds?: number } {
  const period = value.toLowerCase()
  if (/^(?:weekly|7d|1w)$/.test(period)) return { title: 'Weekly limit', windowSeconds: 604_800 }
  const match = /^(\d{1,6})\s*([mhdw])$/.exec(period === 'hourly' ? '1h' : period === 'daily' ? '1d' : period)
  if (!match) return { title: value }
  const count = Number(match[1])
  const unit = match[2] as 'm' | 'h' | 'd' | 'w'
  const seconds = count * { m: 60, h: 3_600, d: 86_400, w: 604_800 }[unit]
  return seconds > 0 && seconds <= 400 * 86_400
    ? { title: `${count}${unit} limit`, windowSeconds: seconds }
    : { title: value }
}
