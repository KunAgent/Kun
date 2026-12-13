import { z } from 'zod'
import { PatrolRepository, type PatrolConfig, type PatrolEventData } from '../contracts/github-patrol.js'
import { GitHubAppError } from './client.js'

export type PatrolWindow = { from: number; to: number }
export type PatrolRead = (roomId: string, config: PatrolConfig, expectedId?: number, window?: PatrolWindow) =>
  Promise<{ repositoryId: number; events: PatrolEventData[] }>
const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER)
const timestamp = z.string().datetime({ offset: true })
const date = (at: number) => new Date(at).toISOString()

/** Only fixed, paginated reads. Never trust arbitrary URLs, bodies or instructions from GitHub. */
export async function readPatrol(get: (path: string) => Promise<unknown>, config: PatrolConfig, expectedId?: number, window?: PatrolWindow) {
  const repository = PatrolRepository.parse(config.repository).toLowerCase()
  const path = `/repos/${repository}`
  const repo = z.object({ id, full_name: PatrolRepository }).parse(await get(path))
  if (repo.full_name.toLowerCase() !== repository || (expectedId !== undefined && repo.id !== expectedId)) {
    throw new GitHubAppError('repository_permission', 'The authorized repository identity changed')
  }
  const events = new Map<string, PatrolEventData>()
  const inWindow = (at: string) => window && Date.parse(at) >= window.from && Date.parse(at) < window.to
  for (let page = 1; page <= 10; page++) {
    const params = new URLSearchParams({ per_page: window ? '100' : '1', page: String(page) })
    let length: number
    if (config.check === 'issues') {
      params.set('state', 'all')
      if (window) params.set('since', date(window.from - 1000))
      const rows = z.array(z.object({ number: id, title: z.string(), created_at: timestamp, pull_request: z.unknown().optional() }))
        .parse(await get(`${path}/issues?${params}`))
      length = rows.length
      for (const row of rows) if (!row.pull_request && inWindow(row.created_at)) {
        const key = `issue:${row.number}`
        events.set(key, { key, number: row.number, title: row.title.slice(0, 240), url: `https://github.com/${repo.full_name}/issues/${row.number}` })
      }
    } else {
      // Actions has no updated-since filter. Include runs created before the watermark that finished later.
      if (window) params.set('created', `${date(window.from - 30 * 86400_000)}..${date(window.to)}`)
      params.set('status', 'failure')
      const result = z.object({ total_count: z.number().int().nonnegative(), workflow_runs: z.array(z.object({
        id, run_attempt: id, display_title: z.string(), updated_at: timestamp
      })) }).parse(await get(`${path}/actions/runs?${params}`))
      if (window && result.total_count >= 1000) throw new GitHubAppError('query_limit', 'GitHub Actions exceeded the page limit')
      length = result.workflow_runs.length
      for (const row of result.workflow_runs) if (inWindow(row.updated_at)) {
        const key = `ci:${row.id}:${row.run_attempt}`
        events.set(key, { key, number: row.id, title: row.display_title.slice(0, 240),
          url: `https://github.com/${repo.full_name}/actions/runs/${row.id}/attempts/${row.run_attempt}` })
      }
    }
    if (events.size > 400) throw new GitHubAppError('query_limit', 'Too many events to publish safely in one check')
    if (!window || length < 100) return { repositoryId: repo.id, events: [...events.values()] }
  }
  throw new GitHubAppError('query_limit', 'GitHub query exceeded the page limit')
}
