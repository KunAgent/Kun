import { useState, type KeyboardEvent, type ReactNode } from 'react'
import { ArrowLeft, Check, ChevronDown, ChevronLeft, ChevronRight, CircleHelp, Copy, Folder, MessageCircleQuestion, PencilLine, Square, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { RoomUserInput } from './rooms-client'
import { roomInputAnswers, useRoomChoiceSubmission, type ChoiceResult } from './RoomChoiceCard'
import { ProjectChoiceDiscussion } from './RoomProjectActions'
import './room-choice-dock.css'

type Question = RoomUserInput['questions'][number]
type DockActions = {
  onAnswered: (id: string, result: ChoiceResult) => Promise<void>
  onStop?: () => Promise<void>
  stopping?: boolean
  onSkipSetup?: () => Promise<void>
  discussionRoomId?: string
}

function ChoicePath({ path }: { path: string }) {
  const { t } = useTranslation('common')
  const [status, setStatus] = useState('')
  const copy = async () => {
    try { await navigator.clipboard.writeText(path); setStatus(t('roomsCopiedMessage')) }
    catch { setStatus(t('roomsRunCopyFailed')) }
  }
  return <div className="choice-path">
    <Folder size={14} aria-hidden="true" /><code>{path}</code>
    <button type="button" title={t('directChoiceCopyPath')} aria-label={t('directChoiceCopyPath')} onClick={() => void copy()}>
      {status ? <span role="status">{status}</span> : <Copy size={14} aria-hidden="true" />}
    </button>
  </div>
}

// Only isolate unambiguous paths. Keep prose, qualifiers and punctuation in their original order.
function ChoicePrompt({ text }: { text: string }) {
  const parts = text.split(/(`(?:~?\/|[A-Za-z]:[\\/])[^`\n]+`|^(?:~?\/|[A-Za-z]:[\\/])[^\r\n]+$)/gm)
  return <>{parts.map((part, i) => i % 2
    ? <ChoicePath key={`${i}:${part}`} path={part.startsWith('`') ? part.slice(1, -1) : part} />
    : part.trim() && <span key={i}>{part.trim()}</span>)}</>
}

export function RoomChoiceReceipt({ prompt, result }: { prompt: string; result?: ChoiceResult }) {
  const { t } = useTranslation('common')
  const Icon = result?.cancelled ? X : result ? Check : CircleHelp
  return <details className="choice-receipt">
    <summary><Icon size={16} aria-hidden="true" />
      <span>{t(!result ? 'directChoiceClosed' : result.cancelled ? 'directChoiceCancelled' : 'directChoiceResolved')}</span>
      <strong>{result?.summary || prompt}</strong><ChevronDown size={14} aria-hidden="true" />
    </summary>
    <p>{prompt}</p>{result?.summary && <strong>{result.summary}</strong>}
  </details>
}

function ChoiceOptions({ question, values, disabled, onChange, numbered }: {
  question: Question; values: string[]; disabled: boolean; onChange: (values: string[]) => void; numbered: boolean
}) {
  const { t } = useTranslation('common')
  const multiple = question.selectionMode === 'multiple'
  const min = question.minSelections ?? 1, max = question.maxSelections ?? question.options.length
  const choose = (label: string) => {
    if (disabled) return
    if (!multiple) onChange([label])
    else if (values.includes(label)) onChange(values.filter(item => item !== label))
    else if (values.length < max) onChange([...values, label])
  }
  const shortcut = (event: KeyboardEvent) => {
    if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey || event.repeat || event.nativeEvent.isComposing) return
    if (!/^[1-9]$/.test(event.key)) return
    const option = question.options[Number(event.key) - 1]
    if (!option) return
    event.preventDefault()
    choose(option.label)
  }
  return <div role="group" aria-label={question.question} className="choice-options" onKeyDown={numbered ? shortcut : undefined}>
    {multiple && <small>{min === max ? t('directChoiceExact', { count: min }) : t('directChoiceLimit', { min, max })}</small>}
    {question.options.map((option, index) => {
      const selected = values.includes(option.label)
      const key = numbered && index < 9 ? String(index + 1) : undefined
      return <button type="button" key={option.label} className="choice-row" aria-pressed={selected} aria-keyshortcuts={key}
        disabled={disabled || (multiple && !selected && values.length >= max)} onClick={() => choose(option.label)}>
        <span className={multiple ? 'choice-check' : 'choice-radio'} aria-hidden="true">{multiple && selected && <Check size={14} />}</span>
        <strong>{option.label}{option.recommended && <small>{t('projectRecommended')}</small>}</strong>
        {option.description && <span className="choice-description">{option.description}</span>}
        {key && <kbd aria-hidden="true">{key}</kbd>}
      </button>
    })}
  </div>
}

