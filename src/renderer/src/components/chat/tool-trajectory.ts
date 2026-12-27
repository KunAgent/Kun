import { readToolPresentation } from '../../agent/tool-presentation'
import type { ChatBlock, ToolBlock } from '../../agent/types'
import type { ToolPresentationState } from '@shared/tool-presentation'

export type TrajectoryStep = { id: string; state: ToolPresentationState | 'context'; side: boolean }
export type TrajectoryGroup = { steps: TrajectoryStep[]; batch?: string; settled: boolean; continuation?: boolean }

const MAX_LANES = 4
const TRUNK = 9
const LANE = 11
const SIDE_OFFSET = 2 * LANE
export const LIVE_RAIL_WIDTH = TRUNK * 2 + MAX_LANES * LANE

function batchOf(block: ChatBlock): string | undefined {
  const id = block.kind === 'tool' ? block.meta?.parallelBatchId : undefined
  return typeof id === 'string' && id.trim() ? id : undefined
}

// The early ready event uses a running placeholder. Its runtimeStatus can
// survive the merge, but a real tool item also carries sourceItemKind.
export function trajectoryState(tool: ToolBlock): ToolPresentationState {
  const meta = tool.meta
  if (meta?.runtimeStatus === 'tool_call_ready' && !meta.sourceItemKind && !meta.toolPresentation) return 'pending'
  return readToolPresentation(tool).state
}

/** Never infer concurrency from adjacent tools, timestamps or an SSE delivery batch. */
export function trajectoryGroups(blocks: readonly ChatBlock[]): TrajectoryGroup[] {
  const groups: TrajectoryGroup[] = []
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i]
    const batch = batchOf(block)
    const previous = groups.at(-1)
    const state = block.kind === 'tool' ? trajectoryState(block) : 'context'
    const settled = state !== 'running' && state !== 'pending'
    // Only dispatched serial tools leave the axis. Keep one group per row so
    // virtualized gaps break the wire, even inside a long run of commands.
    const side = !batch && block.kind === 'tool' && state !== 'pending' && !block.meta?.toolCallSuppressed &&
      typeof block.meta?.callId === 'string' && !!block.meta.callId.trim()
    const step: TrajectoryStep = { id: block.id, state, side }
    if (batch && previous?.batch === batch && block.turnId === blocks[i - 1].turnId) {
      previous.steps.push(step)
      previous.settled &&= settled
    } else {
      const continuation = side && previous?.steps[0].side && previous.settled && block.turnId === blocks[i - 1].turnId
      groups.push({ steps: [step], batch, settled, continuation })
    }
  }
  return groups
}

/** Keep the running batch in view even if the model queued many more calls. */
export function recentTrajectoryTools(blocks: readonly ChatBlock[]): ToolBlock[] {
  const tools = blocks.filter((block): block is ToolBlock => block.kind === 'tool')
  if (!tools.length) return []
  // Reserve space for a running batch before filling spare lanes from the queue.
  let end = tools.length
  while (end && trajectoryState(tools[end - 1]) === 'pending') end--
  let start = Math.max(0, end - MAX_LANES)
  // Drop a partially clipped older fork rather than misrepresent it as serial.
  const batch = batchOf(tools[start])
  if (batch && start && batchOf(tools[start - 1]) === batch) {
    while (start < end && batchOf(tools[start]) === batch) start++
  }
  // The disclosure already recaps completed work. Filter *after* clipping so
  // a quiet turn cannot bring back a stale fork. Keep real batches together.
  const recent = tools.slice(start === end ? Math.max(0, end - MAX_LANES) : start, end).filter((tool) =>
    batchOf(tool) || tool.meta?.toolCallSuppressed || trajectoryState(tool) !== 'completed'
  )
  return recent.concat(tools.slice(end, end + MAX_LANES - recent.length))
}

export function trajectoryWidth(groups: TrajectoryGroup[]): number {
  let offset = 0
  for (const { steps } of groups) {
    if (steps.length > 1) offset = Math.max(offset, Math.min(steps.length, MAX_LANES) * LANE)
    else if (steps[0].side) offset = Math.max(offset, SIDE_OFFSET)
  }
  return TRUNK * 2 + offset
}

export type TrajectoryNode = TrajectoryStep & {
  x: number
  y: number
  lane: number
  fork?: string
  trunk?: string
  wire: string
  merge?: string
  delay: number
  mergeDelay: number
}

/** All coordinates are layout pixels. Only mounted rows contribute geometry. */
export function layoutTrajectory(groups: TrajectoryGroup[], centers: Map<string, number>): TrajectoryNode[] {
  const nodes: TrajectoryNode[] = []
  let cursor: number | undefined
  for (const [index, { steps, settled, batch, continuation }] of groups.entries()) {
    const visible = steps.filter((step) => centers.has(step.id))
    if (!visible.length) {
      // A virtualized gap must never produce a stroke across thousands of pixels.
      cursor = undefined
      continue
    }
    const first = centers.get(visible[0].id)!
    const last = centers.get(visible[visible.length - 1].id)!
    const start = cursor ?? Math.max(1, first - 14)
    const parallel = steps.length > 1
    const side = steps[0].side
    // A serial run bends out once, grows down the side and returns only at
    // its real end. Never invent a new bend at a virtual window boundary.
    const extend = groups[index + 1]?.continuation
    const split = side ? Math.max(start, first - 14) : start
    const forkEnd = Math.min(first, split + 25)
    const bend = (split + forkEnd) / 2
    const join = last + (side ? 14 : 12)
    const joinBend = (last + join) / 2
    for (const [i, step] of steps.entries()) {
      const y = centers.get(step.id)
      if (y === undefined) continue
      // A clipped sibling at the edge of the virtual window still owns its lane.
      const lane = parallel ? 1 + i % MAX_LANES : 0
      const x = TRUNK + (side ? SIDE_OFFSET : lane * LANE)
      const trunk = side ? `M${TRUNK} ${start} V${settled && !extend ? join : y}` : undefined
      const wire = parallel || (side && !continuation)
        ? `M${TRUNK} ${split} C${TRUNK} ${bend} ${x} ${bend} ${x} ${forkEnd} V${y}`
        : `M${x} ${continuation && cursor !== undefined ? start + 4 : start} V${y}`
      const merge = (parallel || side) && settled && !extend
        ? `M${x} ${y} V${last} C${x} ${joinBend} ${TRUNK} ${joinBend} ${TRUNK} ${join}`
        : undefined
      nodes.push({
        ...step, x, y, lane, trunk, wire, merge, fork: parallel ? batch : undefined,
        delay: Math.max(0, lane - 1) * 50,
        mergeDelay: parallel ? (Math.min(steps.length, MAX_LANES) - lane) * 55 : 0
      })
    }
    // A later pending call can already be visible before the current batch finishes.
    // Do not draw a connection from a join that does not exist yet.
    if (extend) cursor = last
    else if (parallel || side) cursor = settled ? join : undefined
    else cursor = last + (steps[0].state === 'context' ? 2 : 4)
  }
  return nodes
}
