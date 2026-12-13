import { classifyModelFailure } from '../adapters/model/failure-reason.js'
import { redactSecretText } from '../config/secret-redaction.js'
import {
  WORKBENCH_SNOOZABLE_STATUSES,
  type WorkbenchLink,
  type WorkbenchWaitReason
} from '../contracts/workbench-links.js'
import type { WorkbenchBridge } from './bridge.js'
import { updateWorkbenchLink } from './link-store.js'
import { disconnectResumePatch } from './disconnect-recovery.js'

/** Hard upper bound on automatic usage/rate-limit resumes per task link. */
export const MAX_USAGE_LIMIT_AUTO_RESUMES = 3
const MIN_WAIT_MS = 30_000
const DEFAULT_RATE_WAIT_MS = 120_000
const DEFAULT_QUOTA_WAIT_MS = 15 * 60_000
const MAX_WAIT_MS = 6 * 60 * 60_000

export type UsageLimitWaitMatch = {
  reason: Extract<WorkbenchWaitReason, 'usage_limit' | 'rate_limit'>
  waitUntil: string
  waitMs: number
  detail: string
}

/** Deterministic idempotent turn key for an automatic or manual wait resume. */
export const workbenchResumeTurnKey = (linkId: string, attempt: number) =>
  `workbench-resume-${linkId}-${attempt}`

function parseHttpStatus(text: string): number | undefined {
  const match = /\bHTTP\s*(4\d{2}|5\d{2})\b/i.exec(text) ?? /\bstatus(?:\s*code)?\s*[:=]?\s*(4\d{2}|5\d{2})\b/i.exec(text)
  return match ? Number(match[1]) : undefined
}

function parseWaitDurationMs(text: string, nowMs: number): number | undefined {
  const iso = /\b(20\d{2}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2}))\b/.exec(text)
  if (iso) {
    const parsed = Date.parse(iso[1])
    if (Number.isFinite(parsed) && parsed > nowMs) return parsed - nowMs
  }
  const minutePhrase = /(?:resets?\s+in|try\s+again\s+in|retry\s+(?:in|after)|wait|冷却|重置|恢复).*?(?:about\s+)?(\d+(?:\.\d+)?)\s*(hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s|小时|分钟|秒)/i.exec(text)
  if (minutePhrase) {
    const amount = Number(minutePhrase[1])
    const unit = minutePhrase[2].toLowerCase()
    if (Number.isFinite(amount) && amount > 0) {
      if (unit.startsWith('h') || unit === '小时') return Math.round(amount * 3_600_000)
      if (unit.startsWith('m') || unit === '分钟') return Math.round(amount * 60_000)
      return Math.round(amount * 1_000)
    }
  }
  return undefined
}

/**
 * Classifies whether a failed turn error represents a temporary provider rate
 * limit or subscription usage-limit window that can safely wait and resume.
 * Permanent billing/credit/auth/request errors never enter wait mode.
 */
export function classifyRecoverableUsageLimit(
  errorText: string | undefined,
  terminalCode?: string,
  nowMs = Date.now()
): UsageLimitWaitMatch | null {
  const raw = (errorText ?? '').trim()
  const code = (terminalCode ?? '').trim()
  if (!raw && !code) return null
  const status = parseHttpStatus(raw)
  const classified = classifyModelFailure({ status, providerCode: code || undefined, body: raw, now: nowMs })
  if (classified.reason !== 'rate' && classified.reason !== 'quota') return null
  const reason: UsageLimitWaitMatch['reason'] = classified.reason === 'quota' ? 'usage_limit' : 'rate_limit'
  const parsedMs = parseWaitDurationMs(raw, nowMs)
  const rawWait = parsedMs ?? classified.retryAfterMs ?? (reason === 'usage_limit' ? DEFAULT_QUOTA_WAIT_MS : DEFAULT_RATE_WAIT_MS)
  const waitMs = Math.max(MIN_WAIT_MS, Math.min(MAX_WAIT_MS, rawWait))
  const waitUntil = new Date(nowMs + waitMs).toISOString()
  const clean = redactSecretText(raw || code).replace(/\s+/g, ' ').trim().slice(0, 320)
  return { reason, waitUntil, waitMs, detail: clean }
}

/**
 * Moves a failed Code/Work task into `waiting` when the failure is a bounded
 * recoverable rate/usage limit. Returns true when the link entered wait mode.
 */