function ChoiceRequest({ input, active, navigation, onAnswered, onStop, stopping, onSkipSetup, discussionRoomId }: DockActions & {
  input: RoomUserInput; active: boolean; navigation?: ReactNode
}) {
  const { t } = useTranslation('common')
  const [selected, setSelected] = useState<Record<string, string[]>>({})
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [writing, setWriting] = useState<Record<string, boolean>>({})
  const [discussing, setDiscussing] = useState(false)
  const [waiting, setWaiting] = useState(false)
  const [actionError, setActionError] = useState('')
  const { submit, busy, error, result } = useRoomChoiceSubmission(input.id, response => onAnswered(input.id, response))
  const disabled = busy || waiting || Boolean(stopping)
  const questions = input.questions.length ? input.questions : [{ id: input.id, question: input.prompt, options: [] }]
  const single = questions.length === 1
  const custom = (q: Question) => !q.options.length || writing[q.id]
  const prompt = input.prompt.trim() || questions[0].question || t(questions.some(q => q.options.length) ? 'directChoiceDecide' : 'directChoiceReply')
  const valid = questions.every(q => {
    if (custom(q)) return Boolean(drafts[q.id]?.trim())
    const count = selected[q.id]?.length ?? 0
    return count >= (q.minSelections ?? 1) && count <= (q.maxSelections ?? q.options.length)
  })
  const confirm = () => {
    if (!valid || disabled) return
    const typed = Object.fromEntries(questions.filter(custom).map(q => [q.id, drafts[q.id]]))
    void submit(roomInputAnswers({ ...input, questions }, selected, typed))
  }
  const run = async (action: () => Promise<void>) => {
    setWaiting(true); setActionError('')
    try { await action() } catch (cause) { setActionError(String(cause)) } finally { setWaiting(false) }
  }
  const toggle = (q: Question) => <button type="button" disabled={disabled} className="choice-write"
    onClick={() => setWriting(prev => ({ ...prev, [q.id]: !prev[q.id] }))}>
    {writing[q.id] ? <ArrowLeft size={16} aria-hidden="true" /> : <PencilLine size={16} aria-hidden="true" />}
    {t(writing[q.id] ? 'directChoiceBack' : 'directChoiceWrite')}
  </button>
  // This is a visual cue only, never an inference about what to submit or which option to select.
  const destructive = questions.some(q => !custom(q) && selected[q.id]?.some(label =>
    /^(?:(?:确认|只|仅|立即|是[，, ]*)?(?:永久)?删除|(?:permanently )?delete\b)/i.test(label.trim())))
  const ask = discussing && discussionRoomId
  if (result) return null
  return <section className="choice-request" hidden={!active} aria-label={prompt}>
    <div className="choice-body">
      <div className="choice-heading">
        <CircleHelp size={18} aria-hidden="true" />
        <div className="choice-prompt"><ChoicePrompt text={prompt} /></div>
        <div className="choice-tools">{navigation}
          {onStop && <button type="button" disabled={disabled} onClick={() => void run(onStop)} title={t('directStop')}>
            <Square size={14} aria-hidden="true" />{t(stopping ? 'directStopping' : 'directStopShort')}
          </button>}
          <button type="button" disabled={disabled} aria-label={t('directChoiceClose')} title={t('directChoiceClose')}
            onClick={() => void submit()}><X size={16} aria-hidden="true" /></button>
        </div>
      </div>
      {ask ? <ProjectChoiceDiscussion inline sourceId={discussionRoomId} selection={{ roomId: discussionRoomId }} inputId={input.id} />
        : questions.map(q => <div key={q.id} className="choice-question">
          {q.question && q.question.trim() !== prompt && <div className="choice-caption"><ChoicePrompt text={q.question} /></div>}
          {custom(q) ? <textarea value={drafts[q.id] ?? ''} rows={3} autoFocus={active && Boolean(writing[q.id])}
            placeholder={t('directChoiceOther')} aria-label={q.question || prompt} disabled={disabled}
            onChange={event => setDrafts({ ...drafts, [q.id]: event.target.value })} />
            : <ChoiceOptions question={q} values={selected[q.id] ?? []} numbered={single} disabled={disabled}
              onChange={values => setSelected({ ...selected, [q.id]: values })} />}
          {!single && q.options.length > 0 && toggle(q)}
        </div>)}
      {(actionError || error) && <p role="alert">{actionError || error}</p>}
    </div>
    <footer className="choice-actions">
      {!ask && single && questions[0].options.length > 0 && toggle(questions[0])}
      {discussionRoomId && <button type="button" disabled={disabled} onClick={() => setDiscussing(!discussing)}>
        {ask ? <ArrowLeft size={16} aria-hidden="true" /> : <MessageCircleQuestion size={16} aria-hidden="true" />}
        {t(ask ? 'directChoiceReturn' : 'directChoiceDiscuss')}
      </button>}
      {onSkipSetup && <button type="button" disabled={disabled} onClick={() => void run(onSkipSetup)}>{t('directSkipSetup')}</button>}
      {!ask && <button type="button" className="choice-confirm" data-danger={destructive || undefined} disabled={disabled || !valid} onClick={confirm}>
        {t(busy ? 'roomsLoading' : destructive ? 'directChoiceDelete' : questions.some(custom) ? 'roomsSubmitAnswer' : 'directChoiceSubmit')}
      </button>}
    </footer>
  </section>
}

export function RoomChoiceDock({ inputs, ...actions }: DockActions & { inputs: RoomUserInput[] }) {
  const { t } = useTranslation('common')
  const [current, setCurrent] = useState<string>()
  const index = Math.max(0, inputs.findIndex(input => input.id === current))
  if (!inputs.length) return null
  const navigation = inputs.length > 1 && <>
    <button type="button" aria-label={t('directChoicePrevious')} disabled={!index} onClick={() => setCurrent(inputs[index - 1].id)}><ChevronLeft size={16} /></button>
    <span>{index + 1} / {inputs.length}</span>
    <button type="button" aria-label={t('directChoiceNext')} disabled={index === inputs.length - 1} onClick={() => setCurrent(inputs[index + 1].id)}><ChevronRight size={16} /></button>
  </>
  return <div className="room-choice-dock">
    {inputs.map((input, i) => <ChoiceRequest key={input.id} input={input} active={i === index} navigation={navigation} {...actions} />)}
  </div>
}
