import { useEffect, useState } from 'react'
import { workspaceRootScopeKey } from '../lib/workspace-path'
import { useCodexReferenceState } from './codex-reference-state'
import { historyRequest, type HistorySession, type HistorySourceProvider } from './history-reference-api'

const sourceNames = { codex: 'Codex', 'claude-code': 'Claude Code', opencode: 'OpenCode' }
export type RecentProjectSession = {
  key: string
  provider: HistorySourceProvider
  label: string
  session: HistorySession
  updatedAtMs: number
}

async function recentSessions(provider: HistorySourceProvider, cwd: string, signal: AbortSignal) {
  const params = new URLSearchParams({ cwd, recent: 'true', limit: '20' })
  const { sessions } = await historyRequest<{ sessions: HistorySession[] }>(
    `/v1/history-sources/${provider}/sessions?${params}`, undefined, signal, 'background'
  )
  return sessions.flatMap((session): RecentProjectSession[] => {
    if (session.archived || !session.path || !session.sessionId ||
        workspaceRootScopeKey(session.workspace) !== workspaceRootScopeKey(cwd)) return []
    return [{ key: `${provider}:${session.sessionId}`, provider, label: sourceNames[provider],
      session, updatedAtMs: Date.parse(session.updatedAt) || 0 }]
  })
}

/** Only the expanded, current desktop project. These summaries never enter the persisted chat store. */
export function useRecentProjectHistory(workspace: string, searchQuery: string) {
  const settings = useCodexReferenceState()
  const local = typeof window !== 'undefined' && window.kunGui?.isRemoteWeb !== true &&
    typeof window.kunGui?.runtimeRequest === 'function'
  const cwd = local && /^(?:\/(?!\/)|[A-Za-z]:[\\/])/.test(workspace) ? workspace : ''
  const [snapshot, setSnapshot] = useState<{ cwd: string; settings: typeof settings; rows: RecentProjectSession[] }>()

  useEffect(() => {
    setSnapshot(undefined)
    const sources: HistorySourceProvider[] = []
    if (settings.enabled) sources.push('codex')
    if (settings.claudeEnabled) sources.push('claude-code')
    if (settings.opencodeEnabled) sources.push('opencode')
    if (!cwd || !sources.length) return

    const controller = new AbortController()
    const { signal } = controller
    // Scope the last successful rows to this project and grant lifetime only.
    const lastGood = new Map<HistorySourceProvider, RecentProjectSession[]>()
    let inFlight = false
    let timer: ReturnType<typeof setTimeout>
    let nextRefresh = 0
    const refresh = async (): Promise<void> => {
      if (signal.aborted || document.hidden || inFlight) return
      inFlight = true
      nextRefresh = Date.now() + 5000
      // Never ask ACP to list sessions or read portable excerpts in the background.
      const results = await Promise.all(sources.map(async provider => {
        try {
          const rows = await recentSessions(provider, cwd, signal)
          lastGood.set(provider, rows) // A successful empty list is authoritative.
          return rows
        } catch (err) {
          const status = (err as { status?: number })?.status
          if (status === 401 || status === 403) lastGood.delete(provider)
          return lastGood.get(provider) ?? []
        }
      }))
      inFlight = false
      if (signal.aborted) return
      const seen = new Set<string>()
      const rows = results.flat().sort((a, b) => b.updatedAtMs - a.updatedAtMs).filter(row => {
        if (seen.has(row.key)) return false
        seen.add(row.key)
        return true
      })
      setSnapshot(previous => {
        if (previous?.cwd === cwd && previous.settings === settings && previous.rows.length === rows.length &&
            rows.every((row, i) => {
              const old = previous.rows[i]!
              return row.key === old.key && row.session.path === old.session.path && row.session.title === old.session.title &&
                row.session.sourceKind === old.session.sourceKind && row.session.updatedAt === old.session.updatedAt
            })) return previous
        return { cwd, settings, rows }
      })
    }
    const schedule = (): void => {
      clearTimeout(timer)
      if (!document.hidden) timer = setTimeout(() => void refresh(), Math.max(250, nextRefresh - Date.now()))
    }
    schedule()
    const interval = setInterval(schedule, 60_000)
    window.addEventListener('focus', schedule)
    document.addEventListener('visibilitychange', schedule)
    return () => {
      controller.abort()
      clearTimeout(timer)
      clearInterval(interval)
      window.removeEventListener('focus', schedule)
      document.removeEventListener('visibilitychange', schedule)
    }
  }, [cwd, settings])

  // Fence the render itself, not just the request: a setting or project may change before effect cleanup.
  const current = snapshot?.cwd === cwd && snapshot.settings === settings
  const query = searchQuery.trim().toLowerCase()
  const rows = current ? snapshot.rows.filter(({ session, label }) => !query ||
    [session.title, label, session.sessionId, cwd].join('\n').toLowerCase().includes(query)) : []
  return { rows }
}
