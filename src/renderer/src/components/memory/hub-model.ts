import { buildMemoryMarkdownExport } from '@shared/memory-import-export'
import { inferSingleFact } from '../../../../../kun/src/contracts/memory-patterns'
import type { CoreMemoryRecordJson as Memory } from '../../agent/kun-contract'

export type HubScope = { scope: Memory['scope']; path: string }
export type HubView = 'search' | 'links' | 'decisions' | 'followUp' | 'lessons' | 'health' | 'vault'
export type HubIssue = 'duplicate' | 'conflict' | 'noEvidence' | 'aging' | 'failed' | 'missingLink'
export const scopeId = ({ scope, path }: HubScope) => JSON.stringify([scope, path])
export const personal: HubScope = { scope: 'user', path: '' }
export type HubDates = { from: string; to: string }
export function withinDates(value: string, { from, to }: HubDates) {
  if (!from && !to) return true
  const dayOnly = /^\d{4}-\d{2}-\d{2}$/u.test(value)
  const date = new Date(dayOnly ? `${value}T12:00:00` : value)
  if (!Number.isFinite(date.getTime())) return false
  const pad = (n: number) => String(n).padStart(2, '0')
  const local = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
  return (!dayOnly || local === value) && (!from || from <= local) && (!to || local <= to)
}
export function memoryScope(record: Memory): HubScope {
  const { scope } = record
  return { scope, path: scope === 'user' ? '' : (scope === 'project' && record.project) || record.workspace || '' }
}
export function hubScopes(records: Memory[], workspace: string) {
  const scopes = new Map([[scopeId(personal), personal]])
  if (workspace) {
    const local = { scope: 'workspace', path: workspace } as const
    scopes.set(scopeId(local), local)
  }
  for (const record of records) {
    if (record.deletedAt || 'agentContext' in record) continue
    const target = memoryScope(record)
    if (target.path) scopes.set(scopeId(target), target)
  }
  return scopes
}

function eligible(record: Memory, now: number) {
  return !record.disabledAt && !record.supersededAt && !record.timelineUnresolved && !record.timelineBodyUnavailable &&
    (!record.validFrom || Date.parse(record.validFrom) <= now) &&
    [record.expiresAt, record.validTo].every(end => !end || now < Date.parse(end)) &&
    (record.timelineFrom === undefined || record.timelineFrom <= now) && (record.timelineUntil === undefined || now < record.timelineUntil)
}

export function isFollowUp(record: Memory) {
  return record.tags?.some(tag => /^(?:follow-up|pending|todo|待办|待跟进)$/iu.test(tag)) === true
}
export function isLesson(record: Memory) {
  return record.type === 'insight' || record.tags?.includes('playbook') ||
    record.sources?.some(source => source.trust === 'observed' && ['succeeded', 'failed'].includes(source.outcome ?? ''))
}
export function entityKeys(record: Memory) {
  const keys = new Set<string>()
  for (const tag of record.tags ?? []) {
    const match = /^(person|event|project|人物|事件|项目)[:：]\s*(.{1,80})$/iu.exec(tag.trim())
    if (match) {
      const kind = ({ 人物: 'person', 事件: 'event', 项目: 'project' } as Record<string, string>)[match[1]] ?? match[1].toLowerCase()
      keys.add(`${kind}:${match[2].trim()}`)
    }
  }
  for (const [, person] of record.content.slice(0, 4096).matchAll(/(?:^|\s)@([\p{L}\p{N}_.-]{1,40})/gu)) {
    if (keys.size === 32) break
    keys.add(`person:${person}`)
  }
  return [...keys]
}

const normalize = (s: string) => s.normalize('NFKC').toLowerCase().trim().replace(/\s+/gu, ' ')
export function matchesMemory(record: Memory, query: string) {
  const needle = normalize(query)
  return !needle || [record.content, ...record.tags ?? [], ...record.sources?.flatMap(s => [s.excerpt, s.locator]) ?? []]
    .some(text => text && normalize(text).includes(needle))
}

