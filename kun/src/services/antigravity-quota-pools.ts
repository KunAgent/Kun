import type { ProviderQuotaMetric } from '../contracts/provider-quota.js'
import { clampPercentage, isoDateValue, numberValue, optionalRecord, stringValue } from './provider-subscription-quota-support.js'

type WindowDescriptor = {
  title: string
  windowSeconds?: number
  order: number
}

const FIVE_HOURS_SECONDS = 5 * 3_600
const ONE_WEEK_SECONDS = 7 * 24 * 3_600

function classifyGroupOrder(groupTitle: string, index: number): number {
  if (/\bgemini\b/i.test(groupTitle)) return 1
  if (/\b(?:claude|gpt|3p)\b/i.test(groupTitle)) return 2
  return 10 + index
}

function classifySummaryWindow(
  bucketId: string,
  rawWindow: string,
  displayName: string
): WindowDescriptor {
  if (
    /^(?:weekly|7d|1w)$/i.test(rawWindow) ||
    /-weekly$/i.test(bucketId) ||
    /\bweekly\b/i.test(displayName)
  ) {
    return { title: 'Weekly limit', windowSeconds: ONE_WEEK_SECONDS, order: 1 }
  }
  if (
    /^5h$/i.test(rawWindow) ||
    /-5h$/i.test(bucketId) ||
    /\b(?:5\s*h|five[\s-]*hour)\b/i.test(displayName)
  ) {
    return { title: '5h limit', windowSeconds: FIVE_HOURS_SECONDS, order: 2 }
  }
  const hourMatch = rawWindow.match(/^(\d+)\s*h$/i)
  if (hourMatch) {
    const hours = Number(hourMatch[1])
    return { title: `${hours}h limit`, windowSeconds: hours * 3_600, order: 3 }
  }
  const dayMatch = rawWindow.match(/^(\d+)\s*d$/i)
  if (dayMatch) {
    const days = Number(dayMatch[1])
    return {
      title: days === 7 ? 'Weekly limit' : `${days}d limit`,
      windowSeconds: days * 86_400,
      order: days === 7 ? 1 : 4
    }
  }
  const cleaned = displayName.replace(/\bremaining\b/gi, '').replace(/\s+/g, ' ').trim()
  return { title: cleaned || rawWindow || 'Limit', order: 5 }
}

/**
 * Converts grouped Google quota summaries into weekly and five-hour window metrics.
 */
export function parseAntigravityQuotaSummary(payload: unknown): ProviderQuotaMetric[] {
  const root = optionalRecord(payload)
  if (!root) return []
  const summaryRecord = optionalRecord(root.quotaSummary)
  const rawGroups = Array.isArray(summaryRecord?.groups)
    ? summaryRecord.groups
    : Array.isArray(root.groups)
      ? root.groups
      : []
  if (rawGroups.length === 0) return []

  const parsedGroups: Array<{
    order: number
    metrics: ProviderQuotaMetric[]
  }> = []

  rawGroups.forEach((groupValue, groupIndex) => {
    const group = optionalRecord(groupValue)
    if (!group) return
    const groupTitle = stringValue(group.displayName) || `Group ${groupIndex + 1}`
    const groupSlug = groupTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || `group-${groupIndex + 1}`
    const rawBuckets = Array.isArray(group.buckets) ? group.buckets : []
    const bucketEntries: Array<{ order: number; metric: ProviderQuotaMetric }> = []

    rawBuckets.forEach((bucketValue, bucketIndex) => {
      const bucket = optionalRecord(bucketValue)
      if (!bucket || bucket.isDisabled === true) return
      const remainingFraction = numberValue(bucket.remainingFraction)
      if (remainingFraction === undefined) return
      const bucketId = stringValue(bucket.bucketId) || `${groupSlug}-${bucketIndex}`
      const rawWindow = stringValue(bucket.refreshWindowLabel) || stringValue(bucket.window)
      const displayName = stringValue(bucket.displayName)
      const windowDesc = classifySummaryWindow(bucketId, rawWindow, displayName)
      const remainingPercent = clampPercentage(remainingFraction * 100)
      const usedPercent = Math.round((100 - remainingPercent) * 100) / 100
      const hasActiveWindow = remainingFraction < 1 || Boolean(stringValue(bucket.description))
      const resetsAt = hasActiveWindow ? isoDateValue(bucket.resetTime) : undefined

      bucketEntries.push({
        order: windowDesc.order,
        metric: {
          id: bucketId,
          label: `${groupTitle} · ${windowDesc.title}`,
          unit: 'percent',
          usedPercent,
          ...(windowDesc.windowSeconds !== undefined ? { windowSeconds: windowDesc.windowSeconds } : {}),
          ...(resetsAt ? { resetsAt } : {})
        }
      })
    })

    if (bucketEntries.length > 0) {
      bucketEntries.sort((left, right) => left.order - right.order)
      parsedGroups.push({
        order: classifyGroupOrder(groupTitle, groupIndex),
        metrics: bucketEntries.map((entry) => entry.metric)
      })
    }
  })

  return parsedGroups
    .sort((left, right) => left.order - right.order)
    .flatMap((group) => group.metrics)
}
