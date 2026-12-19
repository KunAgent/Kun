import { createHash, randomBytes, randomUUID } from 'node:crypto'
import {
  UNDATED_NOTE_DAY,
  isNoteDay,
  localNoteDay
} from '../../../../kun/src/contracts/daily-notes'
import type { DailyNoteTask } from '../../../../kun/src/contracts/daily-notes-markdown'
import type { DailyNotePages } from '../../../../kun/src/adapters/file/daily-note-files'
import type {
  DidaRemoteProjectSummary,
  DidaSyncConfig,
  DidaSyncRunSummary
} from '../../../shared/daily-notes-dida365'
import type {
  DailyNotesOrganizationMutation,
  DailyNotesOrganizationSnapshot
} from '../../../shared/daily-notes-organization'
import { DailyNotesOrganizationStore } from '../organization-store'
import { DIDA_INBOX_PROJECT_ALIAS } from './config'
import { DidaApiError, type DidaClient, type DidaProject, type DidaTask, type DidaTaskMutationPayload } from './client'
import {
  applyConfigMask,
  buildDidaMutationPayload,
  didaListOrganizationId,
  didaSubtaskUuid,
  didaTagOrganizationId,
  didaTaskUuid,
  formatDidaDate,
  isInboxProjectId,
  normalizeRemoteTask,
  normalizeTagKey,
  normalizeTagNames,
  threeWayMergeTask,
  type NormalizedSyncTask,
  type SubtaskLinkMap
} from './mapper'
import {
  ensureTaskIdsInMarkdown,
  extractLocalTasksFromPages,
  removeTaskBlockFromMarkdown,
  upsertTaskBlockInMarkdown,
  type LocalRootTaskRecord,
  type TaskBlockRenderInput
} from './markdown-patch'
import type { DidaSyncStore, DidaTaskLinkRow } from './sync-store'

export type DidaNotebookAdapter = {
  directory: string
  listPageKeys(): Promise<string[]>
  readPage(day: string): Promise<string>
  /**
   * Atomically mutates multiple pages. When `isAccountNotebook` is true, callers
   * split removals and additions into separate commits so AccountNotebook's
   * identity guard never observes simultaneous deletions and unknown additions.
   */
  applyPageMutation(
    days: string[],
    mutate: (pages: DailyNotePages) => void
  ): Promise<void>
  isAccountNotebook: boolean
  runExclusive?<T>(run: () => Promise<T>): Promise<T>
  notifyPagesChanged(days: string[]): void
  notifyOrganizationChanged(): void
}

export type DidaSyncExecutionResult = {
  summary: DidaSyncRunSummary
  projects: DidaRemoteProjectSummary[]
  completedHistorySupported: boolean | null
}

type PendingLocalUpsert = {
  localTaskId: string
  targetDay: string
  previousDay: string | null
  block: TaskBlockRenderInput
  listId: string | null
  tagNames: string[]
}

type PendingLocalRemove = {
  localTaskId: string
  day: string
}

async function applyOrganizationMutations(
  orgStore: DailyNotesOrganizationStore,
  mutations: DailyNotesOrganizationMutation[],
  runExclusive?: <T>(run: () => Promise<T>) => Promise<T>
): Promise<{ snapshot: DailyNotesOrganizationSnapshot; changed: boolean }> {
  let snapshot = await orgStore.read()
  let anyChanged = false
  for (const mutation of mutations) {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const execute = () => orgStore.mutate(snapshot.revision, mutation)
      const outcome = runExclusive ? await runExclusive(execute) : await execute()
      if (outcome.status === 'saved') {
        snapshot = outcome.snapshot
        if (outcome.changed) anyChanged = true
        break
      }
      if (outcome.status === 'conflict') {
        snapshot = outcome.snapshot
        continue
      }
      // Rejected (e.g. duplicate-id / already-deleted): keep going safely.
      break
    }
  }
  return { snapshot, changed: anyChanged }
}

function buildLocalSubtasksFromRemote(
  region: DidaSyncConfig['region'],
  remote: DidaTask,
  existingLinks: SubtaskLinkMap
): {
  subtasks: Array<{ taskId: string; title: string; done: boolean }>
  nextLinks: SubtaskLinkMap
} {
  const reverse = new Map<string, string>()
  for (const [localId, remoteItemId] of Object.entries(existingLinks)) {
    reverse.set(remoteItemId, localId)
  }
  const sortedItems = [...(remote.items ?? [])].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
  const nextLinks: SubtaskLinkMap = {}
  const subtasks: Array<{ taskId: string; title: string; done: boolean }> = []

  for (let index = 0; index < sortedItems.length; index += 1) {
    const item = sortedItems[index]!
    const title = (item.title ?? '').replace(/[\r\n]+/g, ' ').trim()
    if (!title) continue
    const remoteItemKey = item.id || `idx_${index}`
    const localId = reverse.get(remoteItemKey) ?? didaSubtaskUuid(region, remote.id, remoteItemKey)
    if (item.id) nextLinks[localId] = item.id
    subtasks.push({
      taskId: localId,
      title,
      done: Boolean(item.status && item.status !== 0)
    })
  }
  return { subtasks, nextLinks }
}

