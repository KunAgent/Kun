import { HistoryPreviewReader, type PreviewInput } from './history-preview.js'
import { createOpenCodeReference } from './opencode-history.js'
import { discoverOpenCodeSessions, type OpenCodeDiscoveryOptions } from './opencode-discovery.js'
import { ClaudeProjectWatch, discoverClaudeSessions } from './claude-discovery.js'
import { discoverCodexSessions } from './codex-discovery.js'
import { HistorySourceProviderSchema, OpenCodeSourceKindSchema, type HistorySourceProvider } from '../contracts/history-reference.js'
import { randomUUID } from 'node:crypto'
import { isAbsolute, resolve } from 'node:path'
import { z } from 'zod'
import type { ThreadRecord } from '../contracts/threads.js'
import type { HistoryReference } from '../contracts/history-reference.js'
import type { ThreadService } from '../services/thread-service.js'
import type { ThreadStore } from '../ports/thread-store.js'
import {
  createHistoryReference, createHistorySubreference,
  HistorySourceError,
  readHistoryPage, readSourceHistory, relinkHistoryReference
} from './codex-history.js'
import { HistoryReferenceStore, historyKey } from './history-reference-store.js'
import { invalidateCodexIndexCache } from './codex-index-cache.js'
import { readHistoryAttachment } from './history-reference-attachments.js'
import { classifyBorrowedGoogleHistory } from '../gmail/thread-data-state.js'

export const CreateReferenceBranchSchema = z.object({
  sourceProvider: HistorySourceProviderSchema.optional(),
  sourceKind: OpenCodeSourceKindSchema.optional(),
  sessionId: z.string().min(1).optional(),
  path: z.string().min(1).optional(),
  referenceId: z.string().min(1).optional(),
  cutoffTurnId: z.string().min(1).optional(),
  cutoffVersion: z.string().min(1).max(128).optional(),
  workspace: z.string().min(1).optional(),
  model: z.string().min(1).optional(),
  providerId: z.string().min(1).optional(),
  accountId: z.string().min(1).optional(),
  idempotencyKey: z.string().min(1).max(256)
}).strict().refine((value) => Boolean(value.path) !== Boolean(value.referenceId), {
  message: 'Specify exactly one source path or reference ID'
}).refine(value => !value.cutoffVersion || Boolean(value.path && value.cutoffTurnId), {
  message: 'Preview versions require a source path and a completed turn'
})
export type CreateReferenceBranchInput = z.infer<typeof CreateReferenceBranchSchema>
export type HistoryReferenceServiceOptions = {
  dataDir: string
  threadService: ThreadService
  threadStore?: ThreadStore
  enabled: () => boolean
  enabledFor?: (provider: HistorySourceProvider) => boolean
  claudeHome?: string
  defaultModel: () => { model: string; providerId?: string; accountId?: string }
  opencodeHome?: string
  codexHome?: string
}
export class HistoryReferenceError extends Error {
  constructor(readonly code: string, message: string, readonly statusCode = 400) {
    super(message)
    this.name = 'HistoryReferenceError'
  }
}

export class HistoryReferenceService {
  readonly store: HistoryReferenceStore
  private readonly previewReader = new HistoryPreviewReader()
  private projectWatch?: ClaudeProjectWatch

  stopProjectWatch(): void {
    this.projectWatch?.stop()
    this.projectWatch = undefined
  }

  constructor(private readonly options: HistoryReferenceServiceOptions) {
    this.store = new HistoryReferenceStore(options.dataDir)
  }

  isEnabled(provider?: HistorySourceProvider): boolean {
    return provider ? this.options.enabledFor?.(provider) ?? (provider === 'codex' && this.options.enabled())
      : this.isEnabled('codex') || this.isEnabled('claude-code') || this.isEnabled('opencode')
  }

  assertEnabled(provider?: HistorySourceProvider): void {
    if (!this.isEnabled(provider)) throw new HistoryReferenceError('history_reference_disabled',
      'Enable the source history branches in Labs to access external history.', 403)
  }

  get(id: string): Promise<HistoryReference | null> { return this.store.get(id) }

  /** Legacy branches already have a trusted host reservation even without a session snapshot. */
  async recoverBinding(threadId: string): Promise<{ historyRefId: string; workspace: string } | null> {
    for (const { value } of await this.store.reservations()) {
      if (value.threadId !== threadId || !value.completed || value.deleted) continue
      const reference = await this.store.get(value.referenceId)
      if (reference) return { historyRefId: reference.id, workspace: value.request?.workspace ?? reference.workspace }
    }
    return null
  }

