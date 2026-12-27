import type { CapabilityToolProvider } from './capability-registry.js'
import { defineMemoryTool, scopedMemory } from './memory-tool-access.js'
import { buildMemoryTimelineTools } from './memory-timeline-tools.js'
import { buildMemoryReadTools } from './memory-read-tools.js'
import type { MemoryStore } from '../../memory/memory-store.js'
import { MemoryCreateRequest, MemoryUpdateRequest, type MemoryRecord } from '../../contracts/memory.js'

const notFound = () => ({ output: { error: 'memory not found' }, isError: true })

// Never spread a canonical record: even a tombstone can retain its body and prior snapshots.
function receipt({ id, revision, scope, deletedAt }: MemoryRecord) {
  return { output: { memory: { id, revision, scope, ...(deletedAt ? { deletedAt } : {}) } } }
}

const memoryTypeSchema = {
  type: 'string',
  enum: ['fact', 'preference', 'decision', 'episode', 'relationship', 'insight']
}

const memorySourceSchema = {
  type: 'object',
  properties: {
    id: { type: 'string', minLength: 1, maxLength: 128 },
    kind: { type: 'string', enum: ['user', 'tool', 'inference', 'file', 'web', 'imported', 'legacy'] },
    threadId: { type: 'string', minLength: 1, maxLength: 256 },
    turnId: { type: 'string', minLength: 1, maxLength: 256 },
    itemId: { type: 'string', minLength: 1, maxLength: 256 },
    locator: { type: 'string', minLength: 1, maxLength: 1_024 },
    excerpt: { type: 'string', minLength: 1, maxLength: 512 },
    contentHash: { type: 'string', minLength: 1, maxLength: 128 },
    trust: { type: 'string', enum: ['explicit-user', 'observed', 'inferred', 'imported', 'legacy'] }
  },
  required: ['kind', 'trust'],
  additionalProperties: false
}

const memorySourcesSchema = {
  type: 'array',
  maxItems: 8,
  items: memorySourceSchema
}

const nullableDateTimeSchema = {
  anyOf: [{ type: 'string', format: 'date-time' }, { type: 'null' }]
}

const memoryAuthoritySchema = {
  type: 'string',
  enum: ['reference', 'directive'],
  description:
    "'directive' turns the memory into a standing rule injected every turn; it always needs explicit user approval."
}

