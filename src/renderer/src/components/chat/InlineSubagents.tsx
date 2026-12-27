import { useTranslation } from 'react-i18next'
import { AgentPortrait, type useAgentDisclosure } from './AgentGroup'
import { InlineAgentToggle } from './InlineAgentToggle'
import { SubagentRoleTile } from '../subagents/SubagentRoleTile'
import { firstUsefulLine } from './fast-context-card-copy'
import { subagentStatusText } from './subagent-call-card-support'
import type { subagentMember } from './subagent-run'

type Member = ReturnType<typeof subagentMember>

function state({ branchStatus, card, childId, block }: Member) {
  const reported = card.child.childStatus ?? card.detail.status
  if (reported === 'aborted') return 'stopped'
  if (branchStatus === 'failed' || branchStatus === 'stopped') return branchStatus
  // A terminal result may arrive one frame before the child metadata catches up.
  if (childId && branchStatus === 'done' && card.detail.status === 'completed') return 'done'
  if (reported === 'queued') return 'queued'
  if (branchStatus === 'unrecorded' || !childId || !reported) {
    return block.kind === 'tool' && block.status === 'running' ? 'starting' : 'unknown'
  }
  if (branchStatus === 'done' && reported !== 'completed') return 'unknown'
  return branchStatus
}

export function InlineSubagents({ members, disclosure }: {
  members: Member[]; disclosure: ReturnType<typeof useAgentDisclosure>
}) {
  const { t } = useTranslation('common')
  const states = members.map(state)
  const count = (value: typeof states[number]) => states.filter(s => s === value).length
  const running = count('running')
  const labels = members.map(({ card: { child, detail, ultra }, block }) => {
    if (ultra && ultra !== 'ultraScope') return t(ultra)
    const label = firstUsefulLine(child.childLabel || detail.title, 36)
    const stage = block.kind === 'tool' && block.meta?.ultraStage
    return label || (typeof stage === 'string' && firstUsefulLine(stage, 36)) || t('subagentAgentLabel')
  })
  const first = states[0]
  const summary = states.every(s => s === first) && first === 'done' ? t('inlineAgentCompleted')
    : states.length === 1 && first !== 'starting' && first !== 'unknown' ? subagentStatusText(first, t)
    : [
      count('failed') && t('ultraChildFailed', { count: count('failed') }),
      count('stopped') && t('ultraAborted', { count: count('stopped') }),
      count('starting') && t('inlineAgentStarting', { count: count('starting') }),
      count('queued') && t('subagentSwarmQueued', { count: count('queued') }),
      running && t(running > 1 ? 'inlineAgentParallel' : 'subagentSwarmRunning', { count: running }),
      count('done') && t('subagentSwarmDone', { count: count('done') }),
      count('unknown') && t('subagentNotRecorded')
    ].filter(Boolean).join(' · ')
  return <InlineAgentToggle disclosure={disclosure} labels={labels}
    portraits={members.slice(0, 3).map(({ block, card }, index) => (
      <AgentPortrait key={block.id} index={index} running={states[index] === 'running'}>
        <SubagentRoleTile size={20} profileId={card.profileId} ultra={card.ultra} />
      </AgentPortrait>
    ))}
    status={<span className={count('failed') ? 'text-ds-danger' : undefined}>{summary}</span>} />
}