  async discover(options: OpenCodeDiscoveryOptions = {}, provider: HistorySourceProvider = 'codex') {
    this.assertEnabled()
    this.assertEnabled(provider)
    // Background discovery must never fall back to browsing all projects or a manual import.
    if (options.recent) {
      if (!options.cwd || !isAbsolute(options.cwd) || options.path || options.includeArchived) {
        throw new HistoryReferenceError('history_workspace_required', 'Recent history requires a local project.')
      }
      options = { recent: true, cwd: resolve(options.cwd), limit: Math.min(options.limit ?? 20, 20) }
    }
    if (provider === 'claude-code' && options.recent) this.projectWatch ??= new ClaudeProjectWatch()
    const sessions = provider === 'opencode'
      ? await discoverOpenCodeSessions({ ...options, opencodeHome: this.options.opencodeHome })
      : provider === 'claude-code'
        ? await discoverClaudeSessions({ ...options, claudeHome: this.options.claudeHome }, this.projectWatch)
        : await discoverCodexSessions({ ...options, codexHome: this.options.codexHome })
    this.assertEnabled(provider)
    this.assertEnabled()
    return sessions
  }

  async preview(input: PreviewInput, provider: HistorySourceProvider = 'codex', signal?: AbortSignal) {
    this.assertEnabled()
    this.assertEnabled(provider)
    const path = sourcePath(input.path, provider)
    const result = await this.previewReader.read({ ...input, path }, provider, signal)
    this.assertEnabled()
    this.assertEnabled(provider)
    return result
  }

  async createBranch(raw: CreateReferenceBranchInput): Promise<{
    thread: ThreadRecord; reference: HistoryReference
  }> {
    this.assertEnabled()
    return this.commitBranch(CreateReferenceBranchSchema.parse(raw))
  }

  /** Host-only path: never accept a prepared descriptor or a native route from the branch API. */
  async createNativeBranch(reference: HistoryReference, idempotencyKey: string) {
    if (reference.provider !== 'codex' && reference.provider !== 'claude-code') throw new Error('Unsupported CLI')
    return this.commitBranch({ sourceProvider: reference.provider, referenceId: reference.id, idempotencyKey }, reference)
  }

  private async commitBranch(input: CreateReferenceBranchInput, native?: HistoryReference) {
    const sourceProvider = native?.provider ?? (input.referenceId ? (await this.requireReference(input.referenceId)).provider : input.sourceProvider ?? 'codex')
    this.assertEnabled(sourceProvider)
    const requestHash = historyKey(JSON.stringify(native ? { native: input } : input))
    return this.store.withLifecycleMutation(async () => {
      this.assertEnabled(sourceProvider)
      let reservation = await this.store.getReservation(input.idempotencyKey)
      if (reservation && reservation.requestHash !== requestHash) {
        throw new HistoryReferenceError('history_request_conflict',
          'This request ID was already used with different branch options.', 409)
      }
      if (reservation?.deleted) throw new HistoryReferenceError('history_branch_deleted',
        'The branch created by this request was deleted. Start a new branch request.', 409)
      if (!reservation) {
        const reference = native ?? await this.resolveBranchReference(input)
        this.assertEnabled(sourceProvider)
        const existing = await this.store.get(reference.id)
        const route = native ? { model: 'default', harnessId: sourceProvider, credentialMode: 'native-login' as const }
          : this.branchModel(input)
        const workspace = input.workspace?.trim() || reference.workspace
        if (!workspace || !isAbsolute(workspace)) {
          throw new HistoryReferenceError('history_workspace_required',
            'Choose an absolute workspace directory for this branch.')
        }
        // A user-selected equivalent snapshot can also repair its shared source location.
        await this.store.put(existing ? { ...existing, files: reference.files, ...(reference.provider === 'opencode' ? { source: reference.source } : {}), workspace: reference.workspace } : reference)
        reservation = {
          requestHash, referenceId: reference.id, threadId: `thr_${randomUUID()}`,
          request: {
            title: reference.title || 'History branch', workspace: resolve(workspace),
            ...route,
            agentSurface: 'code', mode: 'agent'
          }, completed: false
        }
        await this.store.saveReservation(input.idempotencyKey, reservation)
      }
      let thread = await this.options.threadService.getMetadata(reservation.threadId)
      if (!thread && reservation.completed) {
        throw new HistoryReferenceError('history_branch_deleted',
          'The branch created by this request was deleted. Start a new branch request.', 409)
      }
      const reference = await this.requireReference(reservation.referenceId)
      this.assertEnabled(sourceProvider)
      if (!thread) thread = await this.options.threadService.create(reservation.request!, {
        id: reservation.threadId, historyRefId: reference.id
      })
      if (thread.historyRefId !== reference.id) throw new HistoryReferenceError(
        'history_branch_conflict', 'The reserved branch no longer matches its history source.', 409)
      if (!reservation.completed) await this.store.saveReservation(input.idempotencyKey, {
        ...reservation, completed: true
      })
      return { thread, reference }
    })
  }

  private branchModel(input: CreateReferenceBranchInput) {
    const defaults = this.options.defaultModel()
    return { model: input.model ?? defaults.model, providerId: input.providerId ?? defaults.providerId,
      accountId: input.accountId ?? defaults.accountId }
  }

