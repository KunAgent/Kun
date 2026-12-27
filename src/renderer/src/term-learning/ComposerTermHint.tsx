import { useEffect, useLayoutEffect, useMemo, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { BookOpen, X } from 'lucide-react'
import { learningSession, useLearningSession } from './learning-preference'
import { useTermBook, type BookEntry } from './term-book'
import { buildTermIndex, type TermMatch } from './term-recall'
import { showDraftReference } from './term-reference'

type Props = { text: string; root: string; threadId: string | null; composing: boolean }

export function ComposerTermHint(props: Props): ReactElement | null {
  const session = useLearningSession()
  if (!session || !props.root || !props.text?.trim()) return null
  return <ProjectHint key={JSON.stringify([session, props.root, props.threadId])} {...props} session={session} />
}

function ProjectHint({ text, root, threadId, composing, session }: Props & { session: string }): ReactElement | null {
  const book = useTermBook(root)
  const lookup = useMemo(() => buildTermIndex(book), [book])
  const query = text.trim()
  const [result, setResult] = useState<{ text: string; match: TermMatch | null; book: BookEntry[] }>()
  const [ignored, setIgnored] = useState<string>()
  useEffect(() => {
    if (composing || !book.length || query.length > 1000) return
    const timer = window.setTimeout(() => {
      if (learningSession() === session) setResult({ text: query, match: lookup(query), book })
    }, 250)
    return () => window.clearTimeout(timer)
  }, [query, composing, lookup, book, session])
  const hit = !composing && result?.text === query && result.book === book ? result.match : null
  // Only show a removable reference the user already authorized in the glossary.
  // A fuzzy match or a manual entry must never be attached just to avoid asking.
  if (!hit?.strong || !hit.entry.automatic || ignored === hit.entry.revision) return null
  return <TermChip key={hit.entry.revision} entry={hit.entry} session={session} root={root} threadId={threadId}
    text={query} onIgnore={() => setIgnored(hit.entry.revision)} />
}

function TermChip({ entry, root, text, threadId, session, onIgnore }: Omit<Props, 'composing'> & {
  entry: BookEntry; session: string; onIgnore: () => void
}): ReactElement {
  const { t } = useTranslation('common')
  useLayoutEffect(() => {
    return showDraftReference({ root, text, threadId, reference: { session, revision: entry.revision, automatic: true } })
  }, [root, threadId, text, session, entry.revision])
  return (
    <div data-term-hint className="ds-no-drag flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 px-3 py-1 text-[12px] text-ds-muted">
      <BookOpen className="size-3.5 shrink-0" aria-hidden />
      <span aria-live="polite" className="break-words [overflow-wrap:anywhere]">
        {t('learningUsed', { term: entry.term })}
      </span>
      <button type="button" aria-label={t('learningRemove')} onClick={onIgnore} className="rounded-md p-1 hover:bg-ds-hover">
        <X className="size-3.5" aria-hidden />
      </button>
    </div>
  )
}
