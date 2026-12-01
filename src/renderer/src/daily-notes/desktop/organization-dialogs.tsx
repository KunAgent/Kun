import { useState, type FormEvent } from 'react'
import type { DesktopCopy } from './copy'
import { DesktopDialog, DesktopError, useOrganizationSave } from './dialog'
import type { DesktopNamedItem, DesktopOrganizationChange, DesktopOrganizationSnapshot } from './model'

type Apply = (change: DesktopOrganizationChange) => Promise<boolean>
type BaseProps = { snapshot: DesktopOrganizationSnapshot; copy: DesktopCopy; close: () => void; disabled: boolean }
type Entity = 'group' | 'list' | 'tag'
type ManagePage = { mode: 'browse' } | { mode: 'edit'; kind: Entity; id?: string } | { mode: 'delete'; kind: Entity; item: DesktopNamedItem }

export function ManageOrganizationDialog({ snapshot, copy, close, disabled, apply, section, initialCreate }: BaseProps & {
  apply: Apply; section: 'lists' | 'tags'; initialCreate?: Entity
}) {
  const [page, setPage] = useState<ManagePage>(initialCreate ? { mode: 'edit', kind: initialCreate } : { mode: 'browse' })
  const [name, setName] = useState('')
  const [groupId, setGroupId] = useState<string | null>(null)
  const { busy, error, setError, save } = useOrganizationSave(copy.failure)
  const title = section === 'tags' ? copy.manageTags : copy.manageLists
  const addLabel = { group: copy.addGroup, list: copy.addList, tag: copy.addTag }
  const entities = { group: snapshot.groups, list: snapshot.lists, tag: snapshot.tags }
  const toBrowse = () => { setError(null); setPage({ mode: 'browse' }) }
  const startEdit = (kind: Entity, item?: DesktopNamedItem) => {
    setName(item?.name ?? '')
    setGroupId(kind === 'list' ? snapshot.lists.find(list => list.id === item?.id)?.groupId ?? null : null)
    setError(null)
    setPage({ mode: 'edit', kind, id: item?.id })
  }
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (disabled || page.mode !== 'edit') return
    const trimmed = name.trim()
    if (!trimmed) return
    const { kind, id } = page
    if (entities[kind].some(item => item.id !== id && item.name.toLocaleLowerCase() === trimmed.toLocaleLowerCase()
      && (kind !== 'list' || snapshot.lists.find(list => list.id === item.id)?.groupId === groupId))) {
      setError(copy.duplicate)
      return
    }
    const change: DesktopOrganizationChange = kind === 'list'
      ? (id ? { type: 'update-list', id, name: trimmed, groupId } : { type: 'create-list', name: trimmed, groupId })
      : (id ? { type: `rename-${kind}`, id, name: trimmed } : { type: `create-${kind}`, name: trimmed })
    if (await save(() => apply(change))) {
      if (initialCreate) close()
      else toBrowse()
    }
  }
  const row = (kind: Entity, item: DesktopNamedItem, prefix?: string) => (
    <li key={item.id}>
      <span className="dnt-name" title={item.name}>{prefix && <small>{prefix} / </small>}{item.name}</span>
      <button type="button" className="dnt-button" onClick={() => startEdit(kind, item)} disabled={disabled}>
        {kind === 'list' ? copy.edit : copy.rename}<span className="dnt-sr-only">: {item.name}</span>
      </button>
      <button type="button" className="dnt-button dnt-danger" disabled={disabled}
        onClick={() => setPage({ mode: 'delete', kind, item })}>
        {kind === 'group' ? copy.dissolve : copy.delete}<span className="dnt-sr-only">: {item.name}</span>
      </button>
    </li>
  )
  const heading = page.mode === 'browse' ? title
    : page.mode === 'edit' ? (page.id ? `${copy.edit}: ${entities[page.kind].find(item => item.id === page.id)?.name ?? ''}` : addLabel[page.kind])
      : page.kind === 'group' ? copy.dissolveTitle(page.item.name) : copy.deleteTitle(page.item.name)
  const dismiss = page.mode === 'browse' || initialCreate ? close : toBrowse
  return (
    <DesktopDialog title={heading} closeLabel={copy.close} onClose={dismiss} busy={busy}
      focusKey={page.mode === 'browse' ? (section === 'tags' ? 'tags' : 'lists') : page.mode}>
      {page.mode === 'browse' && <div className="dnt-dialog-body">
        {section === 'lists' ? <>
          <section className="dnt-manage">
            <div className="dnt-manage-heading"><h3>{copy.groups}</h3>
              <button type="button" className="dnt-button" onClick={() => startEdit('group')} disabled={disabled}>{copy.addGroup}</button></div>
            <ul>{snapshot.groups.map(group => row('group', group))}</ul>
          </section>
          <section className="dnt-manage">
            <div className="dnt-manage-heading"><h3>{copy.lists}</h3>
              <button type="button" className="dnt-button" onClick={() => startEdit('list')} disabled={disabled}>{copy.addList}</button></div>
            <ul>{snapshot.lists.map(list => row('list', list, snapshot.groups.find(group => group.id === list.groupId)?.name ?? copy.ungrouped))}</ul>
          </section>
        </> : <section className="dnt-manage">
          <div className="dnt-manage-heading"><h3>{copy.tags}</h3>
            <button type="button" className="dnt-button" onClick={() => startEdit('tag')} disabled={disabled}>{copy.addTag}</button></div>
          <ul>{snapshot.tags.map(tag => row('tag', tag))}</ul>
        </section>}
        <p className="dnt-muted">{copy.localOrganization}</p>
      </div>}
      {page.mode === 'edit' && <form onSubmit={event => void submit(event)}>
        <div className="dnt-dialog-body dnt-form">
          <label>{copy.name}<input data-desktop-initial-focus required value={name} disabled={busy || disabled}
            onChange={event => { setName(event.target.value); setError(null) }} /></label>
          {page.kind === 'list' && <label>{copy.group}<select value={groupId ?? ''} disabled={busy || disabled}
            onChange={event => setGroupId(event.target.value || null)}>
            <option value="">{copy.ungrouped}</option>
            {snapshot.groups.map(group => <option key={group.id} value={group.id}>{group.name}</option>)}
          </select></label>}
          <DesktopError error={error} />
        </div>
        <footer><button type="button" className="dnt-button" disabled={busy} onClick={dismiss}>{copy.cancel}</button>
          <button type="submit" className="dnt-button dnt-primary" disabled={busy || disabled || !name.trim()}>{copy.save}</button></footer>
      </form>}
      {page.mode === 'delete' && <>
        <div className="dnt-dialog-body">
          <p>{page.kind === 'group' ? copy.deleteGroupInfo : page.kind === 'list' ? copy.deleteListInfo : copy.deleteTagInfo}</p>
          <DesktopError error={error} />
        </div>
        <footer>
          <button type="button" className="dnt-button" data-desktop-initial-focus disabled={busy} onClick={toBrowse}>{copy.cancel}</button>
          <button type="button" className="dnt-button dnt-danger" disabled={busy || disabled} onClick={async () => {
            const { kind, item } = page
            if (await save(() => apply({ type: `delete-${kind}`, id: item.id }))) toBrowse()
          }}>{page.kind === 'group' ? copy.dissolve : copy.delete}</button>
        </footer>
      </>}
    </DesktopDialog>
  )
}
