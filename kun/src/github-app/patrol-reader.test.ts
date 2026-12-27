import { expect, it, vi } from 'vitest'
import type { PatrolConfig } from '../contracts/github-patrol.js'
import { readPatrol } from './patrol-reader.js'

const config: PatrolConfig = { repository: 'Octo/Demo', check: 'ci', schedule: { every: 'quarterHour', time: '09:00', timeZone: 'UTC' } }
const repo = { id: 42, full_name: 'octo/demo' }
const from = Date.parse('2026-07-03T10:00:00Z')
const window = { from, to: from + 900_000 }
const run = { id: 9, run_attempt: 1, display_title: 'failure', updated_at: new Date(from).toISOString() }

it('checks identity before querying actions and probes only one result before approval', async () => {
  const get = vi.fn(async (path: string) => path.includes('?') ? { total_count: 1, workflow_runs: [run] } : repo)
  await expect(readPatrol(get, config, 43, window)).rejects.toMatchObject({ code: 'repository_permission' })
  expect(get).toHaveBeenCalledTimes(1)
  expect(await readPatrol(get, config)).toEqual({ repositoryId: 42, events: [] })
  expect(get.mock.calls.at(-1)?.[0]).toBe('/repos/octo/demo/actions/runs?per_page=1&page=1&status=failure')
})

it('deduplicates across pages, distinguishes retries and filters on completion in [from, to)', async () => {
  const get = vi.fn(async (path: string) => {
    if (path === '/repos/octo/demo') return repo
    const params = new URLSearchParams(path.split('?')[1])
    expect(params.get('status')).toBe('failure')
    expect(params.get('per_page')).toBe('100')
    return { total_count: 104, workflow_runs: params.get('page') === '1' ? Array(100).fill(run) : [run,
      { ...run, run_attempt: 2 }, { ...run, id: 10, updated_at: new Date(from - 1).toISOString() },
      { ...run, id: 11, updated_at: new Date(window.to).toISOString() }] }
  })
  const result = await readPatrol(get, config, repo.id, window)
  expect(get).toHaveBeenCalledTimes(3)
  expect(result.events.map(event => event.key)).toEqual(['ci:9:1', 'ci:9:2'])
})

it('fails closed rather than returning a partial catch-up window at the search cap', async () => {
  const get = async (path: string) => path.includes('?') ? { total_count: 1001, workflow_runs: [run] } : repo
  await expect(readPatrol(get, config, repo.id, window)).rejects.toMatchObject({ code: 'query_limit' })
})