function reconcileSubtaskLinksFromRemoteResponse(
  localSubtasks: Array<{ taskId: string; title: string; done: boolean }>,
  remote: DidaTask,
  existingLinks: SubtaskLinkMap
): SubtaskLinkMap {
  const next: SubtaskLinkMap = {}
  const remoteItems = [...(remote.items ?? [])].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
  const usedRemoteIds = new Set<string>()

  for (const sub of localSubtasks) {
    const known = existingLinks[sub.taskId]
    if (known && remoteItems.some(item => item.id === known)) {
      next[sub.taskId] = known
      usedRemoteIds.add(known)
    }
  }
  for (const sub of localSubtasks) {
    if (next[sub.taskId]) continue
    const match = remoteItems.find(
      item =>
        item.id &&
        !usedRemoteIds.has(item.id) &&
        (item.title ?? '').trim().toLocaleLowerCase() === sub.title.trim().toLocaleLowerCase()
    )
    if (match?.id) {
      next[sub.taskId] = match.id
      usedRemoteIds.add(match.id)
    }
  }
  return next
}

function buildNormalizedLocalTask(
  record: LocalRootTaskRecord,
  config: DidaSyncConfig,
  remoteProjectIdByLocalListId: ReadonlyMap<string, string>
): NormalizedSyncTask {
  const projectKey =
    record.listId && remoteProjectIdByLocalListId.has(record.listId)
      ? remoteProjectIdByLocalListId.get(record.listId)!
      : DIDA_INBOX_PROJECT_ALIAS
  return applyConfigMask(
    {
      title: record.title,
      done: record.done,
      day: record.day,
      quadrant: record.quadrant,
      notes: record.notes,
      projectKey,
      tags: record.tagNames,
      subtasks: record.subtasks.map(sub => ({ title: sub.title, done: sub.done }))
    },
    config
  )
}

function mergeUpdatedRemoteTask(
  previous: DidaTask,
  updated: DidaTask,
  payload: DidaTaskMutationPayload
): DidaTask {
  const merged: DidaTask = { ...previous, ...updated }
  if (payload.startDate === null && !updated.startDate) delete merged.startDate
  if (payload.dueDate === null && !updated.dueDate) delete merged.dueDate
  if (payload.tags !== undefined && updated.tags === undefined) merged.tags = payload.tags
  if (payload.items !== undefined && updated.items === undefined) merged.items = payload.items
  if (payload.content !== undefined && updated.content === undefined) merged.content = payload.content
  if (payload.desc !== undefined && updated.desc === undefined) merged.desc = payload.desc
  return merged
}

function cutoffDayForHistory(now: number, historyDays: number): string {
  const cutoff = new Date(now - historyDays * 86_400_000)
  return localNoteDay(cutoff)
}

export class DidaSyncEngine {
  constructor(
    private readonly client: DidaClient,
    private readonly store: DidaSyncStore,
    private readonly notebook: DidaNotebookAdapter,
    private readonly now: () => number = Date.now
  ) {}

