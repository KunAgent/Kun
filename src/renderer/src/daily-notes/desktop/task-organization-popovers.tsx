import { useState, type KeyboardEvent, type RefObject } from 'react'
import { Folder, Inbox, List, Plus, Search } from 'lucide-react'
import { AnchorPopover } from './anchor-popover'
import type { DesktopCopy } from './copy'
import { DesktopError, useOrganizationSave } from './dialog'
import { desktopListPath, desktopMoveDestinations, type DesktopOrganizationSnapshot } from './model'

type PickerProps = {
  id: string; anchor: RefObject<HTMLButtonElement | null>; snapshot: DesktopOrganizationSnapshot;
  copy: DesktopCopy; close: (restore: boolean) => void; disabled: boolean
}

function PickerStatus({ busy, error, copy }: { busy: boolean; error: string | null; copy: DesktopCopy }) {
  if (!busy && !error) return null
  return <div className="dnt-picker-status">
    {busy && <p className="dnt-muted" role="status">{copy.saving}</p>}<DesktopError error={error} />
  </div>
}

export function MoveTaskPopover({ id, anchor, snapshot, copy, close, disabled, from, move }: PickerProps & {
  from: string | null; move: (listId: string | null) => Promise<boolean>
}) {
  const [query, setQuery] = useState('')
  const { busy, error, save } = useOrganizationSave(copy.failure)
  const groups = desktopMoveDestinations(snapshot, query, copy.inbox, copy.ungrouped)
  async function submit(to: string | null) {
    if (busy || disabled || to === from) return
    if (await save(() => move(to))) close(true)
  }
  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (busy || disabled || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return
    const choices = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button.dnt-destination:not(:disabled)')]
    if (!choices.length) return
    const current = choices.indexOf(event.target as HTMLButtonElement)
    const next = event.key === 'ArrowDown' ? (current + 1) % choices.length : (current <= 0 ? choices.length - 1 : current - 1)
    event.preventDefault()
    choices[next].focus()
  }
  return <AnchorPopover id={id} title={copy.moveTask} anchor={anchor} busy={busy} onDismiss={close}>
    <div onKeyDown={navigate}>
      <label className="dnt-search"><Search size={16} />
        <input type="search" placeholder={copy.searchLists} aria-label={copy.searchLists} value={query}
          readOnly={busy} onChange={event => setQuery(event.currentTarget.value)} />
      </label>
      <p className="dnt-picker-hint">{copy.current}: {desktopListPath(snapshot, from, copy.inbox)}</p>
      {groups.map(group => <div className="dnt-destinations" key={group.id === null ? 'inbox' : `group:${group.id}`}>
        {group.name && <h4><Folder size={14} />{group.name}</h4>}
        {group.items.map(item => <button type="button" className="dnt-button dnt-destination" key={item.id ?? ''}
          disabled={item.id === from} aria-disabled={busy || disabled || undefined} onClick={() => void submit(item.id)}>
          {item.id === null ? <Inbox size={16} /> : <List size={16} />}{item.name}
        </button>)}
      </div>)}
      {!groups.length && <p className="dnt-picker-hint">{copy.noDestinations}</p>}
    </div>
    <PickerStatus busy={busy} error={error} copy={copy} />
    <p className="dnt-picker-hint">{copy.moveHint}</p>
  </AnchorPopover>
}

export function TaskTagsPopover({ id, anchor, snapshot, copy, close, disabled, current, saveTags, createTag }: PickerProps & {
  current: readonly string[]; saveTags: (ids: string[]) => Promise<boolean>; createTag?: (name: string) => Promise<boolean>
}) {
  const [query, setQuery] = useState('')
  const { busy, error, setError, save } = useOrganizationSave(copy.failure)
  const name = query.trim()
  const needle = name.toLocaleLowerCase()
  const options = snapshot.tags.filter(tag => tag.name.toLocaleLowerCase().includes(needle))
  const newName = Boolean(name && !options.some(tag => tag.name.toLocaleLowerCase() === needle))
  const blocked = busy || disabled

  return <AnchorPopover id={id} title={copy.editTags} anchor={anchor} busy={busy} onDismiss={close}>
    <form onSubmit={async event => {
      event.preventDefault()
      if (!blocked && newName && createTag && await save(() => createTag(name), copy.createTagFailed)) setQuery('')
    }}>
      <label className="dnt-search"><Search size={16} />
        <input type="search" placeholder={createTag ? copy.searchOrCreateTags : copy.searchTags} aria-label={copy.searchTags}
          value={query} readOnly={busy} onChange={event => { setQuery(event.currentTarget.value); setError(null) }} />
      </label>
      <fieldset className="dnt-choices">
        <legend className="dnt-sr-only">{copy.tags}</legend>
        {options.map(tag => <label key={tag.id}>
          <input type="checkbox" checked={current.includes(tag.id)} aria-disabled={blocked || undefined}
            onChange={event => {
              if (blocked) return
              const next = event.currentTarget.checked ? [...current, tag.id] : current.filter(id => id !== tag.id)
              void save(() => saveTags(next))
            }} />{tag.name}
        </label>)}
      </fieldset>
      {!options.length && <p className="dnt-picker-hint">{snapshot.tags.length ? copy.noMatchingTags : copy.noTags}</p>}
      {createTag && <button type="submit" className="dnt-button" aria-disabled={blocked || !newName}>
        <Plus size={16} />{newName ? copy.createAndSelect(name) : copy.addTag}
      </button>}
      <PickerStatus busy={busy} error={error} copy={copy} />
      <p className="dnt-picker-hint">{copy.tagsHint}</p>
    </form>
  </AnchorPopover>
}
