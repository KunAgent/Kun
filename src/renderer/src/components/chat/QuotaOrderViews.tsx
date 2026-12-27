import { ChevronRight, Clock3, History, ShieldCheck } from 'lucide-react'
import type { ComposerSource } from './composer-source-types'
import { accountLabel, choiceFor, eligible, orderedBackups, orderKey, readOrder, readSwitchHistory, resolveChoice, unboundGo, type QuotaOrder } from './quota-handoff-order'
import { AgentTile, QuotaIdentity, rowName } from './QuotaOrderRows'
import { ruleLabels } from './QuotaOrderControls'

export type OrderProps = { current: ComposerSource; sources: readonly ComposerSource[]; model: string; zh: boolean }
export const goWarning = (zh: boolean) => zh ? 'OpenCode Go 的本机登录无法核实额度归属，仅支持手动选择。' : 'OpenCode Go: local login cannot verify the quota owner. Manual selection only.'

export function QuotaOrderEntry({ current, sources, model, zh, open }: Omit<OrderProps, 'current'> & { current?: ComposerSource; open: () => void }) {
  if (!current || !eligible(current, model)) return <div className="qh-summary">
    <strong>{zh ? '自动切换' : 'Auto-switch'}</strong>
    <small>{current && unboundGo(current) ? goWarning(zh) : zh ? '仅支持有独立额度的订阅，不会自动使用按量计费 API。' : 'Requires an individual subscription. Metered APIs are never used automatically.'}</small>
  </div>
  const order = readOrder(orderKey(current))
  const kun = current.harnessId === 'kun'
  const names = orderedBackups(current, sources, order).map(item => resolveChoice(sources, item)!)
  const agents = names.filter((s, i) => s.harnessId !== 'kun' || (!kun && names[i - 1]?.harnessId !== 'kun'))
    .map(s => s.harnessId === 'kun' ? 'Kun' : rowName(s, sources))
  const plans = names.filter(s => s.harnessId === 'kun').map(s => accountLabel(s, sources))
  if (kun) plans.unshift(accountLabel(current, sources))
  const dynamic = order.strategy && order.strategy !== 'fixed'
  return <section className="qh-summary">
    <div className="qh-heading"><strong>{zh ? '自动切换' : 'Auto-switch'}</strong>
      <span className={order.enabled ? 'qh-live' : 'qh-tag'}>{order.enabled ? (zh ? '已开启' : 'On') : (zh ? '已关闭' : 'Off')}</span>
      <button type="button" data-quota-order onClick={open}>{zh ? '管理顺序' : 'Manage order'}<ChevronRight size={14} /></button>
    </div>
    {order.enabled ? <>
      <div className="qh-row"><QuotaIdentity name={kun ? 'Kun Agent' : rowName(current, sources)} agent={current.harnessId}
        status={<span className="qh-live">{zh ? '使用中' : 'In use'}</span>} detail={kun ? plans.join(dynamic ? ' · ' : ' → ') : model} /></div>
      <small>{order.policy === 'notify' ? (zh ? '仅提醒，不交接' : 'Notify only, no handoff') : agents.length
        ? `${zh ? '确认后交接：' : 'After confirmation: '}${agents.join(dynamic ? ' · ' : ' → ')}` : (zh ? '未配置交接目标' : 'No handoff targets')}</small>
      {!kun && !!plans.length && <small>Kun: {plans.join(dynamic ? ' · ' : ' → ')}</small>}
    </> : <small>{zh ? '额度用完时暂停并提醒你。' : 'Pause and notify when the allowance runs out.'}</small>}
  </section>
}

export function OrderPreview({ current, sources, model, zh, order }: OrderProps & { order: QuotaOrder }) {
  const choices = [choiceFor(current, model), ...orderedBackups(current, sources, order)]
  const plans = choices.filter(item => item.agent === 'kun')
  const steps = choices.filter(item => item.agent !== 'kun' || item === plans[0])
  const names = steps.map(item => item.agent === 'kun' ? 'Kun Agent' : rowName(resolveChoice(sources, item)!, sources))
  const strategy = order.strategy ?? 'fixed'
  const dynamic = strategy !== 'fixed'
  const rules = ruleLabels(zh)
  const handoff = steps.length > 1
  const notes = {
    pause: zh ? '任务暂停，不再尝试其他账号。' : 'Stop trying other accounts.',
    wait: zh ? '离开会话或发送新消息会取消等待。' : 'Leaving this chat or sending a message cancels the wait.',
    background: zh ? '最多监控原账号 7 天，只提醒，不自动发送。' : 'Monitor the original account for up to 7 days. No auto-send.'
  }
  return <>
    {dynamic && choices.length > 1 && <div className="qh-note">{zh
      ? `以下为候选项，切换时按「${rules.strategy[strategy]}」排序，条件相同时按列表顺序。`
      : `Candidates only. Ranked by “${rules.strategy[strategy]}” at switch time. List order breaks ties.`}</div>}
    <div className="qh-route">
      {steps.map((entry, i) => {
        const phase = !i ? (zh ? '正在使用' : 'In use') : dynamic ? (zh ? '候选 Agent' : 'Candidate')
          : zh ? `${names[i - 1]} 的额度不可用时` : `If ${names[i - 1]} is unavailable`
        return <div key={entry.id} className="qh-step" data-preview-agent={entry.agent}>
          <AgentTile agent={entry.agent} />
          <div className="qh-id"><small>{phase}</small><strong>{names[i]}</strong>
            {entry.agent === 'kun' ? plans.map(plan => <small key={plan.id}>{accountLabel(resolveChoice(sources, plan)!, sources)} · {plan.model}</small>)
              : <small>{entry.model}</small>}
            {i > 0 && <small className="qh-confirm">{zh ? '需你确认' : 'Confirmation required'}</small>}
          </div>
        </div>
      })}
      <div className="qh-step">
        <span className="qh-tile"><Clock3 size={19} /></span>
        <div className="qh-id"><small>{zh ? '全部不可用时' : 'If unavailable'}</small>
          <strong>{rules.fallback[order.fallback]}</strong><small>{notes[order.fallback]}</small></div>
      </div>
    </div>
    {(handoff || order.policy === 'notify') && <div className="qh-note qh-privacy"><ShieldCheck size={18} />
      {handoff ? (zh ? '切换前先核实额度，跳过不可用的账号。交接时新建会话，只发送你确认过的摘要。' : 'Unavailable accounts are skipped. A new chat receives only the summary you approve.')
        : (zh ? '仅提醒，不向其他账号或 Agent 交接。' : 'Notify only. No external handoff.')}
    </div>}
  </>
}

export function OrderHistory({ zh }: { zh: boolean }) {
  const rows = readSwitchHistory()
  const actions = zh ? { switch: '换额度', handoff: '交接', pause: '已暂停', wait: '等待恢复', resume: '恢复继续', failed: '切换失败', unknown: '受理待核对' }
    : { switch: 'Plan switched', handoff: 'Handoff', pause: 'Paused', wait: 'Waiting', resume: 'Resumed', failed: 'Failed', unknown: 'Admission uncertain' }
  return rows.length ? rows.map((row, i) => <div key={i} className="qh-row"><History size={16} />
    <QuotaIdentity name={[row.from, row.to].filter(Boolean).join(' → ')} detail={new Date(row.at).toLocaleString()}
      status={<span className="qh-tag">{actions[row.action]}</span>} />
  </div>) : <div className="ds-src-empty"><History size={20} />{zh ? '暂无切换记录' : 'No switches yet'}</div>
}
