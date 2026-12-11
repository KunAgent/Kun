import { FAST_CONTEXT_TOOL_NAME } from '../adapters/tool/fast-context-tool-provider.js'
import type { ToolResultTurnItem, TurnItem } from '../contracts/items.js'
import type { TurnService } from '../services/turn-service.js'

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function hasChildId(output: unknown): boolean {
  if (!isPlainRecord(output)) return false
  return Boolean(
    nonEmptyString(output.childId) ||
    (isPlainRecord(output.child) && nonEmptyString(output.child.childId))
  )
}

function withBridgedHarnessMeta(
  meta: unknown,
  harnessId: string | undefined
): Record<string, unknown> | undefined {
  const normalized = nonEmptyString(harnessId)
  if (!normalized) return isPlainRecord(meta) ? meta : undefined
  return { ...(isPlainRecord(meta) ? meta : {}), bridgedHarnessId: normalized }
}

function itemStatusFor(
  item: ToolResultTurnItem,
  fallback: ToolResultTurnItem['status']
): ToolResultTurnItem['status'] {
  if (isPlainRecord(item.output)) {
    if (item.output.status === 'completed') return 'completed'
    if (item.output.status === 'failed') return 'failed'
    if (item.output.status === 'aborted') return 'aborted'
  }
  return fallback
}

/**
 * Mirrors live `fast_context` progress updates (including `childId`, queued/running
 * transitions, and task pack) onto one canonical parent-turn `tool_result` item so
 * MCP/ACP clients can stream child steps before the bridged tool call returns.
 * Errors occurring before a child thread starts are intentionally left unrecorded
 * so the caller's wrapper item surfaces the rejection directly.
 */
export function createBridgedFastContextTracker(input: {
  toolName: string
  recordResultItemTools?: ReadonlySet<string>
  threadId: string
  turnId: string
  callId: string
  harnessId?: string
  turns: Pick<TurnService, 'applyItem' | 'updateItem'>
  nextId: () => string
  nowIso: () => string
}): {
  onUpdate?: (item: TurnItem) => Promise<void> | void
  finalize(item: ToolResultTurnItem): Promise<boolean>
  failThrown(aborted: boolean, error: unknown): Promise<void>
} {
  const enabled =
    input.toolName === FAST_CONTEXT_TOOL_NAME &&
    input.recordResultItemTools?.has(input.toolName) === true
  if (!enabled) {
    return {
      finalize: async () => false,
      failThrown: async () => undefined
    }
  }

  let itemId: string | undefined
  let applied = false
  let acceptingUpdates = true
  let lastOutput: unknown
  let pending: Promise<void> = Promise.resolve()

  const ensureItemId = (): string => {
    itemId ??= `item_toolresult_${input.turnId}_${input.callId}_${input.nextId()}`
    return itemId
  }

  const upsert = async (item: ToolResultTurnItem, status: ToolResultTurnItem['status']): Promise<void> => {
    const id = ensureItemId()
    const meta = withBridgedHarnessMeta(item.meta, input.harnessId)
    if (applied) {
      const updated = await input.turns.updateItem(input.threadId, id, {
        output: item.output,
        isError: item.isError,
        status,
        ...(item.finishedAt ? { finishedAt: item.finishedAt } : {}),
        ...(meta ? { meta } : {})
      } as Partial<TurnItem>)
      if (updated !== null) return
    }
    await input.turns.applyItem(input.threadId, {
      ...item,
      id,
      status,
      ...(meta ? { meta } : {})
    })
    applied = true
  }

  const onUpdate = (item: TurnItem): Promise<void> | void => {
    if (!acceptingUpdates || item.kind !== 'tool_result') return
    lastOutput = item.output
    const step = pending.then(async () => {
      if (!acceptingUpdates) return
      await upsert(item, itemStatusFor(item, 'running'))
    })
    pending = step.catch(() => undefined)
    return step
  }

  const finalize = async (item: ToolResultTurnItem): Promise<boolean> => {
    acceptingUpdates = false
    await pending
    if (item.isError && !applied && !hasChildId(item.output)) return false
    await upsert(item, itemStatusFor(item, item.status))
    return true
  }

  const failThrown = async (aborted: boolean, error: unknown): Promise<void> => {
    acceptingUpdates = false
    await pending
    if (!applied || !itemId) return
    const status = aborted ? 'aborted' : 'failed'
    const message = error instanceof Error ? error.message : String(error)
    const output = isPlainRecord(lastOutput)
      ? {
          ...lastOutput,
          status,
          error: message,
          ...(isPlainRecord(lastOutput.child) ? { child: { ...lastOutput.child, status } } : {})
        }
      : { status, launcher: FAST_CONTEXT_TOOL_NAME, error: message }
    const meta = withBridgedHarnessMeta(undefined, input.harnessId)
    await input.turns
      .updateItem(input.threadId, itemId, {
        output,
        isError: true,
        status,
        finishedAt: input.nowIso(),
        ...(meta ? { meta } : {})
      } as Partial<TurnItem>)
      .catch(() => undefined)
  }

  return { onUpdate, finalize, failThrown }
}
