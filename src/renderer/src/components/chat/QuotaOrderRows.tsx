import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowDown, ArrowUp, ChevronDown, CircleAlert, Ellipsis, GripVertical, Minus } from 'lucide-react'
import type { AccountHealth } from '../../../../../kun/src/contracts/quota-coordination'
import { coordination } from '../../agent/quota-coordination'
import { useChatStore } from '../../store/chat-store'
import { AgentIcon } from '../agent-icon'
import { formatPercent } from '../usage/quota-view-model'
import { formatSourceQuota, useSourceQuota } from './composer-source-quota'
import { sourceQuotaTarget } from './composer-source-quota-target'
import { SourceMark } from './composer-source-picker-quota'
import type { ComposerSource } from './composer-source-types'
import { accountLabel, eligible, recoveryTarget } from './quota-handoff-order'
import { QuotaMenu } from './QuotaOrderControls'

export function rowName(source: ComposerSource, sources: readonly ComposerSource[]) {
  const { agentLabel, label, harnessId } = source
  // Only shorten the generic, single-account label. Never hide a named account or profile suffix.
  if (harnessId !== 'kun' && (label === `${agentLabel} 账号` || label === `${agentLabel} account`) &&
    !sources.some(s => s.id !== source.id && s.harnessId === harnessId)) return agentLabel
  return accountLabel(source, sources)
}

export function AgentTile({ agent }: { agent: string }) {
  return <span className="qh-tile" data-kun={agent === 'kun'}><AgentIcon harnessId={agent} size={21} /></span>
}

export function QuotaIdentity({ name, agent, detail, status }: {
  name: string; agent?: string; detail?: ReactNode; status?: ReactNode
}) {
  return <>
    {agent && <AgentTile agent={agent} />}
    <div className="qh-id"><div className="qh-line"><strong title={name}>{name}</strong>{status}</div>
      {detail && <div className="qh-detail">{detail}</div>}
    </div>
  </>
}

type SourceProps = { source: ComposerSource; model: string; zh: boolean }

/** Keep scheduler status separate from the provider meter. A cached reading is not a handoff grant. */
function useRecoveryHealth(source: ComposerSource, model: string) {
  const threadId = useChatStore(s => s.activeThreadId)
  const [snapshot, setSnapshot] = useState<{ key: string; health: AccountHealth }>()
  const target = recoveryTarget(source, model)
  const key = target && threadId && JSON.stringify([threadId, target])
  useEffect(() => {
    if (!threadId || !key || !window.kunGui?.runtimeRequest || window.kunGui.isRemoteWeb) return
    let disposed = false, pending = false
    const update = async () => {
      if (pending || document.hidden) return
      pending = true
      const health = await coordination.health(threadId, JSON.parse(key)[1], 'peek').catch(() => undefined)
      if (!disposed) setSnapshot(health ? { key, health } : undefined)
      pending = false
    }
    void update()
    const timer = window.setInterval(update, 30_000)
    window.addEventListener('focus', update)
    return () => { disposed = true; window.clearInterval(timer); window.removeEventListener('focus', update) }
  }, [threadId, key])
  return snapshot?.key === key ? snapshot?.health : undefined
}

function RecoveryStatus({ health, zh }: { health?: AccountHealth; zh: boolean }) {
  if (!health) return null
  const parts: string[] = []
  if (health.reserved) parts.push(zh ? '接力已占用' : 'Reserved for recovery')
  if (health.cooldownUntil && health.cooldownUntil > Date.now()) {
    const reason = health.reason === 'auth' ? (zh ? '需登录' : 'Sign in required')
      : health.reason === 'network' ? (zh ? '查询失败' : 'Probe failed')
        : health.reason === 'quota' ? (zh ? '额度耗尽' : 'Quota exhausted') : (zh ? '额度未核实' : 'Unverified')
    const until = new Date(health.cooldownUntil).toLocaleString()
    parts.push(zh ? `${reason}，自动跳过至 ${until}` : `${reason}, skipped until ${until}`)
  } else if (!health.version) parts.push(zh ? '无法核实该账号，不会自动使用它接手任务。' : 'Unverified account. It cannot take over automatically.')
  return parts.length ? <small data-quota-health className="qh-warning"><CircleAlert size={14} />{parts.join(' · ')}</small> : null
}

