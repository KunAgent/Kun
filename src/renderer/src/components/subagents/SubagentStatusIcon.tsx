import type { ReactElement } from 'react'
import { CheckCheck, CircleDashed, CircleStop, Clock3, RotateCw, TriangleAlert } from 'lucide-react'
import type { SubagentLivenessStatus } from './SubagentLiveness'

const STATUS = {
  queued: [CircleDashed, 'text-ds-muted'],
  running: [RotateCw, 'text-accent'],
  'awaiting-permission': [Clock3, 'text-ds-status-warning'],
  done: [CheckCheck, 'text-ds-status-success'],
  failed: [TriangleAlert, 'text-ds-status-danger'],
  stopped: [CircleStop, 'text-ds-muted']
} as const

export function subagentStatusTone(status: SubagentLivenessStatus): string {
  return STATUS[status][1]
}

/** Always paired with a visible status or action. Identity never changes on completion. */
export function SubagentStatusIcon({ status, size = 14, className = '', animate = true }: {
  status: SubagentLivenessStatus
  size?: number
  className?: string
  animate?: boolean
}): ReactElement {
  const [Icon, tone] = STATUS[status]
  const spin = status === 'running' && animate ? 'motion-safe:animate-spin' : ''
  return <Icon size={size} strokeWidth={2.1} aria-hidden="true" data-subagent-state={status}
    className={`shrink-0 ${tone} ${spin} ${className}`} />
}
