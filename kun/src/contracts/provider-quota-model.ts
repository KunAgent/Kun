import type { ProviderQuotaEntry, ProviderQuotaMetric } from './provider-quota.js'

// Neither the browser session nor the machine-wide usage DB identifies the API key's account.
export function isOpenCodeGoQuota(entry: Pick<ProviderQuotaEntry, 'providerId' | 'presetId' | 'source'>): boolean {
  return (entry.presetId || entry.providerId).trim().toLowerCase() === 'opencode-go' ||
    /^OpenCode Go (?:subscription usage|local usage estimate)$/i.test(entry.source ?? '')
}

export function openCodeGoQuotaNote(zh: boolean): string {
  return zh ? '无法验证 OpenCode Go 浏览器登录或本机用量是否属于此账号，请在官网核对额度。'
    : 'Kun cannot verify that the OpenCode Go browser session or local usage belongs to this account. Check quota on the official site.'
}

export function unsupportedGoQuota(entry: Pick<ProviderQuotaEntry, 'providerId' | 'providerName' | 'accountId' | 'localCost'>): ProviderQuotaEntry {
  return {
    providerId: entry.providerId, providerName: entry.providerName, presetId: 'opencode-go',
    ...(entry.accountId ? { accountId: entry.accountId } : {}),
    ...(entry.localCost ? { localCost: entry.localCost } : {}),
    status: 'unsupported', metrics: [], dashboardUrl: 'https://opencode.ai', message: openCodeGoQuotaNote(false)
  }
}

const GROUPED_WINDOW_TITLE_RE = /^(?:weekly|5h|\d+\s*[mhdw]|five[-\s]?hour|seven[-\s]?day)\s+limit$/i

export function parseGroupedMetricLabel(
  label: string
): { groupTitle: string; windowTitle: string } | undefined {
  const separatorIndex = label.indexOf(' · ')
  if (separatorIndex <= 0) return undefined
  const groupTitle = label.slice(0, separatorIndex).trim()
  const windowTitle = label.slice(separatorIndex + 3).trim()
  if (!groupTitle || !GROUPED_WINDOW_TITLE_RE.test(windowTitle)) return undefined
  return { groupTitle, windowTitle }
}

function tokens(model: string): string[] {
  return (model.toLowerCase().split('/').at(-1) ?? '').split(/[^a-z\d]+/).filter(Boolean)
}

function matchesScope(model: string[], scope: string): boolean {
  const key = tokens(scope)
  // Match complete model tokens in order, not arbitrary substrings (e.g. Spark vs Sparkle).
  return key.length > 0 && model.some((_, index) => key.every((token, offset) => model[index + offset] === token))
}

// MiniMax reports both named models and the shared chat allowance in model_remains.
export function miniMaxWindowScope(metric: ProviderQuotaMetric): string | undefined {
  if (!/^(?:interval|weekly)-\d+$/.test(metric.id)) return undefined
  return /^(.*?)\s+(?:interval|weekly) quota$/i.exec(metric.label)?.[1].trim().toLowerCase()
}

/** Select model and shared windows without changing the cached provider snapshot. */
export function quotaMetricsForModel(entry: ProviderQuotaEntry, selectedModel: string): ProviderQuotaMetric[] {
  if (isOpenCodeGoQuota(entry)) return []
  const model = tokens(selectedModel)
  return entry.metrics.filter((metric) => {
    const group = parseGroupedMetricLabel(metric.label)
    if (group) {
      const scope = group.groupTitle.toLowerCase()
      if (scope === 'gemini models') return model.includes('gemini')
      if (scope === 'claude and gpt models') return model.includes('claude') || model.includes('gpt')
      return matchesScope(model, group.groupTitle.replace(/\s+models?$/i, ''))
    }
    if (/\bmodels?\s* · /i.test(metric.label)) return false
    if (metric.id === 'seven-day-oauth-apps') return false
    if (metric.id === 'seven-day-sonnet' || metric.id === 'seven-day-opus') {
      return model.includes(metric.id === 'seven-day-sonnet' ? 'sonnet' : 'opus')
    }
    if (metric.id.startsWith('model-')) return matchesScope(model, metric.id.slice(6)) || matchesScope(model, metric.label)
    if (/^bucket-\d+$/.test(metric.id)) return matchesScope(model, metric.label)
    // Codex reports Spark separately, not against the ordinary GPT rate_limit windows.
    if (metric.id === 'primary' || metric.id === 'secondary') return !model.includes('spark')
    if (/^additional-\d+-/.test(metric.id)) {
      const separator = metric.label.lastIndexOf(' - ')
      return separator > 0 && matchesScope(model, metric.label.slice(0, separator))
    }
    if (entry.presetId === 'claude-subscription' && /^limit-\d+$/.test(metric.id)) return matchesScope(model, metric.label)
    const scope = miniMaxWindowScope(metric)
    return scope === undefined || scope === 'general' || matchesScope(model, scope)
  })
}