  async sync(signal?: AbortSignal): Promise<DidaSyncExecutionResult> {
    const config = this.store.readConfig()
    const orgStore = new DailyNotesOrganizationStore(this.notebook.directory)
    const firstSync = !this.store.readInitialized()

    // 1. Fetch remote projects and determine sync scope.
    const rawProjects = await this.client.listProjects(signal)
    const activeProjects = rawProjects.filter(project => !project.closed)
    const projectSummaries: DidaRemoteProjectSummary[] = rawProjects.map(project => ({
      id: project.id,
      name: project.name,
      ...(project.color ? { color: project.color } : {}),
      ...(typeof project.closed === 'boolean' ? { closed: project.closed } : {}),
      ...(project.kind ? { kind: project.kind } : {})
    }))
    this.store.writeCachedProjects(projectSummaries)

    const selectedSet = new Set(config.selectedProjectIds)
    const targetProjects: DidaProject[] = config.syncAllProjects
      ? activeProjects
      : activeProjects.filter(project => selectedSet.has(project.id))
    const targetProjectIds = new Set(targetProjects.map(project => project.id))

    // 2. Reconcile remote projects <-> local OrganizationStore lists.
    const rawProjectIds = new Set(rawProjects.map(project => project.id))
    for (const staleLink of this.store.listProjectLinks()) {
      if (!rawProjectIds.has(staleLink.remoteProjectId)) {
        this.store.deleteProjectLink(staleLink.remoteProjectId)
      }
    }
    const orgBefore = await orgStore.read()
    const projectMutations: DailyNotesOrganizationMutation[] = []
    const existingProjectLinks = new Map(
      this.store.listProjectLinks().map(link => [link.remoteProjectId, link])
    )
    const usedLocalListIds = new Set(
      [...existingProjectLinks.values()].map(link => link.localListId)
    )
    const localListById = new Map(orgBefore.lists.map(list => [list.id, list]))

    for (const project of targetProjects) {
      const existing = existingProjectLinks.get(project.id)
      if (existing && localListById.has(existing.localListId)) {
        const localList = localListById.get(existing.localListId)!
        if (localList.name !== project.name) {
          projectMutations.push({
            kind: 'rename-list',
            listId: localList.id,
            name: project.name.slice(0, 80)
          })
          this.store.upsertProjectLink({
            ...existing,
            name: project.name,
            updatedAt: this.now()
          })
        }
        continue
      }
      // Try matching an unlinked local list with the same name before creating a new one.
      const matchedByName = orgBefore.lists.find(
        list =>
          !usedLocalListIds.has(list.id) &&
          list.name.trim().toLocaleLowerCase() === project.name.trim().toLocaleLowerCase()
      )
      const localListId = matchedByName?.id ?? didaListOrganizationId(config.region, project.id)
      if (!matchedByName && !localListById.has(localListId)) {
        projectMutations.push({
          kind: 'create-list',
          id: localListId,
          name: project.name.trim().slice(0, 80) || project.id,
          groupId: null
        })
      }
      usedLocalListIds.add(localListId)
      const linkRow = {
        remoteProjectId: project.id,
        localListId,
        name: project.name,
        updatedAt: this.now()
      }
      this.store.upsertProjectLink(linkRow)
      existingProjectLinks.set(project.id, linkRow)
    }

    let orgResult = projectMutations.length
      ? await applyOrganizationMutations(orgStore, projectMutations, this.notebook.runExclusive)
      : { snapshot: orgBefore, changed: false }
    let organization = orgResult.snapshot
    let organizationChanged = orgResult.changed

    const localListIdByRemoteProject = new Map<string, string>()
    const remoteProjectIdByLocalList = new Map<string, string>()
    for (const link of this.store.listProjectLinks()) {
      localListIdByRemoteProject.set(link.remoteProjectId, link.localListId)
      remoteProjectIdByLocalList.set(link.localListId, link.remoteProjectId)
    }

    // Push newly created local lists to remote when syncing all projects.
    if (config.syncAllProjects) {
      for (const localList of organization.lists) {
        if (remoteProjectIdByLocalList.has(localList.id)) continue
        try {
          const createdProject = await this.client.createProject({ name: localList.name }, signal)
          if (createdProject?.id) {
            this.store.upsertProjectLink({
              remoteProjectId: createdProject.id,
              localListId: localList.id,
              name: createdProject.name || localList.name,
              updatedAt: this.now()
            })
            localListIdByRemoteProject.set(createdProject.id, localList.id)
            remoteProjectIdByLocalList.set(localList.id, createdProject.id)
            targetProjectIds.add(createdProject.id)
            targetProjects.push(createdProject)
            projectSummaries.push({
              id: createdProject.id,
              name: createdProject.name || localList.name,
              ...(createdProject.color ? { color: createdProject.color } : {}),
              closed: false
            })
            this.store.writeCachedProjects(projectSummaries)
          }
        } catch {
          // Keep local list intact if remote project creation is declined (e.g. free tier list cap).
        }
      }
    }

    // 3. Pull open tasks from target projects + Inbox.
    let knownInboxProjectId = this.store.readInboxProjectId()
    const remoteTasksById = new Map<string, DidaTask>()

    if (config.syncInbox) {
      try {
        const inboxData = await this.client.getInboxData(signal)
        if (inboxData.project?.id) knownInboxProjectId = inboxData.project.id
        for (const task of inboxData.tasks) {
          if (task.projectId && isInboxProjectId(task.projectId, knownInboxProjectId)) {
            knownInboxProjectId = task.projectId
          }
          remoteTasksById.set(task.id, task)
        }
      } catch (error) {
        if (!(error instanceof DidaApiError) || (error.code !== 'not_found' && error.code !== 'unsupported')) {
          throw error
        }
      }
    }

    for (const project of targetProjects) {
      const data = await this.client.getProjectData(project.id, signal)
      for (const task of data.tasks) {
        remoteTasksById.set(task.id, { ...task, projectId: task.projectId || project.id })
      }
    }

    if (knownInboxProjectId) this.store.writeInboxProjectId(knownInboxProjectId)

    // 4. Pull historical completed tasks within configured lookback window.
    let completedHistorySupported = this.store.readCompletedHistorySupported()
    let completedPulled = 0
    if (config.syncCompletedHistory && config.completedHistoryDays > 0) {
      const completedProjectIds = [
        ...targetProjects.map(project => project.id),
        ...(config.syncInbox ? [knownInboxProjectId || DIDA_INBOX_PROJECT_ALIAS] : [])
      ]
      const endDate = formatDidaDate(new Date(this.now()))
      const startDate = formatDidaDate(
        new Date(this.now() - config.completedHistoryDays * 86_400_000)
      )
      const completedResult = await this.client.listCompletedTasks({
        projectIds: completedProjectIds,
        startDate,
        endDate,
        signal
      })
      completedHistorySupported = completedResult.supported
      this.store.writeCompletedHistorySupported(completedResult.supported)
      for (const task of completedResult.tasks) {
        const normalizedCompleted: DidaTask = { ...task, status: 2 }
        if (!remoteTasksById.has(task.id)) {
          remoteTasksById.set(task.id, normalizedCompleted)
        }
      }
    }

    // 5. Read local pages (all dated pages + undated inbox pool) before probing
    // disappeared tasks so already-archived completed tasks don't burn API quota.
    const existingTaskLinks = this.store.listTaskLinks()
    const linksByLocalId = new Map<string, DidaTaskLinkRow>()
    const linksByRemoteId = new Map<string, DidaTaskLinkRow>()
    for (const link of existingTaskLinks) {
      linksByLocalId.set(link.localTaskId, link)
      linksByRemoteId.set(link.remoteTaskId, link)
    }

    const pageKeys = new Set<string>([UNDATED_NOTE_DAY, ...(await this.notebook.listPageKeys())])
    for (const link of existingTaskLinks) pageKeys.add(link.localDay)
    const pages: Record<string, string> = {}
    for (const key of pageKeys) {
      pages[key] = await this.notebook.readPage(key)
    }

    const preProbeExtract = extractLocalTasksFromPages(pages, organization)
    const preProbeLocalById = new Map<string, LocalRootTaskRecord>()
    for (const record of preProbeExtract.tasks) {
      if (record.taskId) preProbeLocalById.set(record.taskId, record)
    }

    // 6. Probe disappeared mapped tasks to distinguish remote completion vs deletion.
    // Skip probing tasks already known to be completed on both sides (saves rate limit quota).
    const remoteDeletedIds = new Set<string>()
    for (const link of existingTaskLinks) {
      if (remoteTasksById.has(link.remoteTaskId)) continue
      const inScope = isInboxProjectId(link.remoteProjectId, knownInboxProjectId)
        ? config.syncInbox
        : targetProjectIds.has(link.remoteProjectId)
      if (!inScope) continue
      const localCandidate = preProbeLocalById.get(link.localTaskId)
      const localUnchangedCompleted =
        link.lastRemote.done &&
        localCandidate &&
        localCandidate.done &&
        JSON.stringify(buildNormalizedLocalTask(localCandidate, config, remoteProjectIdByLocalList)) ===
          JSON.stringify(applyConfigMask(link.lastLocal, config))
      if (localUnchangedCompleted) continue
      const lookupProjectId = isInboxProjectId(link.remoteProjectId, knownInboxProjectId)
        ? (knownInboxProjectId || DIDA_INBOX_PROJECT_ALIAS)
        : link.remoteProjectId
      const probed = await this.client.getTask(lookupProjectId, link.remoteTaskId, signal)
      if (probed) {
        remoteTasksById.set(probed.id, probed)
      } else {
        remoteDeletedIds.add(link.remoteTaskId)
      }
    }

    // Ensure local tasks eligible for push carry stable UUIDs before matching/pushing.
    const initialExtract = preProbeExtract
    const linesNeedingIdsByDay = new Map<string, Set<number>>()
    for (const local of initialExtract.tasks) {
      const inLocalScope =
        local.listId === null
          ? config.syncInbox
          : remoteProjectIdByLocalList.has(local.listId) &&
            targetProjectIds.has(remoteProjectIdByLocalList.get(local.listId)!)
      if (!inLocalScope) continue
      if (firstSync && local.done && !config.pushLocalCompletedOnInit) continue
      if (!local.taskId) {
        const set = linesNeedingIdsByDay.get(local.day) ?? new Set<number>()
        set.add(local.line)
        linesNeedingIdsByDay.set(local.day, set)
      }
      if (config.syncSubtasks) {
        for (const sub of local.subtasks) {
          if (!sub.taskId) {
            const set = linesNeedingIdsByDay.get(local.day) ?? new Set<number>()
            set.add(sub.line)
            linesNeedingIdsByDay.set(local.day, set)
          }
        }
      }
    }

    const touchedDays = new Set<string>()
    if (linesNeedingIdsByDay.size > 0) {
      const daysToAdopt = [...linesNeedingIdsByDay.keys()]
      await this.notebook.applyPageMutation(daysToAdopt, mutablePages => {
        for (const [day, lines] of linesNeedingIdsByDay.entries()) {
          const current = mutablePages[day] ?? ''
          const adopted = ensureTaskIdsInMarkdown(current, lines)
          mutablePages[day] = adopted.markdown
          pages[day] = adopted.markdown
          touchedDays.add(day)
        }
      })
    }

    const extracted = extractLocalTasksFromPages(pages, organization)
    const localById = new Map<string, LocalRootTaskRecord>()
    for (const record of extracted.tasks) {
      if (record.taskId) localById.set(record.taskId, record)
    }

    // 7. Compute three-way sync actions.
    const pendingPullUpserts: PendingLocalUpsert[] = []
    const pendingLocalRemoves: PendingLocalRemove[] = []
    const pendingLinkUpserts: DidaTaskLinkRow[] = []
    const pendingLinkDeletes = new Set<string>()
    const resolvedConflictLocalIds = new Set<string>()
    const activeConflicts = new Set(this.store.listConflicts().map(c => c.localTaskId))
    let pulled = 0
    let pushed = 0

    // 7a. Existing mapped tasks
    for (const link of existingTaskLinks) {
      if (activeConflicts.has(link.localTaskId)) continue
      const local = localById.get(link.localTaskId)
      const remote = remoteTasksById.get(link.remoteTaskId)

      if (remoteDeletedIds.has(link.remoteTaskId)) {
        if (!local) {
          pendingLinkDeletes.add(link.localTaskId)
        } else if (config.remoteDeletePolicy === 'remove-local') {
          pendingLocalRemoves.push({ localTaskId: link.localTaskId, day: local.day })
          pendingLinkDeletes.add(link.localTaskId)
          pulled += 1
        } else {
          // Default 'unlink': preserve user's local task and simply detach sync mapping.
          pendingLinkDeletes.add(link.localTaskId)
        }
        continue
      }

      if (!remote) {
        // Out of current project scope; keep mapping untouched.
        continue
      }

      const { normalized: remoteNorm, remoteHasDate } = normalizeRemoteTask(remote, config, {
        knownInboxProjectId,
        baseLocalQuadrant: link.lastLocal.quadrant
      })
      const baseNorm = applyConfigMask(link.lastLocal, config)

      if (!local) {
        // Deleted locally: delete remotely only if remote hasn't changed since last sync; otherwise restore locally.
        const remoteChanged = JSON.stringify(remoteNorm) !== JSON.stringify(applyConfigMask(link.lastRemote, config))
        if (!remoteChanged) {
          const deleteProjectId = isInboxProjectId(remote.projectId, knownInboxProjectId)
            ? (knownInboxProjectId || DIDA_INBOX_PROJECT_ALIAS)
            : remote.projectId
          await this.client.deleteTask(deleteProjectId, remote.id, signal)
          pendingLinkDeletes.add(link.localTaskId)
          pushed += 1
        } else {
          const builtSubs = buildLocalSubtasksFromRemote(config.region, remote, link.subtaskLinks)
          const listId =
            remoteNorm.projectKey === DIDA_INBOX_PROJECT_ALIAS
              ? null
              : (localListIdByRemoteProject.get(remoteNorm.projectKey) ?? null)
          pendingPullUpserts.push({
            localTaskId: link.localTaskId,
            targetDay: remoteNorm.day,
            previousDay: null,
            block: {
              taskId: link.localTaskId,
              title: remoteNorm.title,
              done: remoteNorm.done,
              quadrant: remoteNorm.quadrant,
              notes: remoteNorm.notes,
              subtasks: builtSubs.subtasks,
              preserveSubtasks: !config.syncSubtasks
            },
            listId,
            tagNames: remoteNorm.tags
          })
          pendingLinkUpserts.push({
            ...link,
            remoteProjectId: remote.projectId || link.remoteProjectId,
            localDay: remoteNorm.day,
            remoteHasDate,
            lastLocal: remoteNorm,
            lastRemote: remoteNorm,
            lastRemoteRaw: remote,
            subtaskLinks: builtSubs.nextLinks,
            updatedAt: this.now()
          })
          pulled += 1
        }
        continue
      }

      const localNorm = buildNormalizedLocalTask(local, config, remoteProjectIdByLocalList)
      const merge = threeWayMergeTask(baseNorm, localNorm, remoteNorm)

      if (merge.conflictFields.length > 0) {
        this.store.upsertConflict({
          conflictId: createHash('sha256')
            .update(`${link.localTaskId}:${link.remoteTaskId}`)
            .digest('hex')
            .slice(0, 24),
          localTaskId: link.localTaskId,
          remoteTaskId: link.remoteTaskId,
          title: localNorm.title || remoteNorm.title,
          fields: merge.conflictFields,
          local: localNorm,
          remote: remoteNorm,
          remoteRaw: remote,
          detectedAt: this.now()
        })
        continue
      }

      let latestRemote = remote
      let nextSubtaskLinks = { ...link.subtaskLinks }
      let nextRemoteHasDate = remoteHasDate

      if (merge.needsRemoteWrite) {
        const targetProjectId =
          merge.merged.projectKey === DIDA_INBOX_PROJECT_ALIAS
            ? (knownInboxProjectId || undefined)
            : merge.merged.projectKey
        const localSubsForPush = local.subtasks.map(sub => ({
          taskId: sub.taskId ?? randomUUID(),
          title: sub.title,
          done: sub.done
        }))
        const payload = buildDidaMutationPayload({
          task: merge.merged,
          localSubtasks: localSubsForPush,
          config,
          subtaskLinks: nextSubtaskLinks,
          baseRemote: remote,
          targetProjectId,
          keepUndatedCompleted: !link.remoteHasDate && merge.merged.done && merge.merged.day === link.localDay
        })
        if (!merge.merged.done && remote.status === 2) {
          payload.status = 0
        }
        const updatedRemote = await this.client.updateTask(remote.id, payload, signal)
        latestRemote = mergeUpdatedRemoteTask(remote, updatedRemote, payload)
        if (merge.merged.done && remote.status !== 2) {
          const completeProjectId = latestRemote.projectId || targetProjectId || DIDA_INBOX_PROJECT_ALIAS
          await this.client.completeTask(completeProjectId, remote.id, signal)
          latestRemote.status = 2
        }
        nextSubtaskLinks = reconcileSubtaskLinksFromRemoteResponse(
          localSubsForPush,
          latestRemote,
          nextSubtaskLinks
        )
        nextRemoteHasDate = Boolean(latestRemote.dueDate || latestRemote.startDate)
        pushed += 1
      }

      if (merge.needsLocalWrite) {
        const builtSubs = config.syncSubtasks
          ? buildLocalSubtasksFromRemote(config.region, latestRemote, nextSubtaskLinks)
          : { subtasks: [], nextLinks: nextSubtaskLinks }
        nextSubtaskLinks = builtSubs.nextLinks
        const listId =
          merge.merged.projectKey === DIDA_INBOX_PROJECT_ALIAS
            ? null
            : (localListIdByRemoteProject.get(merge.merged.projectKey) ?? null)
        pendingPullUpserts.push({
          localTaskId: link.localTaskId,
          targetDay: merge.merged.day,
          previousDay: local.day !== merge.merged.day ? local.day : null,
          block: {
            taskId: link.localTaskId,
            title: merge.merged.title,
            done: merge.merged.done,
            quadrant: config.syncQuadrantPriority ? merge.merged.quadrant : local.quadrant,
            notes: merge.merged.notes,
            subtasks: builtSubs.subtasks,
            preserveSubtasks: !config.syncSubtasks
          },
          listId,
          tagNames: config.syncTags ? merge.merged.tags : local.tagNames
        })
        if (merge.merged.done && !local.done) completedPulled += 1
        pulled += 1
      }

      if (merge.needsLocalWrite || merge.needsRemoteWrite) {
        pendingLinkUpserts.push({
          localTaskId: link.localTaskId,
          remoteTaskId: latestRemote.id,
          remoteProjectId: latestRemote.projectId || link.remoteProjectId,
          localDay: merge.merged.day,
          remoteHasDate: nextRemoteHasDate,
          lastLocal: merge.merged,
          lastRemote: merge.merged,
          lastRemoteRaw: latestRemote,
          subtaskLinks: nextSubtaskLinks,
          updatedAt: this.now()
        })
        resolvedConflictLocalIds.add(link.localTaskId)
      }
    }

    // 7b. Remote tasks not yet mapped locally (including historical completed tasks)
    for (const remote of remoteTasksById.values()) {
      if (linksByRemoteId.has(remote.id)) continue
      const inScope = isInboxProjectId(remote.projectId, knownInboxProjectId)
        ? config.syncInbox
        : targetProjectIds.has(remote.projectId)
      if (!inScope) continue

      const localTaskId = didaTaskUuid(config.region, remote.id)
      const { normalized: remoteNorm, remoteHasDate } = normalizeRemoteTask(remote, config, {
        knownInboxProjectId
      })
      if (!remoteNorm.title) continue

      const builtSubs = buildLocalSubtasksFromRemote(config.region, remote, {})
      const existingLocal = localById.get(localTaskId)
      const listId =
        remoteNorm.projectKey === DIDA_INBOX_PROJECT_ALIAS
          ? null
          : (localListIdByRemoteProject.get(remoteNorm.projectKey) ?? null)

      pendingPullUpserts.push({
        localTaskId,
        targetDay: remoteNorm.day,
        previousDay: existingLocal && existingLocal.day !== remoteNorm.day ? existingLocal.day : null,
        block: {
          taskId: localTaskId,
          title: remoteNorm.title,
          done: remoteNorm.done,
          quadrant: config.syncQuadrantPriority
            ? remoteNorm.quadrant
            : (existingLocal?.quadrant ?? null),
          notes: remoteNorm.notes,
          subtasks: builtSubs.subtasks,
          preserveSubtasks: !config.syncSubtasks
        },
        listId,
        tagNames: config.syncTags ? remoteNorm.tags : (existingLocal?.tagNames ?? [])
      })
      pendingLinkUpserts.push({
        localTaskId,
        remoteTaskId: remote.id,
        remoteProjectId: remote.projectId || (knownInboxProjectId || DIDA_INBOX_PROJECT_ALIAS),
        localDay: remoteNorm.day,
        remoteHasDate,
        lastLocal: remoteNorm,
        lastRemote: remoteNorm,
        lastRemoteRaw: remote,
        subtaskLinks: builtSubs.nextLinks,
        updatedAt: this.now()
      })
      pulled += 1
      if (remoteNorm.done) completedPulled += 1
    }

    // 7c. Local tasks not yet mapped remotely
    const claimedLocalIds = new Set<string>([
      ...linksByLocalId.keys(),
      ...pendingLinkUpserts.map(link => link.localTaskId)
    ])
    const historyCutoff = config.completedHistoryDays > 0
      ? cutoffDayForHistory(this.now(), config.completedHistoryDays)
      : null

    for (const local of extracted.tasks) {
      if (!local.taskId || claimedLocalIds.has(local.taskId)) continue
      const mappedRemoteProjectId = local.listId
        ? remoteProjectIdByLocalList.get(local.listId)
        : DIDA_INBOX_PROJECT_ALIAS
      if (!mappedRemoteProjectId) continue
      const inScope =
        mappedRemoteProjectId === DIDA_INBOX_PROJECT_ALIAS
          ? config.syncInbox
          : targetProjectIds.has(mappedRemoteProjectId)
      if (!inScope) continue

      if (local.done) {
        if (firstSync && !config.pushLocalCompletedOnInit) continue
        if (firstSync && historyCutoff && isNoteDay(local.day) && local.day < historyCutoff) continue
      }

      const localNorm = buildNormalizedLocalTask(local, config, remoteProjectIdByLocalList)
      const localSubsForPush = local.subtasks.map(sub => ({
        taskId: sub.taskId ?? randomUUID(),
        title: sub.title,
        done: sub.done
      }))
      const payload = buildDidaMutationPayload({
        task: localNorm,
        localSubtasks: localSubsForPush,
        config,
        subtaskLinks: {},
        targetProjectId:
          mappedRemoteProjectId === DIDA_INBOX_PROJECT_ALIAS
            ? (knownInboxProjectId || undefined)
            : mappedRemoteProjectId
      })
      const created = await this.client.createTask(payload, signal)
      if (created.projectId && isInboxProjectId(created.projectId, knownInboxProjectId)) {
        knownInboxProjectId = created.projectId
        this.store.writeInboxProjectId(created.projectId)
      }
      if (localNorm.done) {
        const completeProjectId = created.projectId || knownInboxProjectId || DIDA_INBOX_PROJECT_ALIAS
        await this.client.completeTask(completeProjectId, created.id, signal)
        created.status = 2
      }
      const subtaskLinks = reconcileSubtaskLinksFromRemoteResponse(localSubsForPush, created, {})
      pendingLinkUpserts.push({
        localTaskId: local.taskId,
        remoteTaskId: created.id,
        remoteProjectId: created.projectId || mappedRemoteProjectId,
        localDay: local.day,
        remoteHasDate: Boolean(created.dueDate || created.startDate),
        lastLocal: localNorm,
        lastRemote: localNorm,
        lastRemoteRaw: created,
        subtaskLinks,
        updatedAt: this.now()
      })
      pushed += 1
    }

    // 8. Commit local Markdown changes safely.
    // Split removals/moves-out and upserts for AccountNotebook to avoid triggering
    // `ambiguous_todo_identity` when dated pages have both deletions and new IDs.
    const preservedCrossDay = new Map<string, { markdown: string; task: DailyNoteTask }>()
    const removalDays = new Set<string>()
    for (const rem of pendingLocalRemoves) removalDays.add(rem.day)
    for (const up of pendingPullUpserts) {
      if (up.previousDay) removalDays.add(up.previousDay)
    }

    if (removalDays.size > 0) {
      await this.notebook.applyPageMutation([...removalDays], mutablePages => {
        for (const rem of pendingLocalRemoves) {
          const current = mutablePages[rem.day] ?? ''
          const removed = removeTaskBlockFromMarkdown(current, rem.localTaskId)
          if (removed.removedBlock) {
            this.store.addRecovery(rem.day, rem.localTaskId, removed.removedBlock)
            mutablePages[rem.day] = removed.markdown
            touchedDays.add(rem.day)
          }
        }
        for (const up of pendingPullUpserts) {
          if (!up.previousDay) continue
          const current = mutablePages[up.previousDay] ?? ''
          const removed = removeTaskBlockFromMarkdown(current, up.localTaskId)
          if (removed.removedTask) {
            preservedCrossDay.set(up.localTaskId, { markdown: current, task: removed.removedTask })
            mutablePages[up.previousDay] = removed.markdown
            touchedDays.add(up.previousDay)
          }
        }
      })
    }

    const upsertDays = new Set(pendingPullUpserts.map(up => up.targetDay))
    if (upsertDays.size > 0) {
      await this.notebook.applyPageMutation([...upsertDays], mutablePages => {
        for (const up of pendingPullUpserts) {
          const current = mutablePages[up.targetDay] ?? ''
          const next = upsertTaskBlockInMarkdown(
            current,
            up.block,
            preservedCrossDay.get(up.localTaskId) ?? null
          )
          if (next !== current) {
            mutablePages[up.targetDay] = next
            touchedDays.add(up.targetDay)
          }
        }
      })
    }

    // 9. Commit OrganizationStore tag creations & task list/tag assignments.
    if (pendingPullUpserts.length > 0) {
      const orgMutations: DailyNotesOrganizationMutation[] = []
      const tagIdByKey = new Map<string, string>(
        organization.tags.map(tag => [normalizeTagKey(tag.name), tag.id])
      )
      for (const up of pendingPullUpserts) {
        const tagIds: string[] = []
        if (config.syncTags) {
          for (const tagName of normalizeTagNames(up.tagNames)) {
            const key = normalizeTagKey(tagName)
            let tagId = tagIdByKey.get(key)
            if (!tagId) {
              tagId = didaTagOrganizationId(tagName)
              orgMutations.push({ kind: 'create-tag', id: tagId, name: tagName })
              tagIdByKey.set(key, tagId)
            }
            tagIds.push(tagId)
          }
        }
        orgMutations.push({
          kind: 'set-task-organization',
          taskId: up.localTaskId,
          listId: up.listId,
          ...(config.syncTags ? { tagIds } : {})
        })
      }
      orgResult = await applyOrganizationMutations(orgStore, orgMutations, this.notebook.runExclusive)
      organization = orgResult.snapshot
      organizationChanged ||= orgResult.changed
    }

    // 10. Persist SQLite mapping baselines & summary.
    for (const id of pendingLinkDeletes) {
      this.store.deleteTaskLink(id)
      this.store.deleteConflictByLocalTaskId(id)
    }
    for (const id of resolvedConflictLocalIds) {
      this.store.deleteConflictByLocalTaskId(id)
    }
    for (const row of pendingLinkUpserts) {
      this.store.upsertTaskLink(row)
    }

    const summary: DidaSyncRunSummary = {
      pulled,
      pushed,
      completedPulled,
      conflicts: this.store.listConflicts().length,
      omitted: extracted.omittedCount
    }
    this.store.markInitialized()
    this.store.setMeta('last_sync_at', this.now())
    this.store.setMeta('last_sync_summary', summary)

    if (touchedDays.size > 0) this.notebook.notifyPagesChanged([...touchedDays])
    if (organizationChanged) this.notebook.notifyOrganizationChanged()

    return {
      summary,
      projects: projectSummaries,
      completedHistorySupported
    }
  }

