import { CalendarDays, Flag, Plus } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { isUndatedNoteDay, UNDATED_NOTE_DAY } from '@shared/daily-notes'
import type { DailyNotesCopy } from './copy'
import { QUADRANTS, type Quadrant } from './tasks'
import './quick-task-input.css'

export type QuickAdd = (title: string, day: string, quadrant: Quadrant | null, notes: string) => Promise<boolean>

export function QuickTaskInput({ today, day, copy, disabled, add }: {
  today?: string; day: string; copy: DailyNotesCopy; disabled: boolean; add: QuickAdd
}) {
  const initialUndated = isUndatedNoteDay(day)
  const [title, setTitle] = useState('')
  const [chosenDate, setDate] = useState<string>()
  const date = chosenDate ?? (initialUndated ? '' : day)
  const [quadrant, setQuadrant] = useState<Quadrant | null>(null)
  const [notes, setNotes] = useState('')
  const [expanded, setExpanded] = useState(false)
  const [showNotes, setShowNotes] = useState(false)
  const [failed, setFailed] = useState(false)
  const [saving, setSaving] = useState(false)
  const pending = useRef(false)
  const form = useRef<HTMLFormElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const notesInput = useRef<HTMLTextAreaElement>(null)
  const zh = /[\u3400-\u9fff]/.test(copy.today)
  const mac = /Mac|iPhone|iPad/.test(navigator.platform)

  useEffect(() => {
    const focus = (event: KeyboardEvent) => {
      if (event.isComposing || event.defaultPrevented || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'n'
        || !(mac ? event.metaKey : event.ctrlKey) || form.current?.closest('[hidden]') || disabled) return
      event.preventDefault()
      input.current?.focus()
    }
    window.addEventListener('keydown', focus)
    return () => window.removeEventListener('keydown', focus)
  }, [disabled, mac])
  useEffect(() => { if (showNotes && expanded) notesInput.current?.focus() }, [showNotes, expanded])

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    const name = title.trim()
    const targetDay = date || (initialUndated ? UNDATED_NOTE_DAY : '')
    if (!name || !targetDay || disabled || pending.current) return
    pending.current = true
    setSaving(true)
    setFailed(false)
    try {
      if (!await add(name, targetDay, quadrant, notes)) { setFailed(true); return }
      setTitle('')
      setDate(undefined)
      setNotes('')
      setShowNotes(false)
      input.current?.focus({ preventScroll: true })
    } catch {
      setFailed(true)
    } finally {
      pending.current = false
      setSaving(false)
    }
  }

  return <form ref={form} className={`note-quick-input${expanded ? ' is-expanded' : ''}`} onSubmit={e => void submit(e)}
    onKeyDown={e => {
      if (e.nativeEvent.isComposing || e.keyCode === 229) return
      if (e.key === 'Escape' && expanded) {
        e.preventDefault()
        setExpanded(false)
        setShowNotes(false)
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
      } else if (e.target === input.current && e.key === 'Enter' && e.shiftKey) {
        e.preventDefault()
        setShowNotes(true)
      }
    }}>
    <label className="note-quick-title"><Plus size={18} aria-hidden />
      <input ref={input} aria-label={copy.addTask} placeholder={copy.addTask} value={title}
        disabled={disabled} readOnly={saving} onFocus={() => setExpanded(true)}
        onKeyDown={e => { if (e.key === 'Enter' && (e.nativeEvent.isComposing || e.keyCode === 229)) e.preventDefault() }}
        onChange={e => setTitle(e.target.value)} />
      {!expanded && (today ? <span className="agenda-add-date"><CalendarDays size={14} />
        {date === today ? copy.today : date || (zh ? '无日期' : 'No date')}</span> : <kbd aria-hidden>{mac ? '⌘ N' : 'Ctrl N'}</kbd>)}
    </label>
    {expanded && <>
      {showNotes ? <textarea ref={notesInput} value={notes} readOnly={saving || disabled}
        aria-label={copy.taskDescription} placeholder={copy.taskDescription} onChange={e => setNotes(e.target.value)} /> :
        <button type="button" className="note-quick-notes" onClick={() => setShowNotes(true)}>{notes || (zh ? '添加备注…' : 'Add a note…')}</button>}
      <div className="note-quick-options">
        <label><CalendarDays size={14} aria-hidden /><input type="date" value={date} required={!initialUndated}
          aria-label={copy.chooseDate} disabled={disabled || saving} onChange={e => setDate(e.target.value)} /></label>
        <label><Flag size={14} aria-hidden /><select aria-label={copy.changeQuadrant} value={quadrant ?? ''}
          disabled={disabled || saving} onChange={e => setQuadrant(e.target.value ? Number(e.target.value) as Quadrant : null)}>
          <option value="">{copy.unsorted}</option>
          {QUADRANTS.map(q => <option key={q} value={q}>{copy[`q${q}`]}</option>)}
        </select></label>
        <button type="submit" disabled={disabled || saving || !title.trim()}>{zh ? '添加 ↵' : 'Add ↵'}</button>
      </div>
      <p className="note-quick-hint">{copy.compactEnterHint} · {zh ? 'Shift + ↵ 写备注 · Esc 保留草稿' : 'Shift + ↵ for notes · Esc keeps draft'}</p>
    </>}
    {failed && <p className="note-quick-error" role="alert">{copy.saveFailed}</p>}
  </form>
}
