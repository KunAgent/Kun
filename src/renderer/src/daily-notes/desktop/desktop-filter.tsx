import { useId } from 'react'
import { X } from 'lucide-react'
import type { DesktopCopy } from './copy'
import { DesktopDialog } from './dialog'
import { desktopListPath, desktopScopeKey, type DesktopOrganizationSnapshot, type DesktopScope } from './model'

export function DesktopFilters({ copy, snapshot, scope, activeTags, onScope, onTag, clear, close }: {
  copy: DesktopCopy; snapshot: DesktopOrganizationSnapshot; scope: DesktopScope; activeTags: readonly string[];
  onScope: (scope: DesktopScope) => void; onTag: (id: string) => void; clear: () => void; close: () => void
}) {
  const id = useId()
  const scopes: DesktopScope[] = [
    { kind: 'all' }, { kind: 'today' }, { kind: 'week' }, { kind: 'inbox' }, { kind: 'completed' }, { kind: 'earlier' },
    ...snapshot.lists.map(list => ({ kind: 'list' as const, id: list.id }))
  ]
  return <DesktopDialog title={copy.filterTitle} closeLabel={copy.close} onClose={close}>
    <div className="dnt-dialog-body">
      <label className="dnt-form-field" htmlFor={id}>{copy.scope}
        <select id={id} data-desktop-initial-focus value={desktopScopeKey(scope)} onChange={event => {
          const next = scopes.find(item => desktopScopeKey(item) === event.target.value)
          if (next) onScope(next)
        }}>
          {scopes.map(item => <option key={desktopScopeKey(item)} value={desktopScopeKey(item)}>
            {item.kind === 'list' ? desktopListPath(snapshot, item.id, copy.inbox) : copy[item.kind]}
          </option>)}
        </select>
      </label>
      <fieldset className="dnt-choices"><legend>{copy.matchAll}</legend>
        {snapshot.tags.map(tag => <label key={tag.id}>
          <input type="checkbox" checked={activeTags.includes(tag.id)} onChange={() => onTag(tag.id)} />{tag.name}
        </label>)}
        {!snapshot.tags.length && <p className="dnt-muted">{copy.noTags}</p>}
      </fieldset>
    </div>
    <footer>
      <button type="button" className="dnt-button" onClick={clear} disabled={!activeTags.length}>{copy.clearTags}</button>
      <button type="button" className="dnt-button dnt-primary" onClick={close}>{copy.close}</button>
    </footer>
  </DesktopDialog>
}

export function ActiveTagFilters({ copy, snapshot, ids, onTag, clear }: {
  copy: DesktopCopy; snapshot: DesktopOrganizationSnapshot; ids: readonly string[]; onTag: (id: string) => void; clear: () => void
}) {
  if (!ids.length) return null
  return <div className="dnt-filters" aria-label={copy.filterTitle}>
    <span>{copy.matchAll}</span>
    {snapshot.tags.filter(tag => ids.includes(tag.id)).map(tag => <span className="dnt-chip" key={tag.id}>
      {tag.name}<button type="button" className="dnt-icon" aria-label={copy.removeTag(tag.name)} onClick={() => onTag(tag.id)}><X size={14} /></button>
    </span>)}
    <button type="button" className="dnt-button" onClick={clear}>{copy.clearTags}</button>
  </div>
}