export function buildMemoryToolProviders(store: MemoryStore | undefined): CapabilityToolProvider[] {
  if (!store) return []
  return [{
    id: 'memory',
    kind: 'memory',
    enabled: true,
    available: true,
    effects: {
      network: false,
      externalWrite: false,
      processExecution: false,
      guiAutomation: false
    },
    tools: [
      defineMemoryTool(store, {
        name: 'memory_create',
        description: 'Create a long-term memory after explicit user approval. Returns a receipt only.',
        inputSchema: {
          type: 'object',
          properties: {
            content: { type: 'string' },
            scope: { type: 'string', enum: ['user', 'workspace', 'project'] },
            tags: { type: 'array', items: { type: 'string' } },
            type: memoryTypeSchema,
            authority: memoryAuthoritySchema,
            confidence: { type: 'number', minimum: 0, maximum: 1 },
            importance: { type: 'number', minimum: 0, maximum: 1 },
            observedAt: { type: 'string', format: 'date-time' },
            validFrom: { type: 'string', format: 'date-time' },
            validTo: { type: 'string', format: 'date-time' },
            sources: memorySourcesSchema,
            ttlDays: { type: 'number', minimum: 1, description: 'Optional lifetime in days.' },
            supersedes: { type: 'string', description: 'Optional memory id replaced by this memory.' },
            supersedesExpectedRevision: {
              type: 'integer', minimum: 1,
              description: 'Required with supersedes. Use the revision returned by memory_read.'
            }
          },
          required: ['content'],
          additionalProperties: false
        },
        policy: 'on-request',
        // A directive becomes a user-authority instruction, so creating one is
        // always a human decision — even under auto + danger-full-access.
        requiresExplicitApproval: (call) => call.arguments?.authority === 'directive',
        requiresApprovalInFullAccess: true,
        execute: async (args, context) => {
          if (hasOwn(args, 'consolidation') || hasHostOnlySourceFields(args.sources)) return invalidArguments('create', [
            { path: ['sources'], message: 'tool arguments cannot assert host evidence or consolidation fields' }
          ])
          const content = typeof args.content === 'string' ? args.content.trim() : ''
          if (!content) return { output: { error: 'content is required' }, isError: true }
          let ttlMs: number | undefined
          if (hasOwn(args, 'ttlDays')) {
            if (typeof args.ttlDays !== 'number' || !Number.isFinite(args.ttlDays) || args.ttlDays <= 0) {
              return invalidArguments('create', [{ path: ['ttlDays'], message: 'ttlDays must be a positive number' }])
            }
            ttlMs = Math.round(args.ttlDays * 24 * 60 * 60 * 1_000)
          }
          const parsed = MemoryCreateRequest.safeParse({
            content,
            scope: args.scope ?? 'workspace',
            workspace: context.workspace,
            ...(args.scope === 'project' ? { project: context.workspace } : {}),
            sourceThreadId: context.threadId,
            sourceTurnId: context.turnId,
            provenance: { kind: 'user', turnId: context.turnId, origin: 'memory_create' },
            tags: args.tags ?? [],
            ...(ttlMs !== undefined ? { ttlMs } : {}),
            ...optionalArgument(args, 'authority'),
            ...optionalArgument(args, 'supersedes', (value) => typeof value === 'string' ? value.trim() : value),
            ...optionalArgument(args, 'supersedesExpectedRevision'),
            ...optionalArgument(args, 'type'),
            ...optionalArgument(args, 'confidence'),
            ...optionalArgument(args, 'importance'),
            ...optionalArgument(args, 'observedAt'),
            ...optionalArgument(args, 'validFrom'),
            ...optionalArgument(args, 'validTo'),
            ...optionalArgument(args, 'sources')
          })
          if (!parsed.success) return invalidArguments('create', parsed.error.issues)
          if (parsed.data.supersedes && parsed.data.supersedesExpectedRevision === undefined) {
            return invalidArguments('create', [{ path: ['supersedesExpectedRevision'],
              message: 'replacing a memory requires supersedesExpectedRevision; read the current memory first' }])
          }
          if (!context.memoryPolicy.scopes.includes(parsed.data.scope ?? 'workspace')) {
            return { output: { error: 'memory scope unavailable' }, isError: true }
          }
          if (parsed.data.supersedes) {
            const prior = await scopedMemory(store, parsed.data.supersedes, context)
            if (!prior || prior.deletedAt || prior.scope !== parsed.data.scope) return notFound()
          }
          return receipt(await store.create(parsed.data))
        }
      }),
      defineMemoryTool(store, {
        name: 'memory_update',
        description: 'Update or disable an existing long-term memory. Returns a receipt only.',
        inputSchema: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            expectedRevision: { type: 'integer', minimum: 1 },
            content: { type: 'string' },
            tags: { type: 'array', items: { type: 'string' } },
            type: memoryTypeSchema,
            authority: memoryAuthoritySchema,
            confidence: { type: 'number', minimum: 0, maximum: 1 },
            importance: { type: 'number', minimum: 0, maximum: 1 },
            observedAt: { type: 'string', format: 'date-time' },
            validFrom: nullableDateTimeSchema,
            validTo: nullableDateTimeSchema,
            expiresAt: nullableDateTimeSchema,
            sources: memorySourcesSchema,
            disabled: { type: 'boolean' }
          },
          required: ['id'],
          additionalProperties: false
        },
        policy: 'on-request',
        requiresExplicitApproval: (call) => call.arguments?.authority === 'directive',
        requiresApprovalInFullAccess: true,
        execute: async (args, context) => {
          if (hasOwn(args, 'consolidation') || hasHostOnlySourceFields(args.sources)) return invalidArguments('update', [
            { path: ['sources'], message: 'tool arguments cannot assert host evidence or consolidation fields' }
          ])
          const id = typeof args.id === 'string' ? args.id.trim() : ''
          if (!id) return { output: { error: 'id is required' }, isError: true }
          const patch = {
            ...optionalArgument(args, 'content'),
            ...optionalArgument(args, 'tags'),
            ...optionalArgument(args, 'type'),
            ...optionalArgument(args, 'authority'),
            ...optionalArgument(args, 'confidence'),
            ...optionalArgument(args, 'importance'),
            ...optionalArgument(args, 'observedAt'),
            ...optionalArgument(args, 'validFrom'),
            ...optionalArgument(args, 'validTo'),
            ...optionalArgument(args, 'expiresAt'),
            ...optionalArgument(args, 'sources'),
            ...optionalArgument(args, 'disabled')
          }
          if (Object.keys(patch).length === 0) {
            return invalidArguments('update', [{ path: [], message: 'at least one update field is required' }])
          }
          const existing = await scopedMemory(store, id, context)
          if (!existing || existing.deletedAt) return notFound()
          if (existing.timelineManaged && touchesDirectiveEffect(patch)) {
            return { output: { error: 'Use memory_propose_change for timeline values.' }, isError: true }
          }
          const parsed = MemoryUpdateRequest.safeParse({
            ...patch, expectedRevision: args.expectedRevision ?? existing.revision
          })
          if (!parsed.success) return invalidArguments('update', parsed.error.issues)
          // Rewriting, re-enabling, or re-timing an existing directive changes
          // what is injected as a user instruction, so it must repeat the
          // explicit user approval by carrying authority='directive'.
          if (patch.authority === undefined && touchesDirectiveEffect(patch)) {
            if (existing.authority === 'directive') {
              return {
                output: { error: 'updating a directive requires authority=directive' },
                isError: true
              }
            }
          }
          return receipt(await store.update(id, parsed.data, { workspace: context.workspace }))
        }
      }),
      defineMemoryTool(store, {
        name: 'memory_delete',
        description: 'Forget a long-term memory by writing a tombstone. Returns a receipt only, not proof of physical erasure.',
        inputSchema: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            expectedRevision: { type: 'integer', minimum: 1 }
          },
          required: ['id'],
          additionalProperties: false
        },
        policy: 'on-request',
        execute: async (args, context) => {
          if (typeof args.id !== 'string') return { output: { error: 'id is required' }, isError: true }
          const access = { workspace: context.workspace }
          const current = await scopedMemory(store, args.id, context)
          if (!current) return notFound()
          if (args.expectedRevision !== undefined && (typeof args.expectedRevision !== 'number' ||
            !Number.isSafeInteger(args.expectedRevision) || args.expectedRevision < 1)) {
            return { output: { error: 'invalid expected revision' }, isError: true }
          }
          if (current.deletedAt) return receipt(current)
          if (!store.lifecycle) return { output: { error: 'revisioned memory deletion is unavailable' }, isError: true }
          const result = await store.lifecycle(args.id, {
            action: 'forget', expectedRevision: typeof args.expectedRevision === 'number' ? args.expectedRevision : current.revision
          }, access)
          return result.memory?.deletedAt ? receipt(result.memory) : notFound()
        }
      }),
      ...buildMemoryReadTools(store),
      ...buildMemoryTimelineTools(store)
    ]
  }]
}

