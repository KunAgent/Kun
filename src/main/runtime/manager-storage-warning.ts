import { statfs } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { WORKSPACE_CRITICAL_BYTES } from '../../shared/workspace-cleanup'
import type { ManagerDiscoveryRecord } from '../../../kun/src/manager/manager-discovery'

const GiB = 1024 ** 3
type Warning = 'low' | 'full' | 'write'
type Persistence = { state: string; errorCode?: string }

// Separate warning and reset thresholds avoid repeat notifications when a
// build or the OS cache repeatedly crosses the same free-space boundary.
export function storageWarning(
  free: number | undefined, persistence: Persistence | undefined, previous?: Warning
): Warning | undefined {
  if (persistence?.state === 'degraded') {
    return ['ENOSPC', 'EDQUOT'].includes(persistence.errorCode ?? '') ? 'full' : 'write'
  }
  if (!persistence && previous && previous !== 'low') return previous
  if (free === undefined) return previous === 'low' ? previous : undefined
  return free < (previous ? 3 * GiB : WORKSPACE_CRITICAL_BYTES) ? 'low' : undefined
}

export function storageWarningText(kind: Warning, zh: boolean, free?: number): string {
  const size = free === undefined ? '' : (free / GiB).toFixed(1) + ' GiB'
  if (kind === 'low') return zh
    ? `Kun 所在磁盘仅剩 ${size} 可用空间。请尽快腾出空间，避免任务中断。`
    : `Only ${size} is free on a Kun storage volume. Free up space to avoid interrupted tasks.`
  if (kind === 'full') return zh
    ? '磁盘空间或配额已耗尽。Kun 正在重试保存，暂时无法启动新任务。请腾出空间并保持应用打开。'
    : 'Disk space or quota is exhausted. Kun is retrying saves and has paused new tasks. Free up space and keep Kun open.'
  return zh
    ? 'Kun 暂时无法保存任务状态。请检查磁盘和写入权限，并保持应用打开等待恢复。'
    : 'Kun cannot save task state. Check disk space and write access. Keep Kun open while it retries.'
}

async function probe(manager: ManagerDiscoveryRecord): Promise<Persistence | undefined> {
  const response = await fetch(manager.baseUrl + '/health', {
    signal: AbortSignal.timeout(2_000), redirect: 'error'
  })
  if (!response.ok) return
  const health = await response.json() as { instanceId?: string; persistence?: Persistence }
  return health.instanceId === manager.instanceId ? health.persistence : undefined
}

// Independent of settings reads and the Runtime, both of which can be blocked
// by the very storage outage being reported.
export function monitorManagerStorage(
  current: () => ManagerDiscoveryRecord | undefined,
  notify: (kind: Warning, free?: number) => Promise<void>
): () => void {
  let previous: Warning | undefined
  let stopped = false
  let busy = false
  const tick = async () => {
    const manager = current()
    if (!manager || busy || stopped) return
    busy = true
    try {
      const paths = [manager.dataDir, dirname(manager.logPath ?? manager.settingsPath), join(homedir(), '.kun', 'worktrees', 'tasks')]
      const [health, ...volumes] = await Promise.all([
        probe(manager).catch(() => undefined),
        ...paths.map(path => statfs(path).then(s => s.bavail * s.bsize).catch(() => Infinity))
      ])
      if (stopped || current()?.instanceId !== manager.instanceId) return
      const minimum = Math.min(...volumes)
      const free = Number.isFinite(minimum) ? minimum : undefined
      const next = storageWarning(free, health, previous)
      if (next && next !== previous && !(next === 'low' && previous)) await notify(next, free)
      previous = next
    } finally {
      busy = false
    }
  }
  const timer = setInterval(() => { void tick().catch(() => undefined) }, 15_000)
  timer.unref()
  return () => { stopped = true; clearInterval(timer) }
}
