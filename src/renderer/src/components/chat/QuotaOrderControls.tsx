import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown, Clock3, ListOrdered, ShieldCheck } from 'lucide-react'
import type { QuotaOrder } from './quota-handoff-order'

type MenuItem = { label: string; icon?: ReactNode; disabled?: boolean; danger?: boolean; checked?: boolean; run: () => void }

/** The picker's outside-click and focus boundary is the popup, not document.body. */
export function QuotaMenu({ label, className, children, items }: {
  label: string; className: string; children: ReactNode; items: MenuItem[]
}) {
  const id = useId()
  const button = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const [popup, setPopup] = useState<HTMLElement | null>(null)
  function close() {
    setPopup(null)
    button.current?.focus({ preventScroll: true })
  }
  useLayoutEffect(() => {
    const trigger = button.current, layer = menu.current
    if (!trigger || !layer || !popup) return
    const position = () => {
      const box = popup.getBoundingClientRect(), anchor = trigger.getBoundingClientRect()
      // Both body zoom and the popup entrance transform affect viewport coordinates.
      const scale = box.height / popup.offsetHeight || 1
      const top = (anchor.top - box.top) / scale, bottom = (anchor.bottom - box.top) / scale
      const height = layer.offsetHeight
      const above = bottom + height + 12 > popup.clientHeight && top > popup.clientHeight - bottom
      const y = above ? top - height - 4 : bottom + 4
      layer.style.top = `${Math.max(8, Math.min(y, popup.clientHeight - height - 8))}px`
    }
    position()
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(position) : null
    observer?.observe(popup); observer?.observe(layer)
    const dismiss = (event: Event) => {
      const target = event.target
      if (target instanceof Node && !trigger.contains(target) && !layer.contains(target)) setPopup(null)
    }
    const body = trigger.closest('.qh-body')
    body?.addEventListener('scroll', position)
    popup.addEventListener('pointerdown', dismiss, true)
    popup.addEventListener('focusin', dismiss, true)
    const current = layer.querySelector<HTMLButtonElement>('[aria-checked=true]') ?? layer.querySelector<HTMLButtonElement>('button:not(:disabled)')
    current?.focus({ preventScroll: true })
    return () => {
      observer?.disconnect()
      body?.removeEventListener('scroll', position)
      popup.removeEventListener('pointerdown', dismiss, true)
      popup.removeEventListener('focusin', dismiss, true)
    }
  }, [popup])
  function navigate(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === 'Tab' || e.key === 'Escape') { close(); return }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
    e.preventDefault()
    const rows = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'))
    const index = rows.indexOf(e.target as HTMLButtonElement)
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1 : index + (e.key === 'ArrowUp' ? -1 : 1)
    rows[(next + rows.length) % rows.length]?.focus()
  }
  return <>
    <button type="button" ref={button} className={className} aria-label={label} aria-haspopup="menu"
      aria-controls={popup ? id : undefined} aria-expanded={!!popup} onClick={e => {
        if (popup) close()
        else setPopup(e.currentTarget.closest<HTMLElement>('.ds-src-popup'))
      }}>{children}</button>
    {popup && createPortal(<div ref={menu} id={id} className="qh-menu" role="menu" aria-label={label} onKeyDown={navigate}>
      {items.map(item => <button key={item.label} type="button" tabIndex={-1} disabled={item.disabled} data-danger={item.danger}
        role={item.checked === undefined ? 'menuitem' : 'menuitemradio'} aria-checked={item.checked}
        onClick={() => { close(); item.run() }}>{item.icon}{item.label}{item.checked && <Check size={15} />}</button>)}
    </div>, popup)}
  </>
}

export function ruleLabels(zh: boolean) {
  return {
    strategy: {
      fixed: zh ? '按固定顺序' : 'Fixed order', remaining: zh ? '剩余额度最多' : 'Most remaining',
      reset: zh ? '最早重置' : 'Earliest reset', 'least-used': zh ? '运行任务最少' : 'Least busy',
      'same-agent': zh ? '优先同一 Agent' : 'Same agent first'
    },
    policy: { confirm: zh ? '先确认再继续' : 'Confirm first', notify: zh ? '仅提醒，不交接' : 'Notify only' },
    fallback: {
      pause: zh ? '暂停并提醒我' : 'Pause and notify', wait: zh ? '等待恢复后继续' : 'Wait for reset',
      background: zh ? '后台监控，仅提醒' : 'Monitor and notify only'
    }
  }
}

export function QuotaRules({ order, patch, zh }: {
  order: QuotaOrder; patch: (changes: Partial<QuotaOrder>) => void; zh: boolean
}) {
  const labels = ruleLabels(zh)
  function rule(key: keyof typeof labels, icon: ReactNode, label: string) {
    const options = Object.entries(labels[key])
    const value = order[key] ?? 'fixed'
    const selected = options.find(([id]) => id === value)?.[1]
    return <QuotaMenu className="qh-rule" label={`${label} · ${selected}`} items={options.map(([id, text]) => ({
      label: text, checked: id === value, run: () => patch({ [key]: id })
    }))}>
      {icon}<span>{label}</span><span className="qh-value">{selected}</span><ChevronDown size={14} />
    </QuotaMenu>
  }
  return <section className="qh-rules">
    {rule('strategy', <ListOrdered size={16} />, zh ? '选择策略' : 'Backup preference')}
    {rule('policy', <ShieldCheck size={16} />, zh ? '跨账号或 Agent 交接' : 'Account or agent handoff')}
    <small>{order.policy === 'confirm' ? (zh ? '交接时新建会话，只发送你确认过的摘要。' : 'A new chat receives only the summary you approve.')
      : (zh ? '不会向其他外部账号或 Agent 发送内容。' : 'Nothing is sent to another external account or agent.')}</small>
    {rule('fallback', <Clock3 size={16} />, zh ? '全部不可用时' : 'If unavailable')}
    {order.fallback === 'background' && <small>{zh ? '保存即允许 Kun 在切换会话或重启后继续查询原账号额度（最长 7 天）。只提醒，不发送消息；可在侧栏取消。' : 'Saving allows Kun to check the original account for up to 7 days, across chats and restarts. No auto-send. Cancel in the sidebar.'}</small>}
    {order.fallback === 'wait' && <small>{zh ? '等待时请保持当前会话打开，离开或发送新消息将取消等待。' : 'Keep this chat open. Leaving it or sending a message cancels the wait.'}</small>}
  </section>
}