  /** Deletion is independent from the Labs switch and never touches source files. */
  async cleanupDeletedThread(threadId: string, referenceId?: string): Promise<void> {
    if (!referenceId) return
    await this.store.withMutation(async () => {
      const reservations = await this.store.reservations()
      for (const { key, value } of reservations) {
        if (value.referenceId !== referenceId || value.deleted) continue
        if (value.threadId === threadId) await this.store.tombstoneReservation(key, value)
      }
      // Only an explicit successful deletion retires a reservation. Missing thread metadata
      // can still be recovered from this host binding, including pre-snapshot empty branches.
      if (reservations.some(({ value }) => value.referenceId === referenceId &&
        value.threadId !== threadId && !value.deleted)) return
      const lookup = this.options.threadStore?.hasHistoryReference
      if (!lookup || await lookup.call(this.options.threadStore, referenceId)) return
      await this.store.remove(referenceId)
      invalidateCodexIndexCache(referenceId)
    })
  }

  async page(id: string, options: Parameters<typeof readHistoryPage>[1]) {
    this.assertEnabled()
    const page = await readHistoryPage(await this.requireReference(id), options)
    await this.requireReference(id)
    return page
  }

  async status(id: string) {
    this.assertEnabled()
    const page = await this.page(id, { threadId: `source:${id}`, limit: 1 })
    return { status: page.status, warnings: page.warnings }
  }

  async readForThread(threadId: string, input: Parameters<typeof readSourceHistory>[1] & {
    referenceId?: string
  }) {
    this.assertEnabled()
    const thread = await this.options.threadService.getMetadata(threadId)
    if (!thread?.historyRefId || (input.referenceId && input.referenceId !== thread.historyRefId)) {
      throw new HistoryReferenceError('history_reference_forbidden',
        'This history reference is not attached to the current thread.', 403)
    }
    const result = await readSourceHistory(await this.requireReference(thread.historyRefId), input)
    await this.requireReference(thread.historyRefId)
    if (this.options.threadStore) await classifyBorrowedGoogleHistory(this.options.threadStore, threadId, result)
    return result
  }

  async attachment(id: string, itemId: string, index: number) {
    this.assertEnabled()
    const attachment = await readHistoryAttachment(await this.requireReference(id), itemId, index)
    await this.requireReference(id)
    return attachment
  }

  async relink(id: string, path: string): Promise<HistoryReference> {
    this.assertEnabled()
    return this.store.withMutation(async () => {
      const current = await this.requireReference(id)
      const linked = await relinkHistoryReference(current, sourcePath(path, current.provider))
      this.assertEnabled(current.provider)
      const saved = await this.store.put({ ...linked, id: current.id })
      invalidateCodexIndexCache(current.id)
      return saved
    })
  }

  private async requireReference(id: string): Promise<HistoryReference> {
    const reference = await this.store.get(id)
    if (!reference) throw new HistoryReferenceError('history_reference_not_found',
      'The history reference was not found.', 404)
    this.assertEnabled(reference.provider)
    return reference
  }

  private async resolveBranchReference(input: CreateReferenceBranchInput): Promise<HistoryReference> {
    if (input.path) {
      try {
        if (input.sourceProvider === 'opencode') return await createOpenCodeReference(sourcePath(input.path, 'opencode'),
          input.sessionId, input.sourceKind, input.cutoffTurnId, input.cutoffVersion)
        const reference = await createHistoryReference(sourcePath(input.path), input.cutoffTurnId, input.sourceProvider ?? 'codex')
        // Compare the frozen prefix, not the file mtime. A later append is harmless.
        if (!input.cutoffVersion || input.cutoffVersion === reference.id) return reference
      } catch (error) {
        if (!input.cutoffVersion || !(error instanceof HistorySourceError)) throw error
      }
      throw new HistoryReferenceError('history_source_changed', 'The selected history changed. Refresh the preview.', 409)
    }
    const reference = await this.requireReference(input.referenceId!)
    if (input.sourceProvider && input.sourceProvider !== reference.provider) throw new HistoryReferenceError('history_source_mismatch', 'The source provider does not match the reference.')
    if (!input.cutoffTurnId || input.cutoffTurnId === reference.cutoffTurnId) {
      // Old descriptors stored only session_meta.cwd; derive the default from
      // the fixed cutoff again without changing any existing thread workspace.
      try { return await createHistorySubreference(reference, reference.cutoffTurnId) }
      catch (error) {
        throw new HistoryReferenceError('history_source_unavailable',
          error instanceof Error ? error.message : 'Relink the original history before creating a new branch.', 409)
      }
    }
    // Derive from the frozen prefix even when Codex later appends rollback/parent records.
    try {
      return await createHistorySubreference(reference, input.cutoffTurnId)
    } catch (error) {
      if (!(error instanceof HistorySourceError)) throw error
      throw new HistoryReferenceError(error.status === 'partial' ? 'history_cutoff_invalid' : 'history_source_unavailable',
        error.message, error.status === 'partial' ? 400 : 409)
    }
  }
}

function sourcePath(path: string, provider: HistorySourceProvider = 'codex'): string {
  if (!isAbsolute(path) || (provider !== 'opencode' && !/\.jsonl(?:\.zst)?$/iu.test(path))) {
    throw new HistoryReferenceError('history_path_invalid', 'Select an absolute source .jsonl or .jsonl.zst path.')
  }
  return resolve(path)
}
