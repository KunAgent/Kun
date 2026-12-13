import { readToolPresentation } from '../../agent/tool-presentation'
import type { ChatBlock, ToolBlock } from '../../agent/types'
import type { ToolPresentationState } from '@shared/tool-presentation'

export type TrajectoryStep = { id: string; state: ToolPresentationState | 'context' }
export type TrajectoryGroup = { steps: TrajectoryStep[]; batch?: string; settled: boolean }

const MAX_LANES = 4
const TRUNK = 9
const LANE = 11
export const LIVE_RAIL_WIDTH = TRUNK * 2 + MAX_LANES * LANE

function batchOf(block: ChatBlock): string | undefined {
  const id = block.kind === 'tool' ? block.meta?.parallelBatchId : undefined
  return typeof id === 'string' && id.trim() ? id : undefined
}

/** Never infer concurrency from adjacent tools, timestamps or an SSE delivery batch. */
export function trajectoryGroups(blocks: readonly ChatBlock[]): TrajectoryGroup[] {
  const groups: TrajectoryGroup[] = []
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i]
    const batch = batchOf(block)
    const previous = groups.at(-1)
    const state = block.kind === 'tool' ? readToolPresentation(block).state : 'context'
    const settled = state !== 'running' && state !== 'pending'
    const step: TrajectoryStep = { id: block.id, state }
    if (batch && previous?.batch === batch && block.turnId === blocks[i - 1].turnId) {
      previous.steps.push(step)
      previous.settled &&= settled
    } else {
      groups.push({ steps: [step], batch, settled })
    }
  }
  return groups
}

/** Keep the running batch in view even if the model queued many more calls. */
export function recentTrajectoryTools(blocks: readonly ChatBlock[]): ToolBlock[] {
  const tools = blocks.filter((block): block is ToolBlock => block.kind === 'tool')
  if (tools.length <= MAX_LANES) return tools
  let end = tools.length
  while (end && readToolPresentation(tools[end - 1]).state === 'pending') end--
  // A queued call must not push a full batch out of view just as it joins.
  end = Math.max(MAX_LANES, end)
  let start = end - MAX_LANES
  // Drop a partially clipped older fork rather than misrepresent it as serial.
  const batch = batchOf(tools[start])
  if (batch && start && batchOf(tools[start - 1]) === batch) {
    while (start < end && batchOf(tools[start]) === batch) start++
  }
  return tools.slice(start === end ? end - MAX_LANES : start, end)
}

export function trajectoryWidth(groups: TrajectoryGroup[]): number {
  let lanes = 0
  for (const group of groups) {
    if (group.steps.length > 1) lanes = Math.max(lanes, group.steps.length)
  }
  return TRUNK * 2 + Math.min(lanes, MAX_LANES) * LANE
}

export type TrajectoryNode = TrajectoryStep & {
  x: number
  y: number
  lane: number
  fork?: string
  wire: string
  merge?: string
  delay: number
  mergeDelay: number
}

/** All coordinates are layout pixels. Only mounted rows contribute geometry. */
export function layoutTrajectory(groups: TrajectoryGroup[], centers: Map<string, number>): TrajectoryNode[] {
  const nodes: TrajectoryNode[] = []
  let cursor: number | undefined
  for (const { steps, settled, batch } of groups) {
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
    const forkEnd = Math.min(first, start + 25)
    const bend = (start + forkEnd) / 2
    const join = last + 12
    for (const [i, step] of steps.entries()) {
      const y = centers.get(step.id)
      if (y === undefined) continue
      // A clipped sibling at the edge of the virtual window still owns its lane.
      const lane = parallel ? 1 + i % MAX_LANES : 0
      const x = TRUNK + lane * LANE
      const wire = parallel
        ? `M${TRUNK} ${start} C${TRUNK} ${bend} ${x} ${bend} ${x} ${forkEnd} V${y}`
        : `M${TRUNK} ${start} V${y}`
      const merge = parallel && settled
        ? `M${x} ${y} V${last} C${x} ${last + 8} ${TRUNK} ${join - 8} ${TRUNK} ${join}`
        : undefined
      nodes.push({
        ...step, x, y, lane, wire, merge, fork: parallel ? batch : undefined,
        delay: Math.max(0, lane - 1) * 50,
        mergeDelay: (Math.min(steps.length, MAX_LANES) - lane) * 55
      })
    }
    // A later pending call can already be visible before the current batch finishes.
    // Do not draw a connection from a join that does not exist yet.
    cursor = parallel ? (settled ? join : undefined) : last + (steps[0].state === 'context' ? 2 : 4)
  }
  return nodes
}
