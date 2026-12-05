import { tmpdir } from 'node:os'
import semver from 'semver'
import type { ProviderQuotaEntry, ProviderQuotaMetric } from '../contracts/provider-quota.js'
import { spawnCaptured, type SpawnCaptured } from '../harness/harness-detector.js'
import { optionalRecord, stringValue } from './provider-subscription-quota-support.js'

export type AntigravityQuotaLaunch = {
  command?: string
  executableIdentity: string
  env: NodeJS.ProcessEnv
}

type CliQuota = Pick<ProviderQuotaEntry, 'status' | 'metrics' | 'message'>

// Before 1.1.11, print mode could send /usage to a model as ordinary text.
const MIN_READ_ONLY_USAGE_VERSION = '1.1.11'
const USAGE_SUBCOMMAND_VERSION = '1.5.22'
const MAX_METRICS = 24
const SIGN_IN_REQUIRED: CliQuota = { status: 'missing_credentials', metrics: [],
  message: 'Sign in with Google in the official Antigravity CLI, then refresh quota.' }

export async function readAntigravityCliQuota(
  launch: AntigravityQuotaLaunch,
  spawn: SpawnCaptured = spawnCaptured
): Promise<CliQuota> {
  if (!launch.command) return { status: 'unsupported', metrics: [], message: 'Install the official Antigravity CLI to read quota.' }
  const options = { cwd: tmpdir(), env: { ...launch.env, AGY_CLI_DISABLE_AUTO_UPDATE: 'true' } }
  const versionResult = await spawn(launch.command, ['--version'], { ...options, timeoutMs: 4_000 })
  if (versionResult.timedOut) return { status: 'error', metrics: [], message: 'Checking the Antigravity CLI version timed out.' }
  const version = versionResult.exitCode === 0 && semver.valid(versionResult.stdout.trim())
  if (!version || semver.lt(version, MIN_READ_ONLY_USAGE_VERSION)) {
    return { status: 'unsupported', metrics: [], message: 'Update the official Antigravity CLI to read quota.' }
  }
  const args = semver.gte(version, USAGE_SUBCOMMAND_VERSION)
    ? ['usage', '--json']
    : ['--output-format', 'json', '--print', '/usage']
  const loginPrompt = new AbortController()
  const result = await spawn(launch.command, args, { ...options, timeoutMs: 12_000, signal: loginPrompt.signal,
    // Older CLIs wait for login in print mode when the user is signed out.
    onStderr: (stderr) => { if (/authentication required/i.test(stderr)) loginPrompt.abort() }
  }).catch(() => undefined)
  if (loginPrompt.signal.aborted) return SIGN_IN_REQUIRED
  if (!result) return { status: 'error', metrics: [], message: 'The Antigravity CLI could not be started to read quota.' }
  if (result.timedOut) return { status: 'error', metrics: [], message: 'The Antigravity CLI quota request timed out.' }

  const report = parseReport(result.stdout)
  const failure = `${stringValue(report?.error)}\n${result.stderr}`
  if (result.exitCode !== 0 || report?.status === 'ERROR') {
    if (/verify your account/i.test(failure)) return { status: 'error', metrics: [], message: 'Verify your Google account in Antigravity, then refresh quota.' }
    if (/authentication required|not authenticated|sign[ -]?in|log[ -]?in/i.test(failure)) return SIGN_IN_REQUIRED
    return { status: 'error', metrics: [], message: 'The Antigravity CLI could not read quota. Check its connection and try again.' }
  }
  const metrics = parseAntigravityCliQuota(report)
  return metrics.length ? { status: 'available', metrics } : {
    status: 'error', metrics: [], message: 'The Antigravity CLI returned no usable quota windows.'
  }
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
  return label.length <= 120 && !/[\u0000-\u001f\u007f-\u009f]/u.test(label) ? label : ''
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
