import { isNotePageKey } from '@shared/daily-notes'
import { historyRequest, type HistoryPreview, type HistorySession, type HistorySourceProvider } from '../../history-reference/history-reference-api'
import { historySessionKey, historySessionSource } from '../../history-reference/history-session-key'
import { useCodexReferenceState } from '../../history-reference/codex-reference-state'
import type { ThreadContentMatch } from '../../agent/kun-runtime'
import { parseTasks } from '../../daily-notes/tasks'

export type HubSource = HistorySourceProvider | 'kun' | 'notes'
export type HubHit = { source: string; title: string; text: string; date: string; locator: string; day?: string; threadId?: string; kind?: ThreadContentMatch['kind'] }
export const sourceLabel = { kun: 'Kun', codex: 'Codex', 'claude-code': 'Claude Code', opencode: 'OpenCode' }
const snippet = (text: string, start: number) => text.slice(Math.max(0, start - 128), start + 512)
const sameProject = (left: string, right: string) => Boolean(left && right && left === right)
function checkGrant(provider: HistorySourceProvider, revision: number) {
  const state = useCodexReferenceState.getState()
  const enabled = provider === 'codex' ? state.enabled : provider === 'claude-code' ? state.claudeEnabled : state.opencodeEnabled
  if (!enabled || revision !== state.revision) throw new Error('history permission changed')
}