export async function enterUsageLimitWait(
  bridge: WorkbenchBridge,
  link: WorkbenchLink,
  errorText: string | undefined,
  terminalCode?: string,
  nowMs = Date.now()
): Promise<boolean> {
  if (!['code_task', 'work_task'].includes(link.kind) || !link.threadId) return false
  if (link.cancelRequested || link.userTookOver) return false
  const retries = link.usageLimitRetries ?? 0
  if (retries >= MAX_USAGE_LIMIT_AUTO_RESUMES) return false
  const match = classifyRecoverableUsageLimit(errorText, terminalCode, nowMs)
  if (!match) return false
  await updateWorkbenchLink(bridge.store, link.roomId, link.id, (current) => {
    if (current.cancelRequested || current.userTookOver) return null
    return {
      status: 'waiting',
      waitReason: match.reason,
      waitUntil: match.waitUntil,
      waitDetail: match.detail,
      attention: undefined,
      reported: undefined,
      error: undefined,
      finishedAt: undefined
    }
  })
  bridge.reportPending.delete(link.id)
  const wakeMs = Date.parse(match.waitUntil)
  if (Number.isFinite(wakeMs)) {
    bridge.nextWakeAt = bridge.nextWakeAt === undefined ? wakeMs : Math.min(bridge.nextWakeAt, wakeMs)
  }
  return true
}

/** Transitions a waiting link back to `queued` with a fresh idempotent resume turn key. */
export function resumeWaitingLinkPatch(link: WorkbenchLink): Partial<WorkbenchLink> {
  const nextRetry = (link.usageLimitRetries ?? 0) + 1
  return {
    status: 'queued',
    turnId: undefined,
    ...(link.waitReason === 'disconnect' ? disconnectResumePatch(link) :
      { clientRequestId: workbenchResumeTurnKey(link.id, nextRetry), usageLimitRetries: nextRetry }),
    admissionAttempted: false,
    waitReason: undefined,
    waitUntil: undefined,
    waitDetail: undefined,
    snoozedUntil: undefined,
    error: undefined
  }
}

/**
 * Reconciles links waiting for quota or transport recovery and snoozed links
 * whose snooze timer has expired. Returns whether immediate work was triggered
 * plus the earliest future wake instant.
 */
export async function reconcileWaitingAndSnoozedLinks(
  bridge: WorkbenchBridge,
  nowMs = Date.now()
): Promise<{ active: boolean; nextWakeAt?: number }> {
  let active = false
  let nextWakeAt: number | undefined
  const trackWake = (iso?: string) => {
    if (!iso) return
    const ms = Date.parse(iso)
    if (!Number.isFinite(ms)) return
    nextWakeAt = nextWakeAt === undefined ? ms : Math.min(nextWakeAt, ms)
  }

  const waitingRows = await bridge.store.list<WorkbenchLink>('workbench_link', {
    status: 'waiting', limit: 200, order: 'asc'
  })
  for (const row of waitingRows) {
    const link = row.value
    if (link.cancelRequested || link.userTookOver) {
      await updateWorkbenchLink(bridge.store, link.roomId, link.id, (current) => current.status !== 'waiting' ? null : ({
        status: 'cancelled', waitReason: undefined, waitUntil: undefined, waitDetail: undefined, snoozedUntil: undefined
      }))
      active = true
      continue
    }
    if (!link.waitUntil) continue
    const wakeMs = Date.parse(link.waitUntil)
    if (Number.isFinite(wakeMs) && wakeMs <= nowMs) {
      await updateWorkbenchLink(bridge.store, link.roomId, link.id, (current) => {
        if (current.status !== 'waiting' || current.cancelRequested || current.userTookOver ||
          current.turnId !== link.turnId || current.waitUntil !== link.waitUntil) return null
        return resumeWaitingLinkPatch(current)
      })
      active = true
    } else {
      trackWake(link.waitUntil)
    }
  }

  const snoozableRows = await bridge.store.list<WorkbenchLink>('workbench_link', {
    status: [...WORKBENCH_SNOOZABLE_STATUSES], limit: 200, order: 'asc'
  })
  for (const row of snoozableRows) {
    const until = row.value.snoozedUntil
    if (!until) continue
    const ms = Date.parse(until)
    if (Number.isFinite(ms) && ms <= nowMs) {
      await updateWorkbenchLink(bridge.store, row.value.roomId, row.id, (current) =>
        current.snoozedUntil === until ? { snoozedUntil: undefined } : null
      )
      active = true
    } else {
      trackWake(until)
    }
  }

  return { active, nextWakeAt }
}

/** True when a link is currently snoozed and should stay out of active attention badges. */
export function isWorkbenchLinkSnoozed(link: Pick<WorkbenchLink, 'snoozedUntil'>, nowMs = Date.now()): boolean {
  if (!link.snoozedUntil) return false
  const ms = Date.parse(link.snoozedUntil)
  return Number.isFinite(ms) && ms > nowMs
}
