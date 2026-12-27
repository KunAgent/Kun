import {
  WorkerNoticeFileSchema,
  type WorkerNotice
} from '../contracts/ade.js'
import { adeNoticesFile } from './ade-paths.js'
import { pruneBoundedAdeRecords, readAdeJson, withAdeTeamMutex, writeAdeJson } from './ade-file.js'

const MAX_PERSISTED_WORKER_NOTICES = 1_024

/**
 * Minimal write-side surface for worker notices. The store satisfies it
 * directly; the WorkerNoticeCoordinator wraps the store so every enqueue
 * also schedules a manager wake-up.
 */
export interface WorkerNoticeSink {
  enqueue(notice: WorkerNotice): Promise<WorkerNotice>
}

/**
 * Pending-notice inbox per manager team. Notices persist before delivery;
 * `ack` marks them consumed after the manager turn is durably admitted, and
 * `pending` is the restart-replay source.
 */
export class FileWorkerNoticeStore {
  constructor(
    private readonly dataDir: string,
    private readonly nowIso: () => string = () => new Date().toISOString()
  ) {}

  async enqueue(notice: WorkerNotice): Promise<WorkerNotice> {
    return withAdeTeamMutex(notice.teamId, async () => {
      const file = await this.readFile(notice.teamId)
      const existing = file.notices.find((entry) => entry.noticeId === notice.noticeId)
      if (existing) return existing
      file.notices.push(notice)
      await this.writeFile(notice.teamId, file.notices)
      return notice
    })
  }

  async pending(teamId: string, strict = false): Promise<WorkerNotice[]> {
    const file = await this.readFile(teamId, strict)
    return file.notices
      .filter((entry) => entry.ackedAt === undefined)
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt))
  }

  async list(teamId: string): Promise<WorkerNotice[]> {
    const file = await this.readFile(teamId)
    return [...file.notices].sort((left, right) => left.createdAt.localeCompare(right.createdAt))
  }

  /** Record a failed delivery attempt on each listed pending notice. */
  async markAttempt(
    teamId: string,
    noticeIds: readonly string[],
    error: string,
    now?: string
  ): Promise<number> {
    if (noticeIds.length === 0) return 0
    const wanted = new Set(noticeIds)
    return withAdeTeamMutex(teamId, async () => {
      const file = await this.readFile(teamId)
      const at = now ?? this.nowIso()
      let count = 0
      for (const entry of file.notices) {
        if (!wanted.has(entry.noticeId) || entry.ackedAt !== undefined) continue
        entry.attempts += 1
        entry.lastAttemptAt = at
        entry.lastError = error.slice(0, 1_024)
        count += 1
      }
      if (count > 0) await this.writeFile(teamId, file.notices)
      return count
    })
  }

  /** Acknowledge delivered notices; unknown ids are ignored. */
  async ack(teamId: string, noticeIds: readonly string[]): Promise<number> {
    if (noticeIds.length === 0) return 0
    const wanted = new Set(noticeIds)
    return withAdeTeamMutex(teamId, async () => {
      const file = await this.readFile(teamId)
      const now = this.nowIso()
      let count = 0
      for (const entry of file.notices) {
        if (wanted.has(entry.noticeId) && entry.ackedAt === undefined) {
          entry.ackedAt = now
          count += 1
        }
      }
      if (count > 0) await this.writeFile(teamId, file.notices)
      return count
    })
  }

  private async readFile(teamId: string, strict = false): Promise<{ notices: WorkerNotice[] }> {
    const file = await readAdeJson(
      adeNoticesFile(this.dataDir, teamId),
      WorkerNoticeFileSchema,
      () => ({ version: 1 as const, notices: [] as WorkerNotice[] }), strict
    )
    return { notices: [...file.notices] }
  }

  private async writeFile(teamId: string, notices: WorkerNotice[]): Promise<void> {
    const bounded = pruneBoundedAdeRecords(
      notices,
      MAX_PERSISTED_WORKER_NOTICES,
      (notice) => notice.ackedAt !== undefined,
      (notice) => notice.ackedAt ?? notice.createdAt
    )
    await writeAdeJson(adeNoticesFile(this.dataDir, teamId), { version: 1, notices: bounded })
  }
}
