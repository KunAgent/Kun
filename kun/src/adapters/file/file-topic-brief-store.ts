import { createHash } from 'node:crypto'
import { mkdir, readFile, rm } from 'node:fs/promises'
import { resolve } from 'node:path'
import {
  TOPIC_BRIEF_DOCUMENT_VERSION,
  TopicBriefDocumentSchema,
  type TopicBriefDocument
} from '../../contracts/topic-brief.js'
import { withFileMutationQueue } from '../tool/file-mutation-queue.js'
import { atomicWriteFile } from './atomic-write.js'
import { isPathBelowDirectory } from './path-containment.js'

export class TopicBriefRevisionConflictError extends Error {
  override name = 'TopicBriefRevisionConflictError'
  constructor(
    readonly expectedRevision: number,
    readonly actualRevision: number
  ) {
    super(`topic brief revision conflict: expected ${expectedRevision}, got ${actualRevision}`)
  }
}

export type FileTopicBriefStoreOptions = {
  dataDir: string
  nowIso?: () => string
}

export class FileTopicBriefStore {
  private readonly rootDir: string
  private readonly nowIso: () => string
  private readonly cache = new Map<string, TopicBriefDocument>()

  constructor(options: FileTopicBriefStoreOptions) {
    this.rootDir = resolve(options.dataDir, 'topic-briefs')
    this.nowIso = options.nowIso ?? (() => new Date().toISOString())
  }

  peekCached(threadId: string): TopicBriefDocument | undefined {
    const cached = this.cache.get(threadId)
    return cached ? structuredClone(cached) : undefined
  }

  async read(threadId: string): Promise<TopicBriefDocument> {
    const path = this.documentPath(threadId)
    const doc = await withFileMutationQueue(path, () => this.readUnlocked(threadId, path))
    this.remember(threadId, doc)
    return doc
  }

  async mutate(
    threadId: string,
    update: (current: TopicBriefDocument) => TopicBriefDocument,
    expectedRevision?: number
  ): Promise<TopicBriefDocument> {
    const path = this.documentPath(threadId)
    return withFileMutationQueue(path, async () => {
      const current = await this.readUnlocked(threadId, path)
      if (expectedRevision !== undefined && current.revision !== expectedRevision) {
        throw new TopicBriefRevisionConflictError(expectedRevision, current.revision)
      }
      const now = this.nowIso()
      const candidate = TopicBriefDocumentSchema.parse({
        ...update(structuredClone(current)),
        version: TOPIC_BRIEF_DOCUMENT_VERSION,
        threadId,
        revision: current.revision + 1,
        createdAt: current.createdAt,
        updatedAt: now
      })
      await mkdir(this.rootDir, { recursive: true, mode: 0o700 })
      await atomicWriteFile(path, JSON.stringify(candidate), {
        durable: true,
        allowDirectWriteFallback: false
      })
      this.remember(threadId, candidate)
      return candidate
    })
  }

  async delete(threadId: string): Promise<void> {
    const path = this.documentPath(threadId)
    this.cache.delete(threadId)
    await withFileMutationQueue(path, async () => {
      await rm(path, { force: true })
    })
  }

  private remember(threadId: string, doc: TopicBriefDocument): void {
    this.cache.delete(threadId)
    this.cache.set(threadId, doc)
    while (this.cache.size > 256) {
      const oldest = this.cache.keys().next().value as string | undefined
      if (!oldest) break
      this.cache.delete(oldest)
    }
  }

  private async readUnlocked(threadId: string, path: string): Promise<TopicBriefDocument> {
    let raw: string
    try {
      raw = await readFile(path, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') {
        return emptyTopicBrief(threadId, this.nowIso())
      }
      throw error
    }
    try {
      const parsed = TopicBriefDocumentSchema.parse(JSON.parse(raw))
      return parsed.threadId === threadId ? parsed : emptyTopicBrief(threadId, this.nowIso())
    } catch {
      return emptyTopicBrief(threadId, this.nowIso())
    }
  }

  private documentPath(threadId: string): string {
    const hash = createHash('sha256').update(threadId).digest('hex').slice(0, 32)
    const path = resolve(this.rootDir, `${hash}.json`)
    if (!isPathBelowDirectory(this.rootDir, path)) {
      throw new Error('topic brief path escapes the runtime data directory')
    }
    return path
  }
}

export function emptyTopicBrief(threadId: string, now: string): TopicBriefDocument {
  return {
    version: TOPIC_BRIEF_DOCUMENT_VERSION,
    threadId,
    revision: 0,
    autopilot: false,
    goal: '',
    progress: '',
    next: '',
    waitingOnYou: [],
    recentCompleted: [],
    compactionCount: 0,
    createdAt: now,
    updatedAt: now
  }
}
