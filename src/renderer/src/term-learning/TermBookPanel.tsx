import { useMemo, useState, type FormEvent, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { BookOpen, Plus, Search } from 'lucide-react'
import { workspaceRootScopeKey } from '../lib/workspace-path'
import { useChatStore } from '../store/chat-store'
import { useLearningSession } from './learning-preference'
import { learningSaveError } from './learning-actions'
import { normalizePhrase, splitPhrases, updateTerm, useTermBook, validTerm, type BookEntry } from './term-book'

const field = 'min-w-0 rounded-xl border border-ds-border bg-ds-card px-3 py-2 text-[13px] text-ds-ink focus:border-accent'
const action = 'rounded-lg px-3 py-2 text-[13px] font-medium text-ds-ink hover:bg-ds-hover'
const primary = 'inline-flex items-center justify-center gap-1.5 rounded-xl bg-accent px-3 py-2 text-[13px] font-medium text-white disabled:opacity-50'

/** Use a project selector even if the project has not produced any files yet. */
export function TermBookPanel({ project, projects }: { project: string; projects: { root: string }[] }): ReactElement {
  const { t } = useTranslation('common')
  const current = useChatStore(state => state.threads.find(item => item.id === state.activeThreadId)?.workspace || state.workspaceRoot)
  const roots = useChatStore(state => state.codeWorkspaceRoots)
  const options = [...new Set([project, current, ...(roots ?? []), ...projects.map(item => item.root)]
    .map(workspaceRootScopeKey).filter(Boolean))]
  const [selected, setSelected] = useState('')
  const root = options.includes(selected) ? selected : options[0]
  return (
    <section className="flex min-w-0 flex-col gap-4" aria-label={t('learningBook')}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="flex items-center gap-2 text-[17px] font-semibold text-ds-ink"><BookOpen className="size-5" aria-hidden />{t('learningBook')}</h3>
        {root && <label className="flex min-w-0 max-w-full items-center gap-2 text-[13px] text-ds-muted">
          {t('artifactsFieldProject')}
          <select className={`${field} max-w-[min(480px,65vw)] truncate`} value={root} title={root}
            onChange={event => setSelected(event.target.value)}>
            {options.map(path => <option key={path} value={path}>{path}</option>)}
          </select>
        </label>}
      </div>
      {root ? <ProjectBook key={root} root={root} /> : <p className="text-ds-muted">{t('memoryCodeChooseProject')}</p>}
    </section>
  )
}

function ProjectBook({ root }: { root: string }): ReactElement {
  const { t } = useTranslation('common')
  const session = useLearningSession()
  const book = useTermBook(root)
  const [query, setQuery] = useState('')
  const [editing, setEditing] = useState<BookEntry | 'new' | null>(null)
  const [deleting, setDeleting] = useState<BookEntry | null>(null)
  const visible = useMemo(() => {
    const filter = normalizePhrase(query)
    return filter ? book.filter(row => [row.term, ...row.aliases, ...row.contexts].some(s => normalizePhrase(s).includes(filter))) : book
  }, [book, query])
  const remove = (entry: BookEntry): void => {
    if (!updateTerm(root, entry, null)) learningSaveError()
    setDeleting(null)
  }
  return (
    <>
      <p className="text-[13px] leading-5 text-ds-muted">{session ? t('learningBookIntro') : `${t('learningOff')} · ${t('learningRestore')}`}</p>
      {editing ? (
        <EntryEditor root={root} book={book} prior={editing === 'new' ? null : editing} enabled={!!session}
          onCancel={() => setEditing(null)} onSaved={() => { setQuery(''); setEditing(null) }} />
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className={`${field} flex items-center gap-2 focus-within:border-accent`}>
              <Search className="size-4 shrink-0 text-ds-muted" aria-hidden />
              <input type="search" aria-label={t('learningBook')} placeholder={t('learningTerm')} className="min-w-0 bg-transparent outline-none"
                value={query} onChange={event => { setQuery(event.target.value); setDeleting(null) }} />
            </label>
            <button type="button" className={primary} onClick={() => { setDeleting(null); setEditing('new') }}>
              <Plus className="size-4" aria-hidden />{t('learningAdd')}
            </button>
          </div>
          {!visible.length && <p className="py-10 text-center text-[14px] text-ds-muted">{t(book.length ? 'artifactsEmptyFiltered' : 'learningEmpty')}</p>}
          <ul className="divide-y divide-ds-border">
            {visible.map(row => (
              <li key={row.revision} className="flex flex-wrap items-center justify-between gap-3 py-4">
                <div className="min-w-0 flex-1 basis-60 space-y-1 text-[13px] text-ds-muted [overflow-wrap:anywhere]">
                  <strong className="text-[15px] text-ds-ink">{row.term}</strong>
                  <p>{row.aliases.join(' · ')}</p>
                  <p className="text-[12px] text-ds-faint">{row.contexts.join(' / ')}</p>
                </div>
                {deleting?.revision === row.revision ? (
                  <div className="flex flex-wrap items-center gap-1 text-[13px] text-ds-ink">
                    <span role="alert" className="[overflow-wrap:anywhere]">{t('learningForget', { term: row.term })}</span>
                    <button type="button" className={action} onClick={() => setDeleting(null)}>{t('conversationMemoryCancel')}</button>
                    <button type="button" className={`${action} text-rose-500`} onClick={() => remove(row)}>{t('conversationMemoryDelete')}</button>
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center gap-1">
                    <label className="mr-2 flex items-center gap-1.5 text-[13px] text-ds-muted">
                      <input type="checkbox" checked={row.automatic} disabled={!session} aria-label={`${row.term} · ${t('learningAuto')}`}
                        onChange={event => { if (!updateTerm(root, row, row, event.target.checked)) learningSaveError() }} />
                      {t('learningAuto')}
                    </label>
                    <button type="button" className={action} onClick={() => { setDeleting(null); setEditing(row) }}>{t('conversationMemoryEdit')}</button>
                    <button type="button" className={action} onClick={() => setDeleting(row)}>{t('conversationMemoryDelete')}</button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  )
}

function EntryEditor({ root, prior, book, enabled, onCancel, onSaved }: {
  root: string; prior: BookEntry | null; book: BookEntry[]; enabled: boolean; onCancel: () => void; onSaved: () => void
}): ReactElement {
  const { t } = useTranslation('common')
  const [term, setTerm] = useState(prior?.term ?? '')
  const [aliases, setAliases] = useState(prior?.aliases.join(', ') ?? '')
  const [contexts, setContexts] = useState(prior?.contexts.join(', ') ?? '')
  const [invalid, setInvalid] = useState(false)
  const [automatic, setAutomatic] = useState(prior?.automatic ?? false)
  const save = (event: FormEvent): void => {
    event.preventDefault()
    const next = { term: term.trim(), aliases: splitPhrases(aliases), contexts: splitPhrases(contexts) }
    if (!validTerm(next) || book.some(item => item.revision !== prior?.revision && normalizePhrase(item.term) === normalizePhrase(next.term))) {
      setInvalid(true)
      return
    }
    setInvalid(false)
    if (!updateTerm(root, prior, next, automatic)) return learningSaveError()
    onSaved()
  }
  return (
    <form onSubmit={save} className="grid max-w-2xl gap-4 rounded-2xl border border-ds-border p-4 text-[13px] text-ds-ink">
      <label className="grid gap-1.5">{t('learningTerm')}<input className={field} value={term} onChange={event => setTerm(event.target.value)} maxLength={48} required /></label>
      <label className="grid gap-1.5">{t('learningAliases')}<input className={field} value={aliases} onChange={event => setAliases(event.target.value)} required /></label>
      <label className="grid gap-1.5">{t('learningContexts')}<input className={field} value={contexts} onChange={event => setContexts(event.target.value)} required /></label>
      {enabled && <label className="flex items-center gap-2"><input type="checkbox" checked={automatic} onChange={event => setAutomatic(event.target.checked)} />{t('learningAuto')}</label>}
      {invalid && <p role="alert" className="text-rose-500">{t('learningInvalid')}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" className={action} onClick={onCancel}>{t('conversationMemoryCancel')}</button>
        <button type="submit" className={primary}>{t('conversationMemorySave')}</button>
      </div>
    </form>
  )
}
