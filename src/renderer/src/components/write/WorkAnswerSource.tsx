import { useContext, useEffect, useMemo, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowUpRight, BookOpen, FilePlus2, Undo2 } from 'lucide-react'
import type { ChatBlock } from '../../agent/types'
import type { Turn } from '../chat/message-timeline-turns'
import { CopyFeedbackButton } from '../chat/message-timeline-bubble-support'
import { WorkAnswerScope, type WorkAnswerActions } from './work-answer-scope'
import { answerWithSources, workAnswerCitations } from './work-answer-sources'
import type { AnswerUndo } from '../../write/work-answer-editor'

type Answer = Extract<ChatBlock, { kind: 'assistant' }>
const action = 'inline-flex min-w-0 max-w-full items-center gap-1 rounded-md px-1 py-1 hover:bg-ds-hover hover:text-ds-ink'

function AppendAnswer({ target, text }: { target: NonNullable<WorkAnswerActions['target']>; text: string }): ReactElement {
  const { t } = useTranslation('common')
  const [pending, setPending] = useState<typeof target | null>(null)
  const [receipt, setReceipt] = useState<{ target: typeof target; undo: AnswerUndo } | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!receipt) return
    const timer = window.setTimeout(() => setReceipt(null), 15000)
    return () => window.clearTimeout(timer)
  }, [receipt])
  if (receipt?.target === target) return (
    <button type="button" className={action} title={target.relative} onClick={() => {
      setReceipt(null)
      setFailed(!receipt.undo())
    }}><Undo2 size={13} />{t('workAnswerUndo')}</button>
  )
  if (pending === target) return (
    <div className="flex min-w-0 basis-full flex-wrap items-center gap-1">
      <span className="basis-full break-all text-ds-ink" dir="auto">{t('workAnswerDestination', { name: target.relative })}</span>
      <button type="button" className={action} onClick={() => {
        setPending(null)
        try {
          const undo = target.append(text)
          if (undo) setReceipt({ target, undo })
          setFailed(!undo)
        } catch { setFailed(true) }
      }}>{t('workAnswerConfirm')}</button>
      <button type="button" className={action} onClick={() => setPending(null)}>{t('workAnswerCancel')}</button>
    </div>
  )
  return <>
    <button type="button" className={action} title={target.relative} onClick={() => { setFailed(false); setPending(target) }}>
      <FilePlus2 size={13} />{t('workAnswerInsert')}
    </button>
    {failed && <span role="status">{t('workAnswerChanged')}</span>}
  </>
}

function Sources({ turn, answer, scope }: { turn: Turn; answer: Answer; scope: WorkAnswerActions }): ReactElement | null {
  const { t } = useTranslation('common')
  const [failed, setFailed] = useState(false)
  const sources = useMemo(() => workAnswerCitations(turn, answer, scope.root), [turn, answer, scope.root])
  if (!sources.length) return null
  const label = t('workQuotedSources')
  const text = answerWithSources(answer.text, label, sources.map((item) => item.label))
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 rounded-xl bg-ds-hover px-2.5 py-1.5 text-xs text-ds-muted">
      <span className="sr-only">{label}</span>
      {sources.map((source, index) => (
        <button key={index} type="button" disabled={!source.path} title={source.relative ?? source.label}
          className={`${action} basis-full text-left enabled:cursor-pointer disabled:cursor-default`}
          onClick={async () => {
            setFailed(false)
            try { setFailed(!await scope.open(source)) } catch { setFailed(true) }
          }}>
          <BookOpen size={14} aria-hidden className="shrink-0" />
          <span className="truncate" dir="auto">{source.label}</span>
          {source.path && <ArrowUpRight size={13} aria-hidden className="shrink-0" />}
        </button>
      ))}
      {failed && <span role="status" className="basis-full">{t('workAnswerUnavailable')}</span>}
      <CopyFeedbackButton copyLabel={t('workCopyAnswerWithSources')} text={text} />
      {scope.target && <AppendAnswer key={scope.target.relative} target={scope.target} text={text} />}
    </div>
  )
}

export function WorkAnswerSource({ turn, answer }: { turn: Turn; answer?: Answer }): ReactElement | null {
  const scope = useContext(WorkAnswerScope)
  return scope && answer ? <Sources key={answer.id} turn={turn} answer={answer} scope={scope} /> : null
}
