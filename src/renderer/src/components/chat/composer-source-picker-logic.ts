import { isolateSource, sourceRevision } from './composer-handoff'
import type { ComposerSource } from './composer-source-types'

export function sourceMatches(sources: readonly ComposerSource[], query: string) {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  return sources.flatMap((source) => {
    const kind = source.billing === 'subscription' ? '订阅' : source.billing === 'other' ? '其他' : 'API'
    const label = `${source.label} ${source.agentLabel} ${kind} ${source.billing}`.toLowerCase()
    const modelWords = words.filter((word) => !label.includes(word))
    const hits = modelWords.length ? source.models.filter((model) =>
      modelWords.every((word) => model.toLowerCase().includes(word))) : undefined
    if (hits?.length === 0) return []
    return [{ source, match: hits?.length === 1 ? hits[0] : undefined }]
  })
}

export function sourceChange(current: ComposerSource | undefined, model: string, source: ComposerSource, match?: string) {
  const next = match ?? (source.models.includes(model) ? model : source.models[0])
  const agent = current?.harnessId !== source.harnessId
  const paid = current?.billing !== 'api' && source.billing === 'api'
  const isolated = isolateSource(current, source)
  const changed = !current || sourceRevision(current) !== sourceRevision(source)
  return { next, agent, paid, isolated, confirm: changed || isolated || paid || (source.harnessId === 'kun' && next !== model) }
}
