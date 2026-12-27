import { useId, useState } from 'react'
import { ArrowUpRight, GitBranch, LockKeyhole, MessageSquareReply, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { GraphChildRuntime, GraphNodeProjection, GraphRun } from '../../graph/graph-types'
import type { SwarmDetail } from '../../graph/graph-store-types'
import { selectTabByKey } from '../../lib/tab-list-navigation'
import { COMPOSER_FOCUS_REQUEST_EVENT } from '../chat/floating-composer-commands'
import { SwarmActivity } from './SwarmActivity'
import { SwarmFinalReport, SwarmOutputs } from './SwarmOutputs'
import { SwarmFace, SwarmStatus } from './SwarmRows'
import { swarmElapsed, swarmNode } from './swarm-tree'
import './swarm-panel.css'

type Props = {
  className: string
  run: GraphRun
  node?: GraphNodeProjection
  childrenById: Record<string, GraphChildRuntime>
  now: number
  detail: SwarmDetail
  active: boolean
  onGraph: () => void
  onClose?: () => void
  onSelect: (id: string, tab: SwarmDetail) => void
  onOpenChild: (threadId: string, nodeId: string, attemptId: string) => void
}

export function SwarmPanel({ className, run, node, childrenById, now, detail, active, onGraph, onClose, onSelect, onOpenChild }: Props) {
  const { t } = useTranslation('common')
  const tabsId = useId()
  const [selected, setSelected] = useState<string>()
  const item = node && swarmNode(run, node, childrenById, t, now)
  const attempt = item?.attempt
  const tabTitle = item?.settled ? t('swarmTree.activity') : t('swarmTree.live')
  const title = detail === 'final' ? t('swarmTree.final') : t('swarmTree.details')
  const openOutput = (id: string) => {
    setSelected(id)
    if (item) onSelect(item.id, 'outputs')
  }
  return <section className={`${className} swarm-panel ds-no-drag`} data-graph-mode-panel data-swarm-detail={detail} aria-label={title}>
    <header>
      <strong>{title}</strong>
      <button type="button" onClick={onGraph} aria-label={t('graphComposerOpenFull')} title={t('graphComposerOpenFull')}>
        <GitBranch size={16} aria-hidden /></button>
      {onClose && <button type="button" onClick={onClose} aria-label={t('graphCloseInspector')} title={t('graphCloseInspector')}>
        <X size={17} aria-hidden /></button>}
    </header>
    {detail === 'final' && run.summary ? <div className="swarm-body"><SwarmFinalReport summary={run.summary} /></div>
      : item && <>
        <div className="swarm-identity">
          <div className="swarm-line">
            <SwarmFace item={item} size={40} />
            <div className="min-w-0 flex-1"><h3>{item.title}</h3>
              <small>{item.agent}{attempt && ` · ${swarmElapsed(item.live.elapsedMs)}`}</small></div>
            <SwarmStatus tone={item.tone} label={item.label} />
          </div>
          <p>{item.projection.node.objective}</p>
        </div>
        <div className="swarm-tabs" role="tablist" aria-label={title} onKeyDown={selectTabByKey}>
          {(['activity', 'outputs'] as const).map(tab => <button type="button" key={tab} id={`${tabsId}-${tab}`}
            role="tab" aria-selected={tab === detail} aria-controls={tabsId} tabIndex={tab === detail ? 0 : -1}
            onClick={() => onSelect(item.id, tab)}>
            {tab === 'activity' ? tabTitle : <>{t('swarmTree.outputs')} <span>{item.outputs.length}</span></>}
          </button>)}
        </div>
        <div className="swarm-body" key={detail} id={tabsId} tabIndex={0} role="tabpanel" aria-labelledby={`${tabsId}-${detail}`}>
          {active && (detail === 'activity'
            ? <SwarmActivity run={run} item={item} openOutput={openOutput} selectNode={id => onSelect(id, 'activity')} />
            : <SwarmOutputs run={run} item={item} selected={selected} onSelect={setSelected} />)}
        </div>
        <footer>
          {item.tone === 'warning' ? <button className="swarm-inline-link" type="button"
            onClick={() => window.dispatchEvent(new CustomEvent(COMPOSER_FOCUS_REQUEST_EVENT))}>
            <MessageSquareReply size={15} aria-hidden />{t('swarmTree.reply')}</button>
            : attempt?.assignment.toolPolicy === 'readOnly' && <small><LockKeyhole size={13} aria-hidden />{t('swarmTree.readOnly')}</small>}
          {attempt?.childThreadId ? <button className="swarm-open-child" type="button"
            onClick={() => onOpenChild(attempt.childThreadId!, item.id, attempt.id)}>
            {t('graphOpenChildSession')}<ArrowUpRight size={14} aria-hidden /></button>
            : <small>{t('swarmTree.noChild')}</small>}
        </footer>
      </>}
  </section>
}
