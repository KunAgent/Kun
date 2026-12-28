import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { assertLegacyIndex } from '../../../../kun/src/shared/native-store-boundary.js'
import {
  defaultDidaSyncConfig,
  didaSyncConfigSchema,
  type DidaRemoteProjectSummary,
  type DidaSyncConfig,
  type DidaSyncConflictView,
  type DidaSyncRunSummary
} from '../../../shared/daily-notes-dida365'
import type { DidaTask } from './client'
import { summarizeTaskForConflict, type NormalizedSyncTask, type SubtaskLinkMap } from './mapper'

export type DidaProjectLinkRow = {
  remoteProjectId: string
  localListId: string
  name: string
  updatedAt: number
}

export type DidaTaskLinkRow = {
  localTaskId: string
  remoteTaskId: string
  remoteProjectId: string
  localDay: string
  remoteHasDate: boolean
  lastLocal: NormalizedSyncTask
  lastRemote: NormalizedSyncTask
  lastRemoteRaw: DidaTask
  subtaskLinks: SubtaskLinkMap
  updatedAt: number
}

export type DidaConflictRow = {
  conflictId: string
  localTaskId: string
  remoteTaskId: string
  title: string
  fields: string[]
  local: NormalizedSyncTask
  remote: NormalizedSyncTask
  remoteRaw: DidaTask
  detectedAt: number
}

export class DidaSyncStore {
  readonly db: DatabaseSync
  readonly dbPath: string

  constructor(notebookDirectory: string) {
    const dir = join(notebookDirectory, '.dida365')
    this.dbPath = join(dir, 'sync.sqlite')
    assertLegacyIndex(notebookDirectory, this.dbPath)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    this.db = new DatabaseSync(this.dbPath)
    this.db.exec(
      'PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;' +
        'CREATE TABLE IF NOT EXISTS dida_meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);' +
        'CREATE TABLE IF NOT EXISTS dida_project_links(' +
        '  remote_project_id TEXT PRIMARY KEY,' +
        '  local_list_id TEXT NOT NULL UNIQUE,' +
        '  name TEXT NOT NULL,' +
        '  updated_at INTEGER NOT NULL' +
        ');' +
        'CREATE TABLE IF NOT EXISTS dida_task_links(' +
        '  local_task_id TEXT PRIMARY KEY,' +
        '  remote_task_id TEXT NOT NULL UNIQUE,' +
        '  remote_project_id TEXT NOT NULL,' +
        '  local_day TEXT NOT NULL,' +
        '  remote_has_date INTEGER NOT NULL,' +
        '  last_local_json TEXT NOT NULL,' +
        '  last_remote_json TEXT NOT NULL,' +
        '  last_remote_raw_json TEXT NOT NULL,' +
        '  subtask_links_json TEXT NOT NULL,' +
        '  updated_at INTEGER NOT NULL' +
        ');' +
        'CREATE TABLE IF NOT EXISTS dida_conflicts(' +
        '  conflict_id TEXT PRIMARY KEY,' +
        '  local_task_id TEXT NOT NULL UNIQUE,' +
        '  remote_task_id TEXT NOT NULL,' +
        '  title TEXT NOT NULL,' +
        '  fields_json TEXT NOT NULL,' +
        '  local_json TEXT NOT NULL,' +
        '  remote_json TEXT NOT NULL,' +
        '  remote_raw_json TEXT NOT NULL,' +
        '  detected_at INTEGER NOT NULL' +
        ');' +
        'CREATE TABLE IF NOT EXISTS dida_recovery(' +
        '  id INTEGER PRIMARY KEY AUTOINCREMENT,' +
        '  day TEXT NOT NULL,' +
        '  local_task_id TEXT NOT NULL,' +
        '  block_markdown TEXT NOT NULL,' +
        '  created_at INTEGER NOT NULL' +
        ');'
    )
  }

  close(): void {
    this.db.close()
  }

  getMeta<T>(key: string): T | null {
    const row = this.db.prepare('SELECT value FROM dida_meta WHERE key=?').get(key) as
      | { value?: string }
      | undefined
    if (!row?.value) return null
    try {
      return JSON.parse(row.value) as T
    } catch {
      return null
    }
  }

