import { parentPort, workerData } from 'node:worker_threads'
import type { SessionUsageAggregateResponse } from '../contracts/usage-query.js'
import {
  runUsageAggregateQuery,
  type UsageQueryWorkerInput
} from './usage-query-runner.js'

export type PooledUsageWorkerRequest = UsageQueryWorkerInput & { id: number }

export type PooledUsageWorkerResponse =
  | { id: number; ok: true; result: SessionUsageAggregateResponse }
  | { id: number; ok: false; error: string }

type OneShotWorkerOutput =
  | { ok: true; result: SessionUsageAggregateResponse }
  | { ok: false; error: string }

function executeQuery(input: UsageQueryWorkerInput): OneShotWorkerOutput {
  try {
    return { ok: true, result: runUsageAggregateQuery(input) }
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error)
    }
  }
}

if (workerData && typeof workerData === 'object' && 'sqlitePath' in workerData) {
  parentPort?.postMessage(executeQuery(workerData as UsageQueryWorkerInput))
} else {
  parentPort?.on('message', (request: PooledUsageWorkerRequest) => {
    parentPort?.postMessage({
      id: request.id,
      ...executeQuery(request)
    } satisfies PooledUsageWorkerResponse)
  })
}