  async resolveConflict(conflictId: string, keepLocal: boolean, signal?: AbortSignal): Promise<void> {
    const conflict = this.store.getConflict(conflictId)
    if (!conflict) return
    const config = this.store.readConfig()
    const orgStore = new DailyNotesOrganizationStore(this.notebook.directory)
    const link = this.store.listTaskLinks().find(item => item.localTaskId === conflict.localTaskId)
    const knownInboxProjectId = this.store.readInboxProjectId()
    const localListIdByRemoteProject = new Map(
      this.store.listProjectLinks().map(item => [item.remoteProjectId, item.localListId])
    )

    if (keepLocal) {
      const targetProjectId =
        conflict.local.projectKey === DIDA_INBOX_PROJECT_ALIAS
          ? (knownInboxProjectId || undefined)
          : conflict.local.projectKey
      const page = await this.notebook.readPage(conflict.local.day)
      const org = await orgStore.read()
      const localRecord = extractLocalTasksFromPages({ [conflict.local.day]: page }, org).tasks.find(
        item => item.taskId === conflict.localTaskId
      )
      const localSubs = (localRecord?.subtasks ?? []).map(sub => ({
        taskId: sub.taskId ?? randomUUID(),
        title: sub.title,
        done: sub.done
      }))
      const payload = buildDidaMutationPayload({
        task: conflict.local,
        localSubtasks: localSubs,
        config,
        subtaskLinks: link?.subtaskLinks ?? {},
        baseRemote: conflict.remoteRaw,
        targetProjectId
      })
      if (!conflict.local.done && conflict.remoteRaw.status === 2) payload.status = 0
      const updated = await this.client.updateTask(conflict.remoteTaskId, payload, signal)
      const latestRemote = mergeUpdatedRemoteTask(conflict.remoteRaw, updated, payload)
      if (conflict.local.done && conflict.remoteRaw.status !== 2) {
        await this.client.completeTask(
          latestRemote.projectId || targetProjectId || DIDA_INBOX_PROJECT_ALIAS,
          conflict.remoteTaskId,
          signal
        )
        latestRemote.status = 2
      }
      const nextSubLinks = reconcileSubtaskLinksFromRemoteResponse(
        localSubs,
        latestRemote,
        link?.subtaskLinks ?? {}
      )
      this.store.upsertTaskLink({
        localTaskId: conflict.localTaskId,
        remoteTaskId: conflict.remoteTaskId,
        remoteProjectId: latestRemote.projectId || conflict.local.projectKey,
        localDay: conflict.local.day,
        remoteHasDate: Boolean(latestRemote.dueDate || latestRemote.startDate),
        lastLocal: conflict.local,
        lastRemote: conflict.local,
        lastRemoteRaw: latestRemote,
        subtaskLinks: nextSubLinks,
        updatedAt: this.now()
      })
    } else {
      // Keep remote version: back up current local block first, then overwrite locally.
      const builtSubs = buildLocalSubtasksFromRemote(
        config.region,
        conflict.remoteRaw,
        link?.subtaskLinks ?? {}
      )
      const oldDay = conflict.local.day
      const newDay = conflict.remote.day
      let preserved: { markdown: string; task: DailyNoteTask } | null = null
      const touched: string[] = []
      if (oldDay !== newDay) {
        await this.notebook.applyPageMutation([oldDay], mutablePages => {
          const current = mutablePages[oldDay] ?? ''
          const removed = removeTaskBlockFromMarkdown(current, conflict.localTaskId)
          if (removed.removedBlock) {
            this.store.addRecovery(oldDay, conflict.localTaskId, removed.removedBlock)
          }
          if (removed.removedTask) {
            preserved = { markdown: current, task: removed.removedTask }
            mutablePages[oldDay] = removed.markdown
            touched.push(oldDay)
          }
        })
      }
      await this.notebook.applyPageMutation([newDay], mutablePages => {
        const current = mutablePages[newDay] ?? ''
        const existing = removeTaskBlockFromMarkdown(current, conflict.localTaskId)
        if (oldDay === newDay && existing.removedBlock) {
          this.store.addRecovery(newDay, conflict.localTaskId, existing.removedBlock)
        }
        mutablePages[newDay] = upsertTaskBlockInMarkdown(
          current,
          {
            taskId: conflict.localTaskId,
            title: conflict.remote.title,
            done: conflict.remote.done,
            quadrant: conflict.remote.quadrant,
            notes: conflict.remote.notes,
            subtasks: builtSubs.subtasks,
            preserveSubtasks: !config.syncSubtasks
          },
          preserved
        )
        touched.push(newDay)
      })
      const org = await orgStore.read()
      const tagIdByKey = new Map(org.tags.map(tag => [normalizeTagKey(tag.name), tag.id]))
      const mutations: DailyNotesOrganizationMutation[] = []
      const tagIds: string[] = []
      if (config.syncTags) {
        for (const tagName of normalizeTagNames(conflict.remote.tags)) {
          const key = normalizeTagKey(tagName)
          let tagId = tagIdByKey.get(key)
          if (!tagId) {
            tagId = didaTagOrganizationId(tagName)
            mutations.push({ kind: 'create-tag', id: tagId, name: tagName })
            tagIdByKey.set(key, tagId)
          }
          tagIds.push(tagId)
        }
      }
      const listId =
        conflict.remote.projectKey === DIDA_INBOX_PROJECT_ALIAS
          ? null
          : (localListIdByRemoteProject.get(conflict.remote.projectKey) ?? null)
      mutations.push({
        kind: 'set-task-organization',
        taskId: conflict.localTaskId,
        listId,
        ...(config.syncTags ? { tagIds } : {})
      })
      const orgRes = await applyOrganizationMutations(orgStore, mutations, this.notebook.runExclusive)
      this.store.upsertTaskLink({
        localTaskId: conflict.localTaskId,
        remoteTaskId: conflict.remoteTaskId,
        remoteProjectId: conflict.remoteRaw.projectId || conflict.remote.projectKey,
        localDay: newDay,
        remoteHasDate: Boolean(conflict.remoteRaw.dueDate || conflict.remoteRaw.startDate),
        lastLocal: conflict.remote,
        lastRemote: conflict.remote,
        lastRemoteRaw: conflict.remoteRaw,
        subtaskLinks: builtSubs.nextLinks,
        updatedAt: this.now()
      })
      if (touched.length > 0) this.notebook.notifyPagesChanged([...new Set(touched)])
      if (orgRes.changed) this.notebook.notifyOrganizationChanged()
    }

    this.store.deleteConflict(conflictId)
    const lastSummary = this.store.readLastSyncSummary()
    if (lastSummary) {
      this.store.setMeta('last_sync_summary', {
        ...lastSummary,
        conflicts: this.store.listConflicts().length
      })
    }
  }
}

export function createDidaRequestId(): string {
  return randomBytes(32).toString('hex')
}