  setMeta(key: string, value: unknown): void {
    if (value === null || value === undefined) {
      this.db.prepare('DELETE FROM dida_meta WHERE key=?').run(key)
      return
    }
    this.db
      .prepare('INSERT OR REPLACE INTO dida_meta(key, value) VALUES(?, ?)')
      .run(key, JSON.stringify(value))
  }

  readConfig(): DidaSyncConfig {
    const raw = this.getMeta<unknown>('config')
    const parsed = didaSyncConfigSchema.safeParse(raw)
    return parsed.success ? parsed.data : defaultDidaSyncConfig()
  }

  writeConfig(config: DidaSyncConfig): void {
    this.setMeta('config', didaSyncConfigSchema.parse(config))
  }

  readCachedProjects(): DidaRemoteProjectSummary[] {
    const raw = this.getMeta<DidaRemoteProjectSummary[]>('projects')
    return Array.isArray(raw) ? raw : []
  }

  writeCachedProjects(projects: DidaRemoteProjectSummary[]): void {
    this.setMeta('projects', projects)
  }

  readLastSyncAt(): number | null {
    return this.getMeta<number>('last_sync_at')
  }

  readLastSyncSummary(): DidaSyncRunSummary | null {
    return this.getMeta<DidaSyncRunSummary>('last_sync_summary')
  }

  readInboxProjectId(): string | null {
    return this.getMeta<string>('inbox_project_id')
  }

  writeInboxProjectId(projectId: string | null): void {
    this.setMeta('inbox_project_id', projectId)
  }

  readCompletedHistorySupported(): boolean | null {
    return this.getMeta<boolean>('completed_history_supported')
  }

  writeCompletedHistorySupported(supported: boolean | null): void {
    this.setMeta('completed_history_supported', supported)
  }

  readInitialized(): boolean {
    return this.getMeta<boolean>('initialized') === true
  }

  markInitialized(): void {
    this.setMeta('initialized', true)
  }

  listProjectLinks(): DidaProjectLinkRow[] {
    const rows = this.db
      .prepare('SELECT remote_project_id, local_list_id, name, updated_at FROM dida_project_links')
      .all() as Array<{
      remote_project_id: string
      local_list_id: string
      name: string
      updated_at: number
    }>
    return rows.map(row => ({
      remoteProjectId: row.remote_project_id,
      localListId: row.local_list_id,
      name: row.name,
      updatedAt: row.updated_at
    }))
  }

  upsertProjectLink(row: DidaProjectLinkRow): void {
    this.db
      .prepare(
        'INSERT OR REPLACE INTO dida_project_links(remote_project_id, local_list_id, name, updated_at) VALUES(?, ?, ?, ?)'
      )
      .run(row.remoteProjectId, row.localListId, row.name, row.updatedAt)
  }

  deleteProjectLink(remoteProjectId: string): void {
    this.db.prepare('DELETE FROM dida_project_links WHERE remote_project_id=?').run(remoteProjectId)
  }

  listTaskLinks(): DidaTaskLinkRow[] {
    const rows = this.db.prepare('SELECT * FROM dida_task_links').all() as Array<{
      local_task_id: string
      remote_task_id: string
      remote_project_id: string
      local_day: string
      remote_has_date: number
      last_local_json: string
      last_remote_json: string
      last_remote_raw_json: string
      subtask_links_json: string
      updated_at: number
    }>
    return rows.map(row => ({
      localTaskId: row.local_task_id,
      remoteTaskId: row.remote_task_id,
      remoteProjectId: row.remote_project_id,
      localDay: row.local_day,
      remoteHasDate: row.remote_has_date === 1,
      lastLocal: JSON.parse(row.last_local_json) as NormalizedSyncTask,
      lastRemote: JSON.parse(row.last_remote_json) as NormalizedSyncTask,
      lastRemoteRaw: JSON.parse(row.last_remote_raw_json) as DidaTask,
      subtaskLinks: JSON.parse(row.subtask_links_json) as SubtaskLinkMap,
      updatedAt: row.updated_at
    }))
  }

