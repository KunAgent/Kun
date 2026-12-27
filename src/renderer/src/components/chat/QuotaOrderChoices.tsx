import { LockKeyhole, Plus } from 'lucide-react'
import type { ReactNode } from 'react'
import type { ComposerSource } from './composer-source-types'
import { accountLabel, agentId, choiceFor, choiceKey, eligible, resolveChoice, sharesAllowance, unboundGo,
  type AgentChoice, type QuotaChoice, type QuotaOrder } from './quota-handoff-order'
import { QuotaIdentity, QuotaRow, SortableQuotaRows } from './QuotaOrderRows'
import { goWarning, type OrderProps } from './QuotaOrderViews'
import { ruleLabels } from './QuotaOrderControls'

type ChoiceProps = OrderProps & {
  order: QuotaOrder
  selected: AgentChoice[]
  agentName: (item: AgentChoice) => string
}

function candidate(source: ComposerSource, { current, model }: OrderProps) {
  const next = source.harnessId === current.harnessId && eligible(source, model)
    ? model : source.models.find(id => eligible(source, id))
  return next ? choiceFor(source, next) : undefined
}

function sharedReason(source: ComposerSource, plans: QuotaChoice[], { current, sources, order, selected, zh }: ChoiceProps) {
  const others = [...order.agents, ...selected].filter((a): a is QuotaChoice => a !== 'kun' && a.id !== source.id)
  const other = [current, ...[...plans, ...others].map(item => resolveChoice(sources, item))].find(s => s && sharesAllowance(s, source))
  if (!other) return undefined
  const name = accountLabel(other, sources)
  return zh ? `与 ${name} 共用额度，不重复添加` : `Shares the allowance with ${name}`
}

export function PlanChoices(props: ChoiceProps & {
  editing: QuotaChoice[]; setEditing: (items: QuotaChoice[]) => void; editModel: (item: QuotaChoice) => void
}) {
  const { current, sources, model, zh, editing, setEditing, editModel, agentName } = props
  const kun = current.harnessId === 'kun'
  const otherPlans = sources.filter(s => s.harnessId === 'kun' && s.id !== current.id && !editing.some(item => item.id === s.id))
    .flatMap(source => {
      const entry = candidate(source, props)
      return entry ? [{ source, entry }] : []
    })
  return <>
    <div className="qh-heading"><strong>{zh ? 'Kun Agent 的额度顺序' : 'Kun Agent plan order'}</strong></div>
    <small>{zh ? '拖动序号或按上下键排序。换额度后，任务仍由 Kun 执行。' : 'Drag or use arrow keys to reorder. Kun continues the task after switching plans.'}</small>
    {kun && <div className="qh-pinned" data-pinned><LockKeyhole size={14} />
      <QuotaRow sources={sources} source={current} zh={zh} model={model}><small>{zh ? '当前额度' : 'Current'}</small></QuotaRow>
    </div>}
    <SortableQuotaRows items={editing} update={setEditing} plans zh={zh} keepOne={!kun && editing.some(item => resolveChoice(sources, item))}
      identify={item => ({ key: item.id, name: agentName(item) })} render={(item, menu) =>
        <QuotaRow sources={sources} source={resolveChoice(sources, item)} model={item.model} zh={zh} editModel={() => editModel(item)}>{menu}</QuotaRow>} />
    <div className="qh-heading"><strong>{zh ? '其他已连接的订阅' : 'Other connected plans'}</strong></div>
    {sources.some(unboundGo) && <small>{goWarning(zh)}</small>}
    {!otherPlans.length && <small>{zh ? '暂无其他可用订阅。' : 'No more eligible plans.'}</small>}
    {otherPlans.map(({ source, entry }) => {
      const reason = sharedReason(source, editing, props)
      return <QuotaRow sources={sources} key={entry.id} source={source} model={entry.model} zh={zh} unavailable={reason}>
        {!reason && <button type="button" data-add-plan={entry.id} aria-label={`${zh ? '添加' : 'Add'} ${source.label}`}
          onClick={() => setEditing([...editing, entry])}><Plus size={15} />{zh ? '添加' : 'Add'}</button>}
      </QuotaRow>
    })}
    <div className="qh-note">{zh ? '只使用选中的订阅，不会自动启用按量付费 API。' : 'Only selected subscriptions will be used. No metered API fallback.'}</div>
  </>
}

export function AgentChoices(props: ChoiceProps & { setSelected: (items: AgentChoice[]) => void; plansButton: ReactNode }) {
  const { sources, current, order, selected, setSelected, zh, agentName, plansButton } = props
  const connected = sources.filter(s => s.harnessId !== 'kun' && s.id !== current.id &&
    !order.agents.some(item => item !== 'kun' && item.id === s.id) && (s.billing === 'subscription' || s.disabledReason))
  const canAddKun = current.harnessId !== 'kun' && !order.agents.includes('kun')
  const plans = order.plans.map(agentName).join(' → ')
  function check(item: AgentChoice, name: string) {
    const checked = selected.some(row => choiceKey(row) === choiceKey(item))
    return <input type="checkbox" checked={checked} aria-label={`${zh ? '添加' : 'Add'} ${name}`} onChange={() => {
      setSelected(checked ? selected.filter(row => choiceKey(row) !== choiceKey(item)) : [...selected, item])
    }} />
  }
  return <>
    <div className="qh-heading"><strong>{zh ? '已连接的账号与 Agent' : 'Connected accounts and agents'}</strong></div>
    {canAddKun && <label className="qh-choice"><span className="qh-cap"><QuotaIdentity agent="kun" name="Kun Agent"
      detail={plans || (zh ? '添加后选择订阅' : 'Choose plans after adding')} />{check('kun', 'Kun Agent')}</span></label>}
    {connected.map(source => {
      const entry = candidate(source, props)
      const reason = !entry ? source.disabledReason || (zh ? '当前连接不支持自动接手' : 'Handoff not supported')
        : sharedReason(source, order.plans, props)
      return <label key={source.id} className="qh-choice" data-blocked={!!reason}>
        <QuotaRow sources={sources} zh={zh} source={source} model={entry?.model ?? ''} unavailable={reason}>
          {entry && !reason ? check(entry, accountLabel(source, sources)) : <LockKeyhole size={15} />}
        </QuotaRow>
      </label>
    })}
    {!canAddKun && !connected.length && <small>{zh ? '暂无其他已连接的账号或 Agent。' : 'No other connected accounts or agents.'}</small>}
    <div className="qh-heading"><strong>{zh ? '已在接手顺序中' : 'Already in order'}</strong>{!canAddKun && plansButton}</div>
    {order.agents.map((item, index) => <div key={choiceKey(item)} className="qh-row"><span>{index + 1}</span>
      <QuotaIdentity name={agentName(item)} agent={agentId(item)} detail={item === 'kun' ? plans : item.model} /></div>)}
    {!order.agents.length && <small>{zh ? '暂未添加备用 Agent' : 'No backups yet'}</small>}
    <div className="qh-note">{selected.length ? <><strong>{[...order.agents, ...selected].map(agentName).join(' → ')}</strong>
      <small>{zh ? '添加不会立即交接。' : 'Adding does not start a handoff.'} {ruleLabels(zh).policy[order.policy]}</small></> :
      (zh ? '这里添加执行任务的 Agent。Kun 使用的订阅请在「管理额度」中选择。' : 'Add agents here. Choose subscriptions under Manage plans.')}</div>
  </>
}
