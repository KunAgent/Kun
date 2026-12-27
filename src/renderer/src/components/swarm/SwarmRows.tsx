import { CircleAlert, CircleCheck, CircleHelp, Clock3, FileText, LoaderCircle, Network, RefreshCw } from 'lucide-react'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useGraphStore } from '../../graph/graph-store'
import { graphAgentAvatarColor } from '../chat/composer-graph-preview'
import { useTrayNow } from '../chat/composer-tray/tray-elapsed'
import { SubagentRoleTile } from '../subagents/SubagentRoleTile'
import { useSwarmNavigation } from './SwarmProvider'
import { swarmDuration, swarmElapsed, type SwarmNode, type SwarmTone, type SwarmTree } from './swarm-tree'
import './swarm-tree.css'

const icons = { active: LoaderCircle, success: CircleCheck, warning: CircleHelp, retry: RefreshCw, failure: CircleAlert, muted: Clock3 }

export function SwarmStatus({ tone, label, chip }: { tone: SwarmTone; label: string; chip?: boolean }) {
  const Icon = icons[tone]
  return <span className="swarm-status" data-task-group-chip={chip} data-tone={tone} title={label}>
    <Icon size={13} aria-hidden /><span className="truncate">{label}</span>
  </span>
}

export function SwarmFace({ item, size = 26 }: { item: SwarmNode; size?: number }) {
  const profile = item.attempt?.assignment.profileId ?? (item.projection.node.assignment?.kind === 'existing'
    ? item.projection.node.assignment.profileId : undefined)
  return <SubagentRoleTile size={size} profileId={profile} color={graphAgentAvatarColor(`${item.id}:${item.agent}`)} />
}

export function SwarmChip({ tree, collapsed }: { tree: SwarmTree; collapsed: boolean }) {
  return <span data-task-group-chip data-swarm-chip={tree.id} title={tree.compact} className="swarm-status" data-tone={tree.tone}>
    {collapsed ? <SwarmStatus tone={tree.tone} label={tree.compact} /> : <><Network size={14} aria-hidden /> Swarm</>}
  </span>
}

/** Graph nodes and independent agents share the same disclosure, not the same navigation target. */
export function AgentTreeNode({ title, name, avatar, tone, label, note, trailing, selected, onOpen }: {
  title: string; name: string; avatar: ReactNode; tone: SwarmTone; label: string; note: string
  trailing?: ReactNode; selected: boolean; onOpen: () => void
}) {
  return <button type="button" title={title} aria-label={title} aria-pressed={selected} className="swarm-node" onClick={onOpen}>
    <span className="swarm-avatar">{avatar}</span>
    <strong className="min-w-0 flex-1 truncate">{name}</strong>
    <SwarmStatus label={label} tone={tone} />
    <span className="swarm-detail-line"><span className="truncate">{note}</span>{trailing}</span>
  </button>
}

function NodeRow({ item, selected, now, onOpen }: {
  item: SwarmNode; selected: boolean; now: number; onOpen: (output: boolean) => void
}) {
  const { t } = useTranslation('common')
  const { live, outputs } = item
  const elapsed = !item.settled && live.startedAt ? Math.max(live.elapsedMs, now - Date.parse(live.startedAt)) : live.elapsedMs
  const time = item.attempt && (elapsed || live.startedAt) ? swarmElapsed(elapsed) : ''
  const count = outputs.length ? t('swarmTree.outputCount', { n: outputs.length }) : ''
  const note = item.percent === undefined ? item.detail : `${item.percent}% · ${item.detail}`
  const title = [item.title, item.agent, item.label, note, time, count].filter(Boolean).join(' · ')
  return <div className="swarm-branch" data-swarm-node={item.id}>
    <div className="swarm-row" data-selected={selected}>
      <AgentTreeNode title={title} name={item.title} selected={selected} onOpen={() => onOpen(false)}
        avatar={<SwarmFace item={item} />} tone={item.tone} label={item.label} note={note}
        trailing={count ? <span className="swarm-output-space" aria-hidden>{count}</span> : time && <time>{time}</time>} />
      {count && <button type="button" className="swarm-output-link truncate" title={`${item.title} · ${count}`}
        aria-label={`${item.title} · ${count}`} onClick={() => onOpen(true)}>{count}</button>}
    </div>
  </div>
}

export function SwarmRows({ parentId, tree }: { parentId: string; tree: SwarmTree }) {
  const { t } = useTranslation('common')
  const { open, visible } = useSwarmNavigation()
  const selected = useGraphStore(state => visible && state.threadId === parentId && state.selectedRunId === tree.id &&
    state.swarmDetail ? state.selectedNodeId : null)
  const now = useTrayNow(!tree.finished)
  const draft = 'draft' in tree.source ? tree.source.draft : null
  const run = 'run' in tree.source ? tree.source.run : null
  const summary = draft ? t('swarmTree.splitting') : tree.tone === 'success' ? tree.progress : tree.label
  const secondary = draft ? '' : tree.tone === 'success' ? tree.outputCount : tree.progress
  return <div role="group" aria-label={t('swarm.title')} className="swarm-tree" data-swarm-tree={tree.id}>
    <button type="button" className="swarm-summary" title={`${tree.compact} · ${t('graphComposerOpenFull')}`}
      onClick={() => open(parentId, tree)}>
      <span className="truncate"><span className="swarm-status" data-tone={tree.tone}>{summary}</span>
        {secondary && ` · ${secondary}`}</span>
      <time>{swarmDuration(tree.source, now)}</time>
    </button>
    {draft && <div className="swarm-branch">
      <button type="button" className="swarm-plan" onClick={() => open(parentId, tree)}>
        <SwarmStatus tone={tree.tone} label={t(`graphPlanningStatus_${draft.draft.status}`)} />
        {draft.tasks.length > 0 && <span>{t('swarmTree.planningTasks', { n: draft.tasks.length })}</span>}
        {draft.draft.issues[0] && <span className="truncate">{draft.draft.issues[0].message}</span>}
      </button>
    </div>}
    {tree.nodes.map(item => <NodeRow key={item.id} item={item} selected={selected === item.id} now={now}
      onOpen={output => open(parentId, tree, item.id, output ? 'outputs' : 'activity')} />)}
    {run?.summary?.finalAnswer.trim() && <div className="swarm-branch">
      <button type="button" className="swarm-final" onClick={() => open(parentId, tree, undefined, 'final')}>
        <FileText size={19} aria-hidden />
        <span className="min-w-0"><strong>{t('swarmTree.final')}</strong>
          <span className="block truncate">{run.summary.finalAnswer}</span></span>
      </button>
    </div>}
  </div>
}
