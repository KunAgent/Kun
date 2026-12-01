import { useState } from 'react'
import { CalendarDays, CalendarRange, ChevronDown, ChevronRight, Folder, Inbox, List, MoreHorizontal, Plus, SquareCheck, Tag } from 'lucide-react'
import type { DesktopCopy } from './copy'
import { desktopScopeKey, filterDesktopTasks, type DesktopOrganizationSnapshot, type DesktopScope, type DesktopTask } from './model'

export function scopeName(copy: DesktopCopy, snapshot: DesktopOrganizationSnapshot, scope: DesktopScope) {
  return scope.kind === 'list' ? snapshot.lists.find(list => list.id === scope.id)?.name ?? copy.inbox : copy[scope.kind]
}

export function DesktopNavigation({ copy, snapshot, tasks, today, scope, tags, onScope, onTag, onManage, disabled, inert, hidden, id }: {
  copy: DesktopCopy; snapshot: DesktopOrganizationSnapshot; tasks: readonly DesktopTask[]; today: string;
  scope: DesktopScope; tags: readonly string[]; onScope: (scope: DesktopScope) => void; onTag: (tag: string) => void;
  onManage: (section: 'lists' | 'tags', create?: 'list' | 'tag') => void; disabled: boolean; inert: boolean; hidden: boolean; id: string
}) {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set())
  const current = desktopScopeKey(scope)
  const navItem = (target: DesktopScope, Icon: typeof List, nested = false) => {
    const id = desktopScopeKey(target)
    const total = filterDesktopTasks(tasks, snapshot, target, [], today)
      .filter(task => target.kind === 'completed' || !task.done).length
    return <button type="button" key={id} className={`dnt-nav-item${nested ? ' dnt-nav-child' : ''}`}
      aria-current={current === id ? 'page' : undefined} onClick={() => onScope(target)}>
      <Icon size={16} /><span className="dnt-ellipsis">{scopeName(copy, snapshot, target)}</span>
      {total > 0 && <small>{total}</small>}
    </button>
  }
  const actions = (section: 'lists' | 'tags') => <span className="dnt-side-actions">
    <button type="button" className="dnt-icon" aria-haspopup="dialog" aria-label={section === 'lists' ? copy.manageLists : copy.manageTags}
      disabled={disabled} onClick={() => onManage(section)}><MoreHorizontal size={16} /></button>
    <button type="button" className="dnt-icon" aria-haspopup="dialog" aria-label={section === 'lists' ? copy.addList : copy.addTag}
      disabled={disabled} onClick={() => onManage(section, section === 'lists' ? 'list' : 'tag')}><Plus size={16} /></button>
  </span>
  const ungrouped = snapshot.lists.filter(list => !snapshot.groups.some(group => group.id === list.groupId))
  return (
    <nav className="dnt-side" id={id} aria-label={copy.navigation} inert={inert} hidden={hidden}>
      {navItem({ kind: 'today' }, CalendarDays)}
      {navItem({ kind: 'week' }, CalendarRange)}
      {navItem({ kind: 'inbox' }, Inbox)}
      <div className="dnt-side-heading">{copy.lists}{actions('lists')}</div>
      {navItem({ kind: 'all' }, List)}
      {snapshot.groups.map(group => {
        const expanded = !collapsed.has(group.id)
        const Chevron = expanded ? ChevronDown : ChevronRight
        return <div key={group.id}>
          <button type="button" className="dnt-nav-item" aria-expanded={expanded} onClick={() => setCollapsed(previous => {
            const next = new Set(previous)
            if (expanded) next.add(group.id)
            else next.delete(group.id)
            return next
          })}><Chevron size={14} /><Folder size={16} /><span className="dnt-ellipsis">{group.name}</span></button>
          {expanded && snapshot.lists.filter(list => list.groupId === group.id)
            .map(list => navItem({ kind: 'list', id: list.id }, List, true))}
        </div>
      })}
      {ungrouped.length > 0 && <div>
        <div className="dnt-side-caption">{copy.ungrouped}</div>
        {ungrouped.map(list => navItem({ kind: 'list', id: list.id }, List, true))}
      </div>}
      <div className="dnt-side-heading">{copy.tags}{actions('tags')}</div>
      {snapshot.tags.map(tag => <button type="button" key={tag.id} className="dnt-nav-item"
        aria-pressed={tags.includes(tag.id)} onClick={() => onTag(tag.id)}><Tag size={16} /><span className="dnt-ellipsis">{tag.name}</span></button>)}
      <div className="dnt-side-end">{navItem({ kind: 'completed' }, SquareCheck)}</div>
    </nav>
  )
}