// The provider path is host-supplied. Do not render it, persist it, or take a path from the query.
export function previewHits(provider: HistorySourceProvider, original: HistorySession, preview: HistoryPreview,
  workspace: string, query: string): HubHit[] {
  const { page, session } = preview
  if (!query.trim() || session.sourceKind !== original.sourceKind || session.archived || original.archived ||
    session.sessionId !== original.sessionId || session.path !== original.path ||
    !sameProject(workspace, session.workspace) || !sameProject(workspace, original.workspace) || page.status !== 'available') return []
  const completed = new Set(preview.cutoffs.filter(c => sameProject(c.workspace ?? session.workspace, workspace)).map(c => c.turnId))
  const hits: HubHit[] = []
  for (const turn of page.turns) {
    if (!completed.has(turn.id) || turn.status !== 'completed') continue
    for (const item of turn.items ?? []) {
      if (!(item.role === 'user' && item.kind === 'user_message' || item.role === 'assistant' && item.kind === 'assistant_text')) continue
      const text = item.text ?? ''
      if (/^\[(?:Codex|Claude Code|OpenCode|Unsupported|Encrypted) |^<(?:system|environment_context|permissions instructions|developer_instructions|user_instructions)\b/iu.test(text)) continue
      const index = text.toLowerCase().indexOf(query.toLowerCase())
      if (index < 0) continue
      hits.push({ source: sourceLabel[provider], title: session.title, text: snippet(text, index), date: turn.createdAt,
        locator: `${session.sessionId} / ${turn.id} / ${item.id}` })
    }
  }
  return hits
}

async function searchHistory(provider: HistorySourceProvider, workspace: string, query: string, signal: AbortSignal) {
  const revision = useCodexReferenceState.getState().revision
  checkGrant(provider, revision)
  const params = new URLSearchParams({ cwd: workspace, recent: 'true', limit: '6' })
  const { sessions } = await historyRequest<{ sessions: HistorySession[] }>(`/v1/history-sources/${provider}/sessions?${params}`, undefined, signal)
  const items: HubHit[] = []
  let incomplete = false
  for (const session of sessions.slice(0, 6)) {
    signal.throwIfAborted()
    checkGrant(provider, revision)
    if (!session.sessionId || !session.path || session.archived || !sameProject(workspace, session.workspace)) continue
    const source = historySessionSource(historySessionKey(session))
    try {
      const preview = await historyRequest<HistoryPreview>(`/v1/history-sources/${provider}/preview`, { ...source, limit: 32 }, signal)
      if (preview.page.status !== 'available') incomplete = true
      items.push(...previewHits(provider, session, preview, workspace, query))
    } catch { signal.throwIfAborted(); incomplete = true }
  }
  checkGrant(provider, revision)
  return { items, incomplete }
}

async function searchNotes(query: string, signal: AbortSignal) {
  const bridge = window.kunGui.dailyNotes
  if (!bridge) throw new Error('unavailable')
  const identity = (await bridge.cloudStatus?.())?.identity
  if (bridge.cloudStatus && !identity) throw new Error('no active notebook')
  const days = (await bridge.listDays(identity)).filter(isNotePageKey).sort().reverse().slice(0, 14)
  const items: HubHit[] = []
  for (const day of days) {
    signal.throwIfAborted()
    const page = await bridge.read(day, identity)
    for (const task of parseTasks(page.markdown)) {
      if (task.done || !task.text.trim() || !task.text.toLowerCase().includes(query.toLowerCase())) continue
      items.push({ source: 'notes', title: day, date: day, day, text: task.text, locator: `${day}:${task.line + 1}` })
      if (items.length === 80) break
    }
    if (items.length === 80) break
  }
  if (identity !== (await bridge.cloudStatus?.())?.identity) throw new Error('notebook changed')
  return { items, incomplete: items.length === 80 }
}

async function searchSource(source: HubSource, workspace: string, query: string, signal: AbortSignal, followUp: boolean) {
  signal.throwIfAborted()
  if (source === 'notes' && !workspace) return searchNotes(query, signal)
  if (!workspace || source === 'notes' || (followUp ? source !== 'kun' : !query.trim())) throw new Error('invalid search scope')
  if (source !== 'kun') return searchHistory(source, workspace, query, signal)
  const { getProvider } = await import('../../agent/registry')
  const provider = getProvider()
  if (!('searchThreadContent' in provider) || typeof provider.searchThreadContent !== 'function') throw new Error('unavailable')
  const matches: ThreadContentMatch[] = await provider.searchThreadContent(query, { limit: 20, workspace, signal, followUp })
  return { incomplete: matches.length === 20, items: matches.filter(match => sameProject(match.workspace, workspace) && Boolean(match.kind) === followUp)
    .map(match => ({ title: match.title, source: 'Kun', text: match.snippet, date: match.updatedAt,
      locator: match.threadId, threadId: match.threadId, kind: match.kind })) }
}

export async function searchHubSources(sources: HubSource[], workspace: string, query: string, signal: AbortSignal, followUp = false) {
  if (!window.kunGui || window.kunGui.isRemoteWeb) throw new Error('desktop only')
  const results = await Promise.allSettled(sources.map(source => searchSource(source, workspace, query.trim(), signal, followUp)))
  signal.throwIfAborted()
  return { items: results.flatMap(r => r.status === 'fulfilled' ? r.value.items : [])
    .sort((a, b) => b.date.localeCompare(a.date)).slice(0, 80),
  incomplete: sources.filter((_, index) => { const result = results[index]; return result.status === 'rejected' || result.value.incomplete }) }
}

/** User-selected UTF-8 exports only. JSON lines must be flat messages, never raw tool transcripts. */
export function snapshotHits(raw: string, name: string, query: string) {
  if (raw.length > 2_000_000 || !query.trim() || !/\.(?:jsonl|md|txt)$/iu.test(name)) throw new Error('invalid snapshot')
  const items: HubHit[] = []
  const needle = query.trim().toLowerCase()
  for (const [index, line] of raw.split(/\r?\n/u).entries()) {
    if (!line.trim()) continue
    let text = line, source = name, title = name, date = ''
    if (/\.jsonl$/iu.test(name)) {
      const item = JSON.parse(line)
      if (!item || typeof item.text !== 'string' || (item.role && !['user', 'assistant'].includes(item.role)) ||
        (item.kind && !['user_message', 'assistant_text', 'message', 'mail'].includes(item.kind))) continue
      text = item.text
      if (typeof item.source === 'string') source = item.source.slice(0, 48)
      if (typeof item.sender === 'string') title = item.sender.slice(0, 100)
      if (typeof item.date === 'string') date = item.date.slice(0, 32)
    }
    const match = text.toLowerCase().indexOf(needle)
    if (match < 0 && !title.toLowerCase().includes(needle)) continue
    items.push({ title, source, date, locator: `${name}:${index + 1}`, text: snippet(text, Math.max(0, match)) })
    if (items.length === 80) break
  }
  return items
}