/**
 * Fields that change a directive's text or bring it back into effect. Disabling
 * (`disabled: true`) and demoting (`authority: 'reference'`) only remove a rule
 * and stay available under the ordinary memory approval policy.
 */
const DIRECTIVE_EFFECT_FIELDS = ['content', 'expiresAt', 'validFrom', 'validTo'] as const

function touchesDirectiveEffect(patch: Record<string, unknown>): boolean {
  return DIRECTIVE_EFFECT_FIELDS.some((key) => hasOwn(patch, key)) || patch.disabled === false
}

function hasOwn(value: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key)
}

/** The host does not JSON-schema-validate execute arguments; enforce the evidence boundary here. */
function hasHostOnlySourceFields(value: unknown): boolean {
  if (!Array.isArray(value)) return false
  const allowed = new Set(Object.keys(memorySourceSchema.properties))
  return value.some((source) => source && typeof source === 'object' &&
    Object.keys(source).some((key) => !allowed.has(key)))
}

function optionalArgument(
  args: Record<string, unknown>,
  key: string,
  normalize: (value: unknown) => unknown = (value) => value
): Record<string, unknown> {
  return hasOwn(args, key) ? { [key]: normalize(args[key]) } : {}
}

function invalidArguments(
  operation: 'create' | 'update',
  issues: readonly { path: PropertyKey[]; message: string }[]
) {
  return {
    output: {
      error: `invalid memory ${operation} arguments`,
      issues: issues.map((issue) => ({ path: issue.path.map(String).join('.'), message: issue.message }))
    },
    isError: true
  }
}
