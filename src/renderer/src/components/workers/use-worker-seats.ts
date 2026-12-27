import { useEffect, useMemo } from 'react'
import type { WorkerRowData } from './worker-row-data'
import { workerSeatMap } from './worker-seat'
import { rememberWorkerSeats } from './worker-view-store'

export function useWorkerSeats(rows: readonly WorkerRowData[], active = true): ReadonlyMap<string, number> {
  const seats = useMemo(() => workerSeatMap(
    rows.map((row) => row.workerId),
    rows.filter((row) => row.activityRow && row.origin === 'team').map((row) => row.workerId)
  ), [rows])

  useEffect(() => {
    if (active && seats.size) rememberWorkerSeats(seats)
  }, [active, seats])

  return seats
}
