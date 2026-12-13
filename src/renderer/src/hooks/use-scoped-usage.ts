import { defaultDailyUsageRange } from './use-daily-usage'
import { useModelUsageState, type ModelUsageScope, type ModelUsageState } from './use-model-usage'

function tokensFor(state: ModelUsageState, day: string | null): number | undefined {
  const summary = state.usage
  return day ? summary?.days.find((bucket) => bucket.date === day)?.totalTokens : summary?.totals.totalTokens
}

/** Each model response includes a daily series, so no independent daily scan is needed. */
export function useScopedUsage(enabled: boolean, refreshKey: string, days: number, scope: ModelUsageScope, selectedDay: string | null) {
  const chartDays = Math.max(7, days)
  const today = defaultDailyUsageRange().to
  const activeDay = selectedDay ?? (days === 1 ? today : null)
  const all = useModelUsageState(enabled, refreshKey, chartDays, 'all')
  const side = useModelUsageState(enabled, refreshKey, chartDays, 'side')
  // Direct and side are disjoint. Only fetch the direct breakdown if requested.
  const primary = useModelUsageState(enabled && scope === 'primary', refreshKey, chartDays, 'primary')
  const trend = { all, side, primary }[scope]
  const detail = useModelUsageState(enabled && !!activeDay, refreshKey, 1, scope, activeDay)
  const ranking = activeDay ? detail : trend
  const tokens: Record<ModelUsageScope, number | undefined> = {
    all: tokensFor(all, activeDay),
    side: tokensFor(side, activeDay),
    primary: undefined
  }
  if (ranking.usage) tokens[scope] = ranking.usage.totals.totalTokens
  if (tokens.primary == null && tokens.all != null && tokens.side != null && tokens.all >= tokens.side) {
    tokens.primary = tokens.all - tokens.side
  }
  const tracked = [all, side, ...(scope === 'primary' ? [primary] : []), ...(activeDay ? [detail] : [])]
  const error = tracked.find((state) => state.error)
  const refreshedAt = tracked.map((state) => state.updatedAt).filter((time): time is string => !!time).sort()[0]
  return {
    today, activeDay, tokens, trend, ranking, refreshedAt, error,
    loading: tracked.some((state) => state.loading)
  }
}