/** Build a transient index, never shared between projects or saved to storage. */
export function indexMemories(records: Memory[], scope: HubScope, now: number) {
  const scoped = records.filter(r => !('agentContext' in r) && !r.deletedAt && r.authority !== 'directive' &&
    scopeId(memoryScope(r)) === scopeId(scope))
  const retired = new Set(scoped.filter(r => eligible(r, now)).flatMap(r => r.supersedes ? [r.supersedes] : []))
  const active = scoped.filter(r => !retired.has(r.id) && eligible(r, now))
    .sort((a, b) => Date.parse(b.observedAt ?? b.updatedAt) - Date.parse(a.observedAt ?? a.updatedAt) || a.id.localeCompare(b.id))
  const entities = new Map<string, Set<string>>()
  const related = new Map<string, Set<string>>()
  const issues = new Map<string, HubIssue[]>()
  const byId = new Map(active.map(record => [record.id, record]))
  const facts = new Map<string, Map<string, string[]>>()
  const flag = (id: string, issue: HubIssue) => issues.set(id, [...issues.get(id) ?? [], issue])
  const connect = (map: Map<string, Set<string>>, key: string, id: string) => {
    if (!map.has(key)) map.set(key, new Set())
    map.get(key)!.add(id)
  }
  for (const r of active) {
    if (!r.sources?.length && !r.consolidation?.sourceMemoryIds.length && !r.sourceThreadId) flag(r.id, 'noEvidence')
    if (now - Date.parse(r.observedAt ?? r.updatedAt) > 180 * 86_400_000) flag(r.id, 'aging')
    if (r.consolidation?.evidenceStatus === 'observed-failure' || r.sources?.some(s => s.outcome === 'failed')) flag(r.id, 'failed')
    const fact = !r.consolidation?.sourceMemoryIds.length ? inferSingleFact(r.content) : undefined
    const key = JSON.stringify([r.projectIdentity, fact?.key ?? 'exact'])
    const value = fact?.value ?? normalize(r.content)
    if (!facts.has(key)) facts.set(key, new Map())
    const values = facts.get(key)!
    if (!values.has(value)) values.set(value, [])
    values.get(value)!.push(r.id)
    for (const entity of entityKeys(r)) connect(entities, entity, r.id)
    const parents = r.consolidation?.sourceMemoryIds ?? []
    if (parents.some(id => id === r.id || !byId.has(id))) flag(r.id, 'missingLink')
    for (const parent of parents) {
      if (!byId.has(parent) || parent === r.id) continue
      connect(related, r.id, parent); connect(related, parent, r.id)
    }
  }
  for (const [key, values] of facts) {
    const conflict = JSON.parse(key)[1] !== 'exact' && values.size > 1
    for (const group of values.values()) for (const id of group) {
      if (group.length > 1) flag(id, 'duplicate')
      if (conflict) flag(id, 'conflict')
    }
  }
  // Do not leak disabled, expired or out-of-scope bodies through decision history.
  const previous = new Map<string, Memory>()
  for (const r of scoped) {
    if ((retired.has(r.id) || r.supersededAt) && eligible({ ...r, supersededAt: undefined }, now)) previous.set(r.id, r)
  }
  function predecessors(record: Memory) {
    const result: Memory[] = [], visited = new Set([record.id])
    let id = record.supersedes ?? record.correctedFrom
    while (id && !visited.has(id) && result.length < 32) {
      const prior = previous.get(id)
      if (!prior || prior.projectIdentity !== record.projectIdentity) break
      visited.add(id); result.push(prior)
      id = prior.supersedes ?? prior.correctedFrom
    }
    return result
  }
  return { active, issues, entities, related, byId, predecessors, inactive: scoped.length - active.length }
}

/** Selection is revision-bound. Do not copy receipt IDs, excerpts, locators, or historical versions. */
export function portableSelection(records: Memory[], scope: HubScope, selected: Map<string, number>, now = Date.now()) {
  const index = indexMemories(records, scope, now)
  const chosen = index.active.filter(record => selected.get(record.id) === (record.revision ?? 1))
  if (!chosen.length || chosen.length !== selected.size) return
  return buildMemoryMarkdownExport({ exportedAt: new Date(now).toISOString(), records: chosen.map(record => ({
    ...record, authority: 'reference', sources: [], sourceThreadId: undefined, sourceTurnId: undefined
  })) })
}

export type Lesson = { when: string; failed: string; solution: string; verify: string }
export function lessonInput(scope: HubScope, lesson: Lesson, label: (key: string) => string) {
  if (!lesson.when.trim() || !lesson.solution.trim() || !lesson.verify.trim()) return
  const parts = (['when', 'failed', 'solution', 'verify'] as const).flatMap(field =>
    lesson[field].trim() ? [`${label(field)}: ${lesson[field].trim()}`] : [])
  return { content: parts.join('\n'), type: 'insight' as const, scope: scope.scope, authority: 'reference' as const,
    ...(scope.path && { targetPath: scope.path }), tags: ['playbook'], importance: 0.6 }
}
