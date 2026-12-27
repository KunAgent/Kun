import { useContext, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactElement, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { ChatBlock } from '../../agent/types'
import { bodyZoom, toLayoutPx } from '../../lib/body-zoom'
import { TimelineRowsLayoutContext } from './TimelineVirtualList'
import { TimelineRowStateContext } from './timeline-row-state'
import { builtInToolLabel, toolNameForBlock } from './message-timeline-process-detail'
import { processBlockIcon } from './message-timeline-process-summary'
import { summarizeToolLiveAction, xGrokActionKey } from './message-timeline-tool-action'
import {
  LIVE_RAIL_WIDTH, layoutTrajectory, recentTrajectoryTools, trajectoryGroups, trajectoryState, trajectoryWidth, type TrajectoryNode
} from './tool-trajectory'
import './tool-trajectory.css'

const PREVIEW_HEIGHT = 28
const DRAW_MS = 310
const stateKeys = {
  completed: 'trajectoryStatus_completed', failed: 'toolStateFailed', canceled: 'toolStateCanceled',
  pending: 'toolStatePending', running: 'toolStateRunning'
} as const

export function ToolTrajectoryPreview({ blocks, onExpand, animateEntry }: {
  blocks: ChatBlock[]
  onExpand: () => void
  animateEntry: boolean
}): ReactElement | null {
  const { t } = useTranslation('common')
  const tools = useMemo(() => recentTrajectoryTools(blocks), [blocks])
  if (!tools.length) return null
  return (
    <button type="button" className="ds-trace-preview" onClick={onExpand}
      aria-expanded={false}>
      <span className="sr-only">{t('processExpandDetail')}</span>
      <ToolTrajectory blocks={tools} processing compact animateEntry={animateEntry}>
        {tools.map((tool) => {
          const state = trajectoryState(tool)
          const Icon = processBlockIcon(tool)
          // A collapsed tool may have a sensitive query or path in its summary.
          const xAction = xGrokActionKey(tool)
          const label = xAction ? t(xAction) : builtInToolLabel(toolNameForBlock(tool), t) ?? summarizeToolLiveAction(tool, t)
          return (
            <span key={tool.id} className="ds-trace-preview-row" data-state={state} style={{ height: PREVIEW_HEIGHT }}>
              {Icon && <Icon size={13} strokeWidth={1.65} />}
              <span className="truncate">{label}</span>
              <span className={(state === 'completed' || state === 'running') && !tool.meta?.toolCallSuppressed ? 'sr-only' : 'ds-trace-status'}>{t(tool.meta?.toolCallSuppressed ? 'toolStateNotRun' : stateKeys[state])}</span>
            </span>
          )
        })}
      </ToolTrajectory>
    </button>
  )
}

function Wire({ d, merge = false }: { d: string; merge?: boolean }): ReactElement {
  return (
    <g className={merge ? 'ds-trace-join' : 'ds-trace-in'} fill="none" stroke="currentColor" strokeLinecap="round">
      <path d={d} pathLength={1} className="ds-trace-line" />
      <path d={d} pathLength={1} className="ds-trace-tip" />
    </g>
  )
}

function Mark({ node }: { node: TrajectoryNode }): ReactElement {
  const { x, y, state, lane, wire, merge, delay, mergeDelay } = node
  return (
    <g data-lane={lane} data-state={state} data-branch={node.side ? 'tool' : undefined}
      style={{ '--fork-delay': `${delay}ms`, '--join-delay': `${mergeDelay}ms` } as CSSProperties}>
      {node.trunk && <path className="ds-trace-trunk" d={node.trunk} />}
      <Wire d={wire} />
      {merge && <Wire d={merge} merge />}
      <g transform={`translate(${x} ${y})`}>
        <g className="ds-trace-point">
          {state === 'running' && <circle r="8" fill="currentColor" opacity=".15" />}
          <circle r={state === 'context' ? 2.5 : 4.25} className="ds-trace-dot" />
          {state === 'completed' && <path d="M-2 0l1.35 1.45L2 -1.4" className="ds-trace-sign" />}
          {state === 'failed' && <path d="M-1.5 -1.5l3 3m0 -3l-3 3" className="ds-trace-sign" />}
          {state === 'canceled' && <path d="M-2 0h4" className="ds-trace-sign" />}
          {state === 'running' && <circle r="2.2" fill="currentColor" />}
        </g>
      </g>
    </g>
  )
}

/** Preview rows have a known rhythm. Expanded tool details can resize independently,
 * and the virtual list can recycle its rows without re-rendering the section. */
export function ToolTrajectory({ blocks, processing, compact = false, animateEntry = false, children }: {
  blocks: ChatBlock[]
  processing: boolean
  compact?: boolean
  animateEntry?: boolean
  children: ReactNode
}): ReactElement {
  const content = useRef<HTMLDivElement>(null)
  const onRowsLayout = useRef<(() => void) | null>(null)
  const rail = useRef<SVGSVGElement>(null)
  const rowState = useContext(TimelineRowStateContext)
  const previous = useRef<Map<string, { node: TrajectoryNode; arrival: number }> | null>(null)
  const lastEntry = useRef<string | undefined>(undefined)
  const groups = useMemo(() => trajectoryGroups(blocks), [blocks])
  // A queued call only gets its batch ID at dispatch. Keep the text column
  // stationary while lanes appear, merge and leave the live preview.
  const width = compact || (processing && blocks.length > 1) ? LIVE_RAIL_WIDTH : trajectoryWidth(groups)
  const [measured, setMeasured] = useState<Map<string, number>>(new Map())
  const nodes = useMemo(() => layoutTrajectory(groups, compact
    ? new Map(blocks.map(({ id }, i) => [id, (i + 0.5) * PREVIEW_HEIGHT]))
    : measured), [blocks, compact, groups, measured])

  useLayoutEffect(() => {
    const host = content.current
    if (compact || !host) return
    const measure = (): void => {
      const top = host.getBoundingClientRect().top
      const zoom = bodyZoom()
      const next = new Map<string, number>()
      for (const row of host.querySelectorAll<HTMLElement>('[data-trajectory-row]')) {
        const rect = row.getBoundingClientRect()
        if (rect.height) next.set(row.dataset.trajectoryRow!, toLayoutPx(rect.top - top + rect.height / 2, zoom))
      }
      setMeasured((old) => old.size === next.size && [...next].every(([id, y]) => old.get(id) === y) ? old : next)
    }
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null
    const observeRows = (): void => {
      observer?.disconnect()
      observer?.observe(host)
      for (const row of host.querySelectorAll<HTMLElement>('[data-trajectory-row]')) {
        observer?.observe(row)
        observer?.observe(row.parentElement!)
      }
      measure()
    }
    onRowsLayout.current = observeRows
    observeRows()
    return () => { onRowsLayout.current = null; observer?.disconnect() }
  }, [compact])

  useLayoutEffect(() => {
    const svg = rail.current
    if (!svg || !nodes.length) return
    const before = previous.current
    const current = new Map<string, { node: TrajectoryNode; arrival: number }>()
    previous.current = current
    const animate = processing && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    const now = performance.now()
    const forkReady = new Map<string, number>()
    // A fast call can arrive already settled. Only enter the newest dispatch,
    // never older results uncovered by a disclosure or a virtual scroll.
    const latest = nodes.filter(node => node.state !== 'pending' && node.state !== 'context').at(-1)
    const entry = latest?.fork ? `batch:${latest.fork}` : latest?.side ? `call:${latest.id}` : undefined
    const fresh = entry && entry !== (rowState?.get('trajectoryEntry') ?? lastEntry.current)
    if (entry && (compact || latest?.id === blocks.at(-1)?.id)) {
      lastEntry.current = entry
      rowState?.set('trajectoryEntry', entry)
    }
    nodes.forEach((node, index) => {
      const prior = before?.get(node.id)
      const old = prior?.node
      const running = node.state === 'running'
      const newSide = node.side && fresh && node === latest && (compact || node.id === blocks.at(-1)?.id)
      const newFork = compact && fresh && node.fork && node.fork === latest?.fork
      const enter = animate && node.state !== 'pending' && node.state !== 'context' && (!old
        ? (before ? running || newSide || (compact && !node.side) : animateEntry && (running || newSide || newFork))
        : (!old.fork && node.fork) || old.state === 'pending')
      if (enter) svg.children[index].classList.add('ds-trace-draw')
      const arrival = enter ? now + DRAW_MS + node.delay : prior?.arrival ?? 0
      current.set(node.id, { node, arrival })
      if (node.fork) forkReady.set(node.fork, Math.max(forkReady.get(node.fork) ?? 0, arrival))
    })
    if (!animate) return
    // A fast batch can settle in the same frame as its fork. Let the last
    // incoming highlight reach its node before drawing any return stroke.
    nodes.forEach((node, index) => {
      if (!node.merge) return
      const old = before?.get(node.id)?.node
      if (old?.merge || (!old && !current.get(node.id)?.arrival)) return
      const group = svg.children[index] as SVGGElement
      const ready = node.fork ? forkReady.get(node.fork) : current.get(node.id)?.arrival
      const wait = Math.max(0, (ready ?? 0) - now)
      group.style.setProperty('--trace-wait', `${wait}ms`)
      group.classList.add('ds-trace-merge')
    })
  }, [nodes, processing, compact, animateEntry, rowState, blocks])

  const Wrapper = compact ? 'span' : 'div'
  return (
    <Wrapper className="ds-tool-trace" style={{ paddingLeft: width, '--trace-duration': `${DRAW_MS}ms` } as CSSProperties}>
      <svg ref={rail} aria-hidden="true" focusable="false" width={width} height="100%" className="ds-trace-rail">
        {nodes.map((node) => <Mark key={`${node.id}:${node.lane}`} node={node} />)}
      </svg>
      {compact ? children : (
        <div ref={content} className="ds-trace-content">
          <TimelineRowsLayoutContext.Provider value={onRowsLayout}>{children}</TimelineRowsLayoutContext.Provider>
        </div>
      )}
    </Wrapper>
  )
}
