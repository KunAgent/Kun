import { MemoryScope } from '../../contracts/memory.js'
import type { MemoryStore } from '../../memory/memory-store.js'
import { memoryInScope } from '../../memory/memory-ranking.js'
import { resolveMemoryProjectAccess } from '../../memory/memory-project-identity.js'
import { buildMemoryTopicIndex, buildProjectKnowledgeIndex, MEMORY_TOPIC_INDEX_MAX_RECORDS } from '../../memory/memory-topic-index.js'
import { defineMemoryTool } from './memory-tool-access.js'
import { fitsMemoryToolOutput, MEMORY_READ_NOTICE } from './memory-tool-output.js'

const MEMORY_TOPIC_SCAN_LIMIT = 500

/** Derived discovery only. Canonical records and normal read authorization remain authoritative. */
export function buildMemoryTopicsTool(store: MemoryStore) {
  return defineMemoryTool(store, {
    name: 'memory_topics',
    description: 'Discover project knowledge sections and a compact topic index from a bounded window of active visible memories. ' +
      'Use the returned memory IDs with memory_read; use memory_list to enumerate beyond this window. ' +
      'Topic counts are window-local, not global totals.',
    inputSchema: {
      type: 'object', properties: { scope: { type: 'string', enum: MemoryScope.options } },
      additionalProperties: false
    },
    sideEffect: 'read-only',
    policy: 'auto',
    execute: async (args, context) => {
      const scope = MemoryScope.optional().safeParse(args.scope)
      if (!scope.success) return { output: { error: 'invalid scope' }, isError: true }
      const access = await resolveMemoryProjectAccess({ workspace: context.workspace })
      const allowedScopes = context.memoryPolicy.scopes
      const scopes = MemoryScope.options.filter(entry => allowedScopes.includes(entry) && (!scope.data || entry === scope.data))
      const rows = await store.list({ ...access, scopes, limit: MEMORY_TOPIC_SCAN_LIMIT })
      const records = rows.filter((record) => memoryInScope(record, access, allowedScopes) &&
        (args.scope === undefined || record.scope === args.scope))
      const index = buildMemoryTopicIndex(records, access)
      const output = {
        notice: MEMORY_READ_NOTICE,
        derived: true,
        canonicalDigest: index.canonicalDigest,
        projectKnowledge: buildProjectKnowledgeIndex(records, access),
        topics: [] as typeof index.topics,
        truncated: index.truncated || rows.length >= MEMORY_TOPIC_SCAN_LIMIT,
        scanLimit: MEMORY_TOPIC_SCAN_LIMIT,
        indexedRecordLimit: MEMORY_TOPIC_INDEX_MAX_RECORDS,
        countScope: 'bounded-active-window'
      }
      for (const topic of index.topics) {
        if (!fitsMemoryToolOutput({ ...output, topics: [...output.topics, topic], truncated: true })) {
          output.truncated = true
          break
        }
        output.topics.push(topic)
      }
      return { output }
    }
  })
}
