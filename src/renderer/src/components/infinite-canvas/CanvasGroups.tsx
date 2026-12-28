import { useState, useSyncExternalStore, type CSSProperties } from 'react'
import { Check, ChevronDown, ChevronRight, Focus, LayoutGrid, MoreHorizontal } from 'lucide-react'
import { cardName, Sheet } from './canvas-controls'
import { labels, RunTime, type Feed } from './canvas-attention'
import { groupColors, type Board, type Group, type groupFrames } from './canvas-model'
import './canvas-groups.css'

type Frame = ReturnType<typeof groupFrames>[number]
type Props = {
  frame: Frame; zh: boolean; feed: Feed; enabled: boolean; active: boolean; recent?: string
  open: (id: string) => void; edit: () => void; toggle: () => void; tidy: () => void; center: () => void
}
export function CanvasGroup({ frame, feed, zh, enabled, active, recent, open, edit, toggle, tidy, center }: Props) {
  const { group, members, box } = frame
  const states = useSyncExternalStore(feed.subscribe, feed.snapshot)
  const totals = (Object.keys(labels) as (keyof typeof labels)[]).map(phase => {
    const n = members.filter(c => states.get(c.id)?.phase === phase).length
    return n ? `${n} ${labels[phase][zh ? 0 : 1]}` : ''
  }).filter(Boolean).join(' · ')
  const collapse = group.collapsed ? (zh ? '展开分区' : 'Expand group') : (zh ? '折叠分区' : 'Collapse group')
  const focus = zh ? '聚焦分区' : 'Focus group'
  const arrange = zh ? '整理分区' : 'Tidy group'
  const options = zh ? '编辑分区与成员' : 'Edit group and members'
  return <section className="ic-group" data-compact={group.collapsed} aria-label={group.name} inert={!enabled}
    style={{ '--group': group.color, left: box.x, top: box.y, width: box.width, height: box.height } as CSSProperties}>
    <div className="ic-group-head" data-move-group={group.id} onDoubleClick={event => {
      if (!(event.target as Element).closest('button')) center()
    }}>
      <button aria-label={collapse} title={collapse} aria-expanded={!group.collapsed} onClick={toggle}>
        {group.collapsed ? <ChevronRight /> : <ChevronDown />}
      </button>
      <b title={group.icon}>{group.icon}</b><strong title={group.name}>{group.name}</strong>
      <span title={totals}>{members.length}{zh ? ' 项' : ' items'}{totals && ` · ${totals}`}</span>
      <button aria-label={focus} title={focus} onClick={center}><Focus /></button>
      <button aria-label={arrange} title={arrange} onClick={tidy}><LayoutGrid /></button>
      <button aria-label={options} title={options} onClick={edit}><MoreHorizontal /></button>
    </div>
    {group.collapsed && <div className="ic-group-list">{members.map(card => {
      const entry = states.get(card.id)
      const label = cardName(card, zh, members)
      return <button key={card.id} title={label} onClick={() => open(card.id)} data-phase={entry?.unread ? 'unread' : entry?.phase}>
        <i /><strong>{card.name || card.title || label}</strong>
        {recent === card.id && <small>{zh ? '刚才在看' : 'Last viewed'}</small>}
        {card.draft && <small>{zh ? '草稿' : 'Draft'}</small>}
        {entry && <span>{entry.unread ? (zh ? '完成未读' : 'Unread') : labels[entry.phase][zh ? 0 : 1]}</span>}
        {active && !!entry?.startedAt && <RunTime start={entry.startedAt} />}
      </button>
    })}</div>}
  </section>
}

export function GroupSheet({ board, group, selected, zh, close, save }: {
  board: Board; group?: Group; selected: string[]; zh: boolean; close: () => void; save: (group: Group) => void
}) {
  const [name, setName] = useState(group?.name ?? `${zh ? '任务分区' : 'Group'} ${(board.groups?.length ?? 0) + 1}`)
  const [icon, setIcon] = useState(group?.icon ?? '✦')
  const [color, setColor] = useState(group?.color ?? groupColors[(board.groups?.length ?? 0) % groupColors.length])
  const [members, setMembers] = useState(() => new Set(group?.members ?? selected))
  const title = group ? (zh ? '编辑分区' : 'Edit group') : (zh ? '创建分区' : 'Create group')
  const moved = board.groups?.some(g => g.id !== group?.id && g.members.some(id => members.has(id)))
  const colors = zh ? ['蓝', '青', '紫', '橙', '粉', '灰'] : ['Blue', 'Teal', 'Purple', 'Orange', 'Pink', 'Gray']
  function submit() {
    if (name.trim() && members.size) save({ id: group?.id ?? crypto.randomUUID(), name: name.trim(),
      icon: Array.from(icon.trim()).slice(0, 6).join('') || '✦', color, members: [...members], collapsed: !!group?.collapsed })
  }
  return <Sheet title={title} close={close}>
    <div className="ic-row ic-group-fields" onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) submit() }}>
      <input value={name} maxLength={80} aria-label={zh ? '分区名称' : 'Group name'} onFocus={e => e.target.select()} onChange={e => setName(e.target.value)} />
      <input value={icon} maxLength={12} aria-label={zh ? '图标' : 'Icon'} onChange={e => setIcon(e.target.value)} />
    </div>
    <div className="ic-row ic-group-color">{groupColors.map((value, i) => <button key={value} aria-label={colors[i]} title={colors[i]}
      style={{ backgroundColor: value }} aria-pressed={value === color} onClick={() => setColor(value)}>{value === color && <Check />}</button>)}</div>
    <p>{zh ? `已选 ${members.size} 个窗口` : `${members.size} selected`}{moved && (zh ? ' · 将从原分区移入' : ' · Will move from another group')}</p>
    <div className="ic-results ic-members">{board.cards.map(card => {
      const source = board.groups?.find(g => g.id !== group?.id && g.members.includes(card.id))
      const name = cardName(card, zh, board.cards)
      return <button key={card.id} title={name} aria-pressed={members.has(card.id)} onClick={() => {
        const next = new Set(members)
        if (next.has(card.id)) next.delete(card.id); else next.add(card.id)
        setMembers(next)
      }}><span>{name}</span>{source && <small>{source.name}</small>}{members.has(card.id) && <Check />}</button>
    })}</div>
    <div className="ic-actions">
      {group && <button className="ic-danger" onClick={() => save({ ...group, members: [] })}>{zh ? '解散并保留窗口' : 'Ungroup'}</button>}
      <button onClick={close}>{zh ? '取消' : 'Cancel'}</button>
      <button className="ic-primary" disabled={!members.size || !name.trim()} onClick={submit}>{group ? (zh ? '保存' : 'Save') : title}</button>
    </div>
  </Sheet>
}
