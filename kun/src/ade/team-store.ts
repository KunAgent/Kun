import { readdir, rm } from 'node:fs/promises'
import {
  TeamFileSchema,
  TeamLimitsSchema,
  type TeamLimits,
  type TeamRecord,
  type WorkerRecord
} from '../contracts/ade.js'
import { adeTeamDir, adeTeamFile, adeTeamsDir, adeUltraHandoffFile } from './ade-paths.js'
import { UltraHandoffSchema, type UltraHandoff } from './ultra-worker-admission.js'
import { pruneBoundedAdeRecords, readAdeJson, withAdeTeamMutex, writeAdeJson } from './ade-file.js'

const MAX_PERSISTED_TEAM_WORKERS = 256

/**
 * Per-manager team record store. One `team.json` per manager thread under
 * `dataDir/ade/teams/<managerThreadId>/`; `teamId` is the manager thread id.
 */
export class FileTeamStore {
  constructor(
    private readonly dataDir: string,
    private readonly nowIso: () => string = () => new Date().toISOString()
  ) {}

  // With zero slots there is deliberately no dispatch card, team or phantom worker.
  // The caller serializes this first decision with all Ultra proposals for the team.
  async ultraHandoff(teamId: string, turnId: string, save?: UltraHandoff[]): Promise<UltraHandoff[] | null> {
    const file = adeUltraHandoffFile(this.dataDir, teamId, turnId)
    const schema = UltraHandoffSchema.array().min(1).max(6)
    const existing = await readAdeJson(file, schema, () => null, true)
    if (existing || !save) return existing
    await writeAdeJson(file, schema.parse(save))
    return save
  }

  async ensure(
    managerThreadId: string,
    limits?: Partial<TeamLimits>,
    budget?: TeamRecord['budget']
  ): Promise<TeamRecord> {
    return withAdeTeamMutex(managerThreadId, async () => {
      const existing = await this.readFile(managerThreadId)
      if (existing) return existing
      const now = this.nowIso()
      const team: TeamRecord = {
        version: 1,
        teamId: managerThreadId,
        managerThreadId,
        status: 'active',
        limits: TeamLimitsSchema.parse(limits ?? {}),
        ...(budget ? { budget } : {}),
        workers: [],
        createdAt: now,
        updatedAt: now
      }
      await this.writeFile(managerThreadId, team)
      return team
    })
  }

  async get(teamId: string, strict = false): Promise<TeamRecord | null> {
    return this.readFile(teamId, strict)
  }

  /** New task limits/budget take effect at the next controlled admission. */
  async updatePolicy(teamId: string, limits: Partial<TeamLimits>, budget?: TeamRecord['budget']): Promise<TeamRecord | null> {
    return withAdeTeamMutex(teamId, async () => {
      const current = await this.readFile(teamId)
      if (!current) return null
      const next: TeamRecord = {
        ...current,
        limits: TeamLimitsSchema.parse(limits),
        budget,
        updatedAt: this.nowIso()
      }
      await this.writeFile(teamId, next)
      return next
    })
  }

  async byManager(managerThreadId: string): Promise<TeamRecord | null> {
    return this.readFile(managerThreadId)
  }

  /** Enumerate every persisted team (startup reconciliation, Mission Control). */
  async list(strict = false): Promise<TeamRecord[]> {
    let entries: string[] = []
    try {
      entries = await readdir(adeTeamsDir(this.dataDir))
    } catch (error) {
      if (strict && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      return []
    }
    const teams: TeamRecord[] = []
    for (const entry of entries) {
      const team = await this.readFile(entry, strict)
      if (team) teams.push(team)
    }
    return teams.sort((left, right) => left.createdAt.localeCompare(right.createdAt))
  }

  async worker(teamId: string, workerId: string): Promise<WorkerRecord | null> {
    const team = await this.readFile(teamId)
    return team?.workers.find((entry) => entry.workerId === workerId) ?? null
  }

  async upsertWorker(teamId: string, worker: WorkerRecord): Promise<WorkerRecord> {
    return withAdeTeamMutex(teamId, async () => {
      const team = await this.readFile(teamId)
      if (!team) throw new Error(`ade team ${teamId} does not exist`)
      const index = team.workers.findIndex((entry) => entry.workerId === worker.workerId)
      const workers = [...team.workers]
      if (index >= 0) workers[index] = worker
      else workers.push(worker)
      const next: TeamRecord = { ...team, workers, updatedAt: this.nowIso() }
      await this.writeFile(teamId, next)
      return worker
    })
  }

  async updateWorker(
    teamId: string,
    workerId: string,
    patch: Partial<Pick<WorkerRecord, 'control' | 'state' | 'releasedAt' | 'taskWorkspaceId' | 'role' | 'label' | 'takeoverBaseline'>>
  ): Promise<WorkerRecord | null> {
    return withAdeTeamMutex(teamId, async () => {
      const team = await this.readFile(teamId)
      if (!team) return null
      const index = team.workers.findIndex((entry) => entry.workerId === workerId)
      if (index < 0) return null
      const updated: WorkerRecord = { ...team.workers[index], ...patch }
      const workers = [...team.workers]
      workers[index] = updated
      await this.writeFile(teamId, { ...team, workers, updatedAt: this.nowIso() })
      return updated
    })
  }

  async endTeam(teamId: string): Promise<void> {
    await withAdeTeamMutex(teamId, async () => {
      const team = await this.readFile(teamId)
      if (!team || team.status === 'ended') return
      await this.writeFile(teamId, { ...team, status: 'ended', updatedAt: this.nowIso() })
    })
  }

  /** Delete-cascade entry: remove the whole team directory for a manager thread. */
  async removeTeam(managerThreadId: string): Promise<void> {
    await rm(adeTeamDir(this.dataDir, managerThreadId), { recursive: true, force: true })
  }

  private async readFile(managerThreadId: string, strict = false): Promise<TeamRecord | null> {
    const file = await readAdeJson(adeTeamFile(this.dataDir, managerThreadId), TeamFileSchema, () => null, strict)
    return file?.team ?? null
  }

  private async writeFile(managerThreadId: string, team: TeamRecord): Promise<void> {
    const releasedPruned = pruneBoundedAdeRecords(
      team.workers,
      MAX_PERSISTED_TEAM_WORKERS,
      (worker) => worker.state === 'released',
      (worker) => worker.releasedAt ?? worker.createdAt,
      { enforceHardCap: false }
    )
    const workers = releasedPruned.length <= MAX_PERSISTED_TEAM_WORKERS
      ? releasedPruned
      : pruneBoundedAdeRecords(
          releasedPruned,
          MAX_PERSISTED_TEAM_WORKERS,
          (worker) => worker.state === 'detached',
          (worker) => worker.createdAt
        )
    await writeAdeJson(adeTeamFile(this.dataDir, managerThreadId), {
      version: 1,
      team: workers.length === team.workers.length ? team : { ...team, workers }
    })
  }
}