  upsertTaskLink(row: DidaTaskLinkRow): void {
    this.db
      .prepare(
        'INSERT OR REPLACE INTO dida_task_links(' +
          'local_task_id, remote_task_id, remote_project_id, local_day, remote_has_date,' +
          'last_local_json, last_remote_json, last_remote_raw_json, subtask_links_json, updated_at' +
          ') VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .run(
        row.localTaskId,
        row.remoteTaskId,
        row.remoteProjectId,
        row.localDay,
        row.remoteHasDate ? 1 : 0,
        JSON.stringify(row.lastLocal),
        JSON.stringify(row.lastRemote),
        JSON.stringify(row.lastRemoteRaw),
        JSON.stringify(row.subtaskLinks),
        row.updatedAt
      )
  }

  deleteTaskLink(localTaskId: string): void {
    this.db.prepare('DELETE FROM dida_task_links WHERE local_task_id=?').run(localTaskId)
  }

  listConflicts(): DidaConflictRow[] {
    const rows = this.db.prepare('SELECT * FROM dida_conflicts ORDER BY detected_at ASC').all() as Array<{
      conflict_id: string
      local_task_id: string
      remote_task_id: string
      title: string
      fields_json: string
      local_json: string
      remote_json: string
      remote_raw_json: string
      detected_at: number
    }>
    return rows.map(row => ({
      conflictId: row.conflict_id,
      localTaskId: row.local_task_id,
      remoteTaskId: row.remote_task_id,
      title: row.title,
      fields: JSON.parse(row.fields_json) as string[],
      local: JSON.parse(row.local_json) as NormalizedSyncTask,
      remote: JSON.parse(row.remote_json) as NormalizedSyncTask,
      remoteRaw: JSON.parse(row.remote_raw_json) as DidaTask,
      detectedAt: row.detected_at
    }))
  }

  listConflictViews(): DidaSyncConflictView[] {
    return this.listConflicts().map(row => ({
      conflictId: row.conflictId,
      localTaskId: row.localTaskId,
      remoteTaskId: row.remoteTaskId,
      title: row.title,
      fields: row.fields,
      localSummary: summarizeTaskForConflict(row.local),
      remoteSummary: summarizeTaskForConflict(row.remote),
      detectedAt: row.detectedAt
    }))
  }

  getConflict(conflictId: string): DidaConflictRow | null {
    return this.listConflicts().find(row => row.conflictId === conflictId) ?? null
  }

  upsertConflict(row: DidaConflictRow): void {
    this.db
      .prepare(
        'INSERT OR REPLACE INTO dida_conflicts(' +
          'conflict_id, local_task_id, remote_task_id, title, fields_json, local_json, remote_json, remote_raw_json, detected_at' +
          ') VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .run(
        row.conflictId,
        row.localTaskId,
        row.remoteTaskId,
        row.title,
        JSON.stringify(row.fields),
        JSON.stringify(row.local),
        JSON.stringify(row.remote),
        JSON.stringify(row.remoteRaw),
        row.detectedAt
      )
  }

  deleteConflict(conflictId: string): void {
    this.db.prepare('DELETE FROM dida_conflicts WHERE conflict_id=?').run(conflictId)
  }

  deleteConflictByLocalTaskId(localTaskId: string): void {
    this.db.prepare('DELETE FROM dida_conflicts WHERE local_task_id=?').run(localTaskId)
  }

  addRecovery(day: string, localTaskId: string, blockMarkdown: string): void {
    this.db
      .prepare(
        'INSERT INTO dida_recovery(day, local_task_id, block_markdown, created_at) VALUES(?, ?, ?, ?)'
      )
      .run(day, localTaskId, blockMarkdown, Date.now())
  }

  clearAllSyncState(): void {
    this.db.exec(
      'DELETE FROM dida_meta; DELETE FROM dida_project_links; DELETE FROM dida_task_links; DELETE FROM dida_conflicts;'
    )
  }
}
