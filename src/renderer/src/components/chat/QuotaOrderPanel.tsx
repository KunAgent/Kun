import { useLayoutEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, History, Plus, Route } from 'lucide-react'
import { sourceRevision } from './composer-handoff'
import { choiceKey, eligible, orderedBackups, orderKey, readOrder, resolveChoice, writeOrder,
  type AgentChoice, type QuotaChoice, type QuotaOrder } from './quota-handoff-order'
import { CurrentQuota, QuotaIdentity, QuotaRow, rowName, SortableQuotaRows } from './QuotaOrderRows'
import { QuotaRules } from './QuotaOrderControls'
import { AgentChoices, PlanChoices } from './QuotaOrderChoices'
import { OrderHistory, OrderPreview, type OrderProps } from './QuotaOrderViews'
import { QuotaModelPicker } from './QuotaModelPicker'
import './quota-handoff.css'
import './quota-order.css'
import './quota-order-controls.css'

export { QuotaOrderEntry } from './QuotaOrderViews'

type Page = 'main' | 'plans' | 'agents' | 'preview' | 'history'
type ReturnTo = { top: number; selector: string; modelId?: string }

export function QuotaOrderPanel({ current, sources, model, zh, done }: OrderProps & { done: () => void }) {
  const key = orderKey(current)
  const [order, setOrder] = useState(() => readOrder(key))
  const [page, setPage] = useState<Page>('main')
  const [selected, setSelected] = useState<AgentChoice[]>([])
  const [editing, setEditing] = useState<QuotaChoice[]>([])
  const [parent, setParent] = useState<'main' | 'agents'>('main')
  const [target, setTarget] = useState<{ item: QuotaChoice; revision: string; label: string }>()
  const [error, setError] = useState(false)
  const heading = useRef<HTMLSpanElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const positions = useRef<Partial<Record<Page, ReturnTo>>>({})
  const kun = current.harnessId === 'kun'
  const patch = (changes: Partial<QuotaOrder>) => { setOrder(prev => ({ ...prev, ...changes })); setError(false) }
  const resolve = (choice: QuotaChoice) => resolveChoice(sources, choice)
  const agentName = (item: AgentChoice) => {
    if (item === 'kun') return 'Kun Agent'
    const source = resolve(item)
    return source ? rowName(source, sources) : `${item.agent} · ${item.model}`
  }
  const titles = zh ? { main: '自动切换', plans: '管理额度', agents: '添加备用', preview: '切换预览', history: '切换记录' }
    : { main: 'Auto-switch', plans: 'Manage plans', agents: 'Add backup', preview: 'Switch preview', history: 'Switch history' }
  const remember = (selector: string, modelId?: string) => {
    positions.current[page] = { top: body.current?.scrollTop ?? 0, selector, modelId }
  }
  const back = () => {
    if (target) setTarget(undefined)
    else if (page === 'main') done()
    else {
      if (page === 'agents') setSelected([])
      setPage(page === 'plans' ? parent : 'main')
    }
  }
  useLayoutEffect(() => {
    if (target) return
    const restore = positions.current[page]
    delete positions.current[page]
    const popup = body.current?.parentElement
    if (restore && body.current && popup) {
      body.current.scrollTop = restore.top
      const trigger = Array.from(popup.querySelectorAll<HTMLButtonElement>(restore.selector))
        .find(node => !restore.modelId || node.dataset.orderModel === restore.modelId)
      if (trigger && !trigger.disabled) {
        trigger.focus({ preventScroll: true }); trigger.scrollIntoView?.({ block: 'nearest' })
        return
      }
    }
    heading.current?.focus({ preventScroll: true })
  }, [page, target])

  function editModel(item: QuotaChoice) {
    const source = resolve(item)
    if (!source) return
    remember('[data-order-model]', item.id)
    setTarget({ item, label: agentName(item), revision: sourceRevision(source) })
  }
  if (target) {
    const live = resolve(target.item)
    const source = live && sourceRevision(live) === target.revision ? live : undefined
    return <QuotaModelPicker source={source} model={target.item.model} label={target.label} zh={zh} back={back} choose={value => {
      if (!source || !eligible(source, value)) return
      // Editing a Kun plan must not commit it to the outer draft until Apply.
      const changed = { ...target.item, model: value }
      if (page === 'plans') setEditing(editing.map(item => item === target.item ? changed : item))
      else patch({ agents: order.agents.map(item => item === target.item ? changed : item) })
      back()
    }} />
  }

  const needsPlans = !kun && selected.includes('kun') && !order.plans.some(resolve)
  const pendingKun = page === 'plans' && parent === 'agents' && needsPlans
  const count = Number(kun) + order.plans.length
  const plansButton = <button type="button" data-manage-plans onClick={() => {
    remember('[data-manage-plans]'); setEditing(order.plans); setParent(page === 'agents' ? 'agents' : 'main'); setPage('plans')
  }}>{titles.plans}{count > 1 && ` · ${count}`}<ChevronRight size={14} /></button>
  const choices = { current, sources, model, zh, order, selected, agentName }
  const dynamic = order.strategy && order.strategy !== 'fixed'
  const backups = orderedBackups(current, sources, order)
  const next = backups.find(entry => !kun || entry.agent !== 'kun')
  const first = next && agentName(next.agent === 'kun' ? 'kun' : next)
  const kunPlans = kun && order.plans.length > 0 && <small className="qh-plan-list">
    {zh ? '备用订阅：' : 'Backup plans: '}{order.plans.map(agentName).join(dynamic ? ' · ' : ' → ')}
  </small>
  const guide = !order.enabled ? (zh ? '顺序会保留，额度用完时暂停并提醒你。' : 'Your order is kept. Work pauses when the allowance runs out.')
    : order.policy === 'notify' ? (zh ? '只提醒，不交接。以下顺序会保留。' : 'Notify only. Your order is kept.')
      : !order.agents.length ? (zh ? '添加备用账号或 Agent，额度用完时可交给它继续。' : 'Add an account or agent to take over when your allowance runs out.')
        : dynamic && first ? (zh ? '切换时按策略选择，条件相同时按列表顺序。' : 'Rank approved backups at switch time. List order breaks ties.')
          : first ? (zh ? `${kun ? 'Kun ' : ''}额度用完时，优先检查 ${first}，确认后再交接。` : `When allowances run out, check ${first} first. Confirm before handoff.`)
            : (zh ? '没有可交接的备用项，请检查来源。' : 'No eligible handoff target. Check your sources.')
  function main() {
    return <>
      <CurrentQuota source={current} sources={sources} model={model} zh={zh} plans={kunPlans}>{kun && plansButton}</CurrentQuota>
      <div className="qh-heading">
        <strong>{dynamic || order.policy === 'notify' ? (zh ? '备用 Agent' : 'Backup agents') : (zh ? '接手顺序' : 'Handoff order')}</strong>
        <button type="button" data-add-agents title={zh ? '添加账号或 Agent' : 'Add account or agent'} onClick={() => {
          remember('[data-add-agents]'); setSelected([]); setPage('agents')
        }}><Plus size={15} />{titles.agents}</button>
      </div>
      <small className="qh-guide">{guide}</small>
      <SortableQuotaRows items={order.agents} update={agents => patch({ agents })} zh={zh}
        identify={item => ({ name: agentName(item), key: choiceKey(item) })}
        render={(item, menu) => item === 'kun' ? <div className="qh-row" data-agent="kun">
          <QuotaIdentity agent="kun" name="Kun Agent" detail={order.plans.map(agentName).join(dynamic ? ' · ' : ' → ') || (zh ? '请先选择订阅' : 'Choose a subscription')} />
          {plansButton}{menu}
        </div> : <QuotaRow sources={sources} zh={zh} model={item.model} source={resolve(item)} editModel={() => editModel(item)}>{menu}</QuotaRow>} />
      {order.enabled && <QuotaRules order={order} patch={patch} zh={zh} />}
    </>
  }
  function apply() {
    if (page === 'main') {
      if (writeOrder(key, order)) done()
      else setError(true)
    } else if (page === 'agents' && needsPlans) {
      remember('[data-order-apply]'); setEditing(order.plans); setParent('agents'); setPage('plans')
    } else if (page === 'agents' || pendingKun) {
      patch({ agents: [...order.agents, ...selected], plans: pendingKun ? editing : order.plans })
      delete positions.current.agents
      setSelected([]); setPage('main')
    } else if (page === 'plans') {
      patch({ plans: editing }); setPage(parent)
    } else back()
  }
  const review = page === 'preview' || page === 'history'
  const primary = page === 'main' ? (zh ? '保存' : 'Save') : page === 'plans' ? (zh ? '应用到 Kun' : 'Apply to Kun')
    : page === 'agents' ? (needsPlans ? (zh ? '选择订阅' : 'Choose plans') : (zh ? '添加' : 'Add')) : (zh ? '返回设置' : 'Back to settings')
  const disabled = page === 'plans' ? !kun && !editing.some(resolve) : page === 'agents' ? !selected.length
    : page === 'main' && order.enabled && order.agents.includes('kun') && !order.plans.some(resolve)
  return <>
    <header className="ds-src-head qh-header">
      <button type="button" data-handoff-back aria-label={zh ? '返回' : 'Back'} onClick={back}><ChevronLeft size={19} /></button>
      <strong><span ref={heading} tabIndex={-1}>{titles[page]}</span></strong>
      {page === 'main' && <>
        <button type="button" role="switch" aria-label={zh ? '额度用完时自动切换' : 'Auto-switch on exhaustion'} aria-checked={order.enabled}
          onClick={() => patch({ enabled: !order.enabled })}><i /></button>
        <button type="button" data-order-history aria-label={titles.history} onClick={() => { remember('[data-order-history]'); setPage('history') }}>
          <History size={16} /><span>{titles.history}</span>
        </button>
      </>}
      {page === 'preview' && <small>{zh ? '仅预览，不会执行' : 'Preview only'}</small>}
      {page === 'plans' && <small>{zh ? '已选订阅' : 'Selected plans'} · {editing.length + Number(kun)}</small>}
      {page === 'agents' && <small>{zh ? '已选' : 'Selected'} · {selected.length}</small>}
    </header>
    <div key={page} ref={body} className="ds-src-body qh-body" data-order-page={page}>
      {page === 'main' && main()}
      {page === 'plans' && <PlanChoices {...choices} editing={editing} setEditing={setEditing} editModel={editModel} />}
      {page === 'agents' && <AgentChoices {...choices} plansButton={plansButton} setSelected={setSelected} />}
      {page === 'preview' && <OrderPreview {...choices} />}
      {page === 'history' && <OrderHistory zh={zh} />}
    </div>
    {error && page === 'main' && <p role="alert">{zh ? '无法保存，请检查本地存储。' : 'Could not save. Check local storage.'}</p>}
    <footer className="ds-src-foot qh-foot">
      {page === 'main' && <button type="button" data-order-preview disabled={!order.enabled} onClick={() => {
        remember('[data-order-preview]'); setPage('preview')
      }}><Route size={16} />{zh ? '预览顺序' : 'Preview'}</button>}
      {!review && <button type="button" data-order-cancel onClick={back}>{zh ? '取消' : 'Cancel'}</button>}
      <button type="button" className="ds-src-primary" data-order-apply disabled={disabled} onClick={apply}>
        {primary}{page === 'agents' && !needsPlans && selected.length > 0 && ` (${selected.length})`}
      </button>
    </footer>
  </>
}
