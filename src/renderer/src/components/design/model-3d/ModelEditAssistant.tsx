import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ModelEditPlan } from '@shared/design-model-assistant'
import type { ModelSession } from './model-session'
import type { ModelPlayback } from './model-playback'

const labels = {
  position: 'designModelEditPosition', rotation: 'designModelEditRotation', scale: 'designModelEditScale',
  color: 'designModelEditColor', roughness: 'designModelEditRoughness', metalness: 'designModelEditMetalness',
  opacity: 'designModelEditOpacity', visible: 'designModelEditVisible'
} as const

export function ModelEditAssistant({ session, player }: { session: ModelSession; player: ModelPlayback }) {
  const { t } = useTranslation('common')
  const [prompt, setPrompt] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<{ plan: ModelEditPlan; revision: number }>()
  const generation = useRef(0)
  const plan = result?.revision === session.revision() ? result.plan : undefined
  function cancel() {
    generation.current++
    setPending(false)
    setError('')
    setResult(undefined)
  }
  async function ask() {
    if (pending || session.closed || player.active || !prompt.trim()) return
    const id = ++generation.current
    const revision = session.revision()
    setPending(true)
    setError('')
    try {
      const res = await window.kunGui.planDesignModelEdits?.(session.request(prompt.trim()))
      if (generation.current !== id || session.closed) return
      if (session.revision() !== revision) setError(t('designModelEditInvalid'))
      else if (res?.ok) setResult({ plan: res.plan, revision })
      else setError(t(res?.reason === 'invalid' ? 'designModelEditInvalid' : 'designModelEditUnavailable'))
    } catch {
      if (generation.current === id && !session.closed) setError(t('designModelEditUnavailable'))
    } finally { if (generation.current === id && !session.closed) setPending(false) }
  }
  function apply() {
    if (!plan || !result || player.active) return
    try {
      session.accept(plan, result.revision)
      if (plan.playback) player.play(plan.playback.clip, plan.playback.speed)
      cancel()
      setPrompt('')
    } catch { setError(t('designModelEditInvalid')) }
  }
  return <div className="grid gap-2">
    <textarea rows={3} maxLength={1000} aria-label={t('designModelEditAsk')} placeholder={t('designModelEditPrompt')}
      value={prompt} disabled={pending} onChange={e => { cancel(); setPrompt(e.target.value) }} />
    <p className="text-[11px] leading-relaxed text-ds-muted">{t('designModelEditPrivacy')}</p>
    {plan && <div className="grid gap-2 break-words rounded-md bg-ds-hover p-2" role="status">
      {plan.edits.map(edit => <div key={edit.id}>
        <b>#{edit.id + 1} · {session.info.parts[edit.id]?.name}</b>
        {(Object.keys(labels) as (keyof typeof labels)[]).filter(k => edit[k] !== undefined).map(k =>
          <div key={k}>{t(labels[k])}: {typeof edit[k] === 'boolean' ? (edit[k] ? '✓' : '✕') : String(edit[k])}</div>)}
      </div>)}
      {plan.playback && <div>{t('designModelEditPlay')}: {player.clips[plan.playback.clip]?.name} · {plan.playback.speed}×</div>}
    </div>}
    {error && <span role="alert" className="break-words text-xs text-ds-muted">{error}</span>}
    <div className="flex flex-wrap gap-1">
      {plan ? <button type="button" className="primary" onClick={apply}>{t('designModelEditApply')}</button>
        : <button type="button" className="primary" disabled={pending || !prompt.trim()} onClick={() => void ask()}>{t(pending ? 'designModelEditSaving' : 'designModelEditPlan')}</button>}
      {(pending || plan) && <button type="button" onClick={cancel}>{t('designModelEditCancel')}</button>}
    </div>
  </div>
}