function Allowance({ source, model, zh, current = false }: SourceProps & { current?: boolean }) {
  const target = sourceQuotaTarget(source, model)
  const state = useSourceQuota(target)
  const display = formatSourceQuota(state, target, model, zh ? 'zh' : 'en', 'left')
  const left = state.entry?.status === 'available' && !state.stale && !state.failed ? display.percent : undefined
  const reset = display.metrics.find(metric => metric.percent === left)?.resetsAt
  const label = reset ? `${display.text} · ${zh ? '重置' : 'Resets'} ${new Date(reset).toLocaleString()}` : display.text
  const health = useRecoveryHealth(source, model)
  return <>
    <div className="qh-stats" data-current={current} data-low={left !== undefined && left < 20}>
      <span title={label}>{left === undefined ? (state.loading ? (zh ? '查询中…' : 'Checking…') : (zh ? '额度未知' : 'Quota unknown'))
        : zh ? <>剩余 <b>{formatPercent(left)}</b></> : <><b>{formatPercent(left)}</b> left</>}</span>
      {current && left !== undefined && <span className="qh-meter" aria-hidden="true"><i style={{ width: `${left}%` }} /></span>}
      {!!health?.running && <span data-quota-health>{zh ? `${health.running} 个任务运行中` : `${health.running} running`}</span>}
    </div>
    <RecoveryStatus health={health} zh={zh} />
  </>
}

export function CurrentQuota({ source, sources, model, zh, children, plans }: SourceProps & {
  sources: readonly ComposerSource[]; children?: ReactNode; plans?: ReactNode
}) {
  const kun = source.harnessId === 'kun'
  const name = rowName(source, sources)
  return <section className="qh-current" data-agent={source.harnessId}>
    <div className="qh-cap"><QuotaIdentity agent={source.harnessId} name={kun ? 'Kun Agent' : name}
      status={<span className="qh-live">{zh ? '使用中' : 'In use'}</span>}
      detail={kun ? `${name} · ${model}` : model} />{children}</div>
    <Allowance source={source} model={model} zh={zh} current />
    {plans}
  </section>
}

export function QuotaRow({ source, sources, model, zh, editModel, children, unavailable }: {
  sources: readonly ComposerSource[]; source?: ComposerSource; model: string; zh: boolean
  children?: ReactNode; editModel?: () => void; unavailable?: string
}) {
  const name = source ? rowName(source, sources) : (zh ? '来源不可用' : 'Missing source')
  const pick = editModel && source?.models.some(id => id !== model && eligible(source, id))
  return <div className="qh-row" data-agent={source?.harnessId} data-unavailable={!source || !!unavailable}>
    {source?.harnessId === 'kun' ? <span className="qh-tile"><SourceMark source={source} /></span>
      : source ? <AgentTile agent={source.harnessId} /> : <span className="qh-tile"><CircleAlert size={18} /></span>}
    <div className="qh-id">
      <strong title={name}>{name}</strong>
      {unavailable ? <small>{unavailable}</small> : <>
        {!pick && <small>{model}</small>}
        {source && <Allowance source={source} model={model} zh={zh} />}
      </>}
    </div>
    {pick && source && <button type="button" className="qh-model" data-order-model={source.id} title={model}
      aria-label={`${name} ${zh ? '模型' : 'model'} · ${model}`} onClick={editModel}>
      <span>{model}</span><ChevronDown size={14} />
    </button>}
    {children}
  </div>
}

