import { useId, useState, type ReactNode } from 'react'
import { CalendarDays, CalendarRange, ChevronRight, CircleDashed, Folder, History, Inbox, List, ListChecks, Monitor, MoreHorizontal, Plus, SquareCheck, Tag } from 'lucide-react'
import type { DesktopCopy } from './copy'
import { desktopListColor, desktopScopeKey, filterDesktopTasks, type DesktopOrganizationSnapshot, type DesktopScope, type DesktopTask } from './model'

export function scopeName(copy: DesktopCopy, snapshot: DesktopOrganizationSnapshot, scope: DesktopScope) {
  return scope.kind === 'list' ? snapshot.lists.find(list => list.id === scope.id)?.name ?? copy.inbox : copy[scope.kind]
}

export type DesktopDidaSyncAction = {
  label: string
  phase: string
  conflicts: number
  onOpen: () => void
}

export function DesktopNavigation({ copy, snapshot, tasks, today, scope, tags, onScope, onTag, onManage, didaSyncAction, disabled, inert, hidden, id }: {
  copy: DesktopCopy; snapshot: DesktopOrganizationSnapshot; tasks: readonly DesktopTask[]; today: string;
  scope: DesktopScope; tags: readonly string[]; onScope: (scope: DesktopScope) => void; onTag: (tag: string) => void;
  onManage: (section: 'lists' | 'tags', create?: 'list' | 'tag') => void; didaSyncAction?: DesktopDidaSyncAction;
  disabled: boolean; inert: boolean; hidden: boolean; id: string
}) {
  const current = desktopScopeKey(scope)
  const navItem = (target: DesktopScope, Icon: typeof List, nested = false) => {
    const id = desktopScopeKey(target)
    const total = filterDesktopTasks(tasks, snapshot, target, [], today)
      .filter(task => target.kind === 'completed' || !task.done).length
    return <button type="button" key={id} className={`dnt-nav-item${nested ? ' dnt-nav-child' : ''}`}
      aria-current={current === id ? 'page' : undefined} onClick={() => onScope(target)}>
      {target.kind === 'list' ? <span className="dnt-list-dot" data-list-color={desktopListColor(target.id)} aria-hidden="true" /> : <Icon size={16} aria-hidden="true" />}
      <span className="dnt-ellipsis">{scopeName(copy, snapshot, target)}</span>
      {total > 0 && target.kind !== 'completed' && <small>{total}</small>}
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
      {navItem({ kind: 'undated' }, CircleDashed)}
      {navItem({ kind: 'all' }, List)}
      {navItem({ kind: 'completed' }, SquareCheck)}
      {scope.kind === 'earlier' && navItem({ kind: 'earlier' }, History)}
      <SideDisclosure label={copy.lists} actions={actions('lists')}>
        {snapshot.groups.map(group => <SideDisclosure key={group.id} label={group.name} group>
          {snapshot.lists.filter(list => list.groupId === group.id).map(list => navItem({ kind: 'list', id: list.id }, List, true))}
        </SideDisclosure>)}
        {ungrouped.map(list => navItem({ kind: 'list', id: list.id }, List))}
      </SideDisclosure>
      <SideDisclosure label={copy.tags} actions={actions('tags')}>
        {snapshot.tags.map(tag => <button type="button" key={tag.id} className="dnt-nav-item"
          aria-pressed={tags.includes(tag.id)} onClick={() => onTag(tag.id)}><Tag size={16} aria-hidden="true" /><span className="dnt-ellipsis">{tag.name}</span></button>)}
      </SideDisclosure>
      {didaSyncAction && (
        <button
          type="button"
          className="dnt-nav-item dnt-side-dida"
          aria-haspopup="dialog"
          onClick={didaSyncAction.onOpen}
        >
          <span className="dnt-side-dida-dot" data-phase={didaSyncAction.conflicts > 0 ? 'error' : didaSyncAction.phase} aria-hidden="true" />
          <ListChecks size={15} aria-hidden="true" />
          <span className="dnt-ellipsis">{didaSyncAction.label}</span>
          {didaSyncAction.conflicts > 0 && (
            <span className="dnt-side-dida-badge">{didaSyncAction.conflicts}</span>
          )}
        </button>
      )}
      <footer className="dnt-side-end" title={copy.localOrganization}><Monitor size={15} aria-hidden="true" />{copy.localLabels}</footer>
    </nav>
  )
}

function SideDisclosure({ label, actions, children, group = false }: {
  label: string; actions?: ReactNode; children: ReactNode; group?: boolean
}) {
  const id = useId()
  const [open, setOpen] = useState(true)
  return <div>
    <div className={group ? undefined : 'dnt-side-heading'}>
      <button type="button" className={group ? 'dnt-nav-item dnt-side-fold' : 'dnt-side-fold'}
        aria-expanded={open} aria-controls={id} onClick={() => setOpen(value => !value)}>
        <ChevronRight size={14} aria-hidden="true" />{group && <Folder size={15} aria-hidden="true" />}
        <span className="dnt-ellipsis">{label}</span>
      </button>
      {actions}
    </div>
    <div id={id} hidden={!open}>{children}</div>
  </div>
}
