import type { ReactElement } from 'react'
import type { BranchStatus } from './subagent-run'
import './subagent-swarm-branch.css'

export type SwarmBranchProps = { status: BranchStatus | 'attention'; last: boolean; motion?: 'dispatch' | 'settle' }

export function SwarmBranch({ status, last, motion }: SwarmBranchProps): ReactElement {
  const arm = 'M4 0 V15 Q4 24 13 24 H20'
  return (
    <span
      aria-hidden="true"
      className="ds-swarm-branch"
      data-swarm-branch={status}
      data-branch-motion={motion}
    >
      {!last ? (
        <svg className="ds-swarm-trunk" viewBox="0 0 24 30" preserveAspectRatio="none" focusable="false">
          <path d="M4 0 V30" />
        </svg>
      ) : null}
      <svg viewBox="0 0 24 30" width="24" height="30" focusable="false">
        <path className="ds-swarm-arm" d={arm} pathLength="1" />
        <circle className="ds-swarm-node" cx="20" cy="24" r="2.5" />
        {motion === 'settle' ? <path className="ds-swarm-settle" d={arm} /> : null}
      </svg>
    </span>
  )
}