/** The active plan is never part of this list. Keyboard, menu and drag share a single move operation. */
export function SortableQuotaRows<T>({ items, identify, update, zh, render, plans = false, keepOne = false }: {
  items: T[]; identify: (item: T) => { key: string; name: string }; update: (items: T[]) => void
  zh: boolean; render: (item: T, menu: ReactNode) => ReactNode; plans?: boolean; keepOne?: boolean
}) {
  const [announcement, announce] = useState('')
  const root = useRef<HTMLDivElement>(null)
  const focus = useRef<number | null>(null)
  const drag = useRef<{ index: number; y: number; to: number } | null>(null)
  const [drop, setDrop] = useState<{ from: number; to: number }>()
  const handles = () => root.current?.querySelectorAll<HTMLButtonElement>('[data-handle]')
  useLayoutEffect(() => {
    if (focus.current === null) return
    const target = handles()?.[focus.current] ?? root.current?.closest('.qh-body')?.querySelector<HTMLButtonElement>('[data-add-agents], [data-add-plan]')
    target?.focus({ preventScroll: true })
    target?.scrollIntoView?.({ block: 'nearest' })
    focus.current = null
  }, [items])
  function move(index: number, to: number) {
    if (to === index || to < 0 || to >= items.length) return
    const copy = [...items]
    const [item] = copy.splice(index, 1)
    copy.splice(to, 0, item)
    focus.current = to
    update(copy)
    announce(copy.map(entry => identify(entry).name).join(' → '))
  }
  function remove(i: number) {
    focus.current = Math.min(i, items.length - 2)
    update(items.filter((_, at) => at !== i))
    announce(`${identify(items[i]).name} ${zh ? '已移出' : 'removed'}`)
  }
  function cancelDrag() { drag.current = null; setDrop(undefined) }
  return <div ref={root} className="qh-sort" role="group" aria-label={plans ? (zh ? '订阅排序' : 'Plan order') : (zh ? '备用 Agent 排序' : 'Agent order')}>
    <span className="sr-only" role="status">{announcement}</span>
    {items.map((item, i) => {
      const { name, key } = identify(item)
      const hint = zh ? `调整 ${name} 顺序，拖动或按上下键` : `Reorder ${name}, drag or use arrow keys`
      const menu = <QuotaMenu className="qh-options" label={`${name} ${zh ? '更多选项' : 'more options'}`} items={[
        { label: zh ? '上移一位' : 'Move up', icon: <ArrowUp size={15} />, disabled: i === 0, run: () => move(i, i - 1) },
        { label: zh ? '下移一位' : 'Move down', icon: <ArrowDown size={15} />, disabled: i === items.length - 1, run: () => move(i, i + 1) },
        { label: zh ? (plans ? '移出 Kun 额度' : '移出接手顺序') : 'Remove', icon: <Minus size={15} />, danger: true,
          disabled: keepOne && items.length === 1, run: () => remove(i) }
      ]}><Ellipsis size={18} /></QuotaMenu>
      return <div key={key} data-sort-row={key} data-dragging={drop?.from === i}
        data-drop={drop?.to === i && drop.from !== i ? (drop.from < i ? 'after' : 'before') : undefined}>
        <button type="button" className="qh-grip" data-handle={plans ? 'plan' : 'agent'} title={hint} aria-label={hint}
          onKeyDown={event => {
            if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
            event.preventDefault(); move(i, i + (event.key === 'ArrowDown' ? 1 : -1))
          }}
          onClick={e => { if (!e.detail) e.currentTarget.parentElement?.querySelector<HTMLButtonElement>('.qh-options')?.click() }}
          onPointerDown={e => {
            if (e.button !== 0) return
            drag.current = { index: i, y: e.clientY, to: i }
            e.currentTarget.setPointerCapture?.(e.pointerId)
          }}
          onPointerMove={e => {
            const active = drag.current
            if (!active || active.index !== i || !root.current) return
            if (Math.abs(active.y - e.clientY) < 4) { active.to = i; setDrop(undefined); return }
            const rows = Array.from(root.current.querySelectorAll<HTMLElement>('[data-sort-row]'))
            const next = rows.findIndex(row => e.clientY <= row.getBoundingClientRect().bottom)
            active.to = next < 0 ? items.length - 1 : next
            setDrop({ from: i, to: active.to })
          }}
          onPointerCancel={cancelDrag} onLostPointerCapture={cancelDrag}
          onPointerUp={e => {
            const active = drag.current
            cancelDrag()
            if (!active || active.index !== i) return
            if (Math.abs(e.clientY - active.y) < 4) e.currentTarget.parentElement?.querySelector<HTMLButtonElement>('.qh-options')?.click()
            else move(i, active.to)
          }}><span>{i + 1}</span><GripVertical size={15} /></button>
        {render(item, menu)}
      </div>
    })}
  </div>
}
