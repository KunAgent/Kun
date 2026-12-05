import { useState, type FormEvent } from 'react'
import { ListExitRow } from '../../components/sidebar/ListExitRow'
import { useListExitMotion } from '../../components/sidebar/use-list-exit-motion'
import type { DesktopCopy } from './copy'
import { DesktopDialog, DesktopError, useOrganizationSave } from './dialog'
import type { DesktopNamedItem, DesktopOrganizationChange, DesktopOrganizationSnapshot } from './model'

type Apply = (change: DesktopOrganizationChange) => Promise<boolean>
type BaseProps = { snapshot: DesktopOrganizationSnapshot; copy: DesktopCopy; close: () => void; disabled: boolean }
type Entity = 'group' | 'list' | 'tag'
type ManagePage = { mode: 'browse' } | { mode: 'edit'; kind: Entity; id?: string } | { mode: 'delete'; kind: Entity; item: DesktopNamedItem }
type ManagedRowItem = { key: string; kind: Entity; item: DesktopNamedItem; prefix?: string }

export function ManageOrganizationDialog({ snapshot, copy, close, disabled, apply, section, initialCreate }: BaseProps & {
  apply: Apply; section: 'lists' | 'tags'; initialCreate?: Entity
}) {
  const [page, setPage] = useState<ManagePage>(initialCreate ? { mode: 'edit', kind: initialCreate } : { mode: 'browse' })
  const [name, setName] = useState('')
  const [groupId, setGroupId] = useState<string | null>(null)
  const { busy, error, setError, save } = useOrganizationSave(copy.failure)
  const rowExits = useListExitMotion<ManagedRowItem>(entry => entry.key)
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
  const groupRows = rowExits.merge(
    'group',
    snapshot.groups.map(group => ({ key: `group:${group.id}`, kind: 'group', item: group }))
  )
  const listRows = rowExits.merge(
    'list',
    snapshot.lists.map(list => ({
      key: `list:${list.id}`,
      kind: 'list',
      item: list,
      prefix: snapshot.groups.find(group => group.id === list.groupId)?.name ?? copy.ungrouped
    }))
  )
  const tagRows = rowExits.merge(
    'tag',
    snapshot.tags.map(tag => ({ key: `tag:${tag.id}`, kind: 'tag', item: tag }))
  )
  const renderRow = ({ item: entry, exiting }: { item: ManagedRowItem; exiting: boolean }) => {
    const { kind, item, prefix } = entry
    const content = (
      <>
        <span className="dnt-name" title={item.name}>{prefix && <small>{prefix} / </small>}{item.name}</span>
        <span className="dnt-manage-actions">
          <button type="button" className="dnt-button dnt-manage-action" onClick={() => startEdit(kind, item)} disabled={disabled || exiting}>
            {kind === 'list' ? copy.edit : copy.rename}<span className="dnt-sr-only">: {item.name}</span>
          </button>
          <button type="button" className="dnt-button dnt-danger dnt-manage-action" disabled={disabled || exiting}
            onClick={() => setPage({ mode: 'delete', kind, item })}>
            {kind === 'group' ? copy.dissolve : copy.delete}<span className="dnt-sr-only">: {item.name}</span>
          </button>
        </span>
      </>
    )
    if (!exiting) return <li key={entry.key}>{content}</li>
    return (
      <ListExitRow key={entry.key} as="li" exiting>
        <div className="flex items-center gap-[6px]">{content}</div>
      </ListExitRow>
    )
  }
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
            <ul>{groupRows.map(renderRow)}</ul>
          </section>
          <section className="dnt-manage">
            <div className="dnt-manage-heading"><h3>{copy.lists}</h3>
              <button type="button" className="dnt-button" onClick={() => startEdit('list')} disabled={disabled}>{copy.addList}</button></div>
            <ul>{listRows.map(renderRow)}</ul>
          </section>
        </> : <section className="dnt-manage">
          <div className="dnt-manage-heading"><h3>{copy.tags}</h3>
            <button type="button" className="dnt-button" onClick={() => startEdit('tag')} disabled={disabled}>{copy.addTag}</button></div>
          <ul>{tagRows.map(renderRow)}</ul>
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
            const rowKey = `${kind}:${item.id}`
            rowExits.hold(rowKey)
            if (await save(() => apply({ type: `delete-${kind}`, id: item.id }))) {
              rowExits.commit(rowKey)
              toBrowse()
            } else {
              rowExits.cancel(rowKey)
            }
          }}>{page.kind === 'group' ? copy.dissolve : copy.delete}</button>
        </footer>
      </>}
    </DesktopDialog>
  )
}
