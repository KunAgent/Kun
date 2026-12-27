import { useEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { Check, Languages, X } from 'lucide-react'
import { isComposerChatModelId, modelProfileSupportsTextChat } from '@shared/app-settings-provider-core'
import { translationConfigured, translationRoute, type ChatLanguage, type ChatTranslationSettings } from '@shared/chat-translation'
import { isKunModelProviderGroup } from '../../../lib/kun-model-provider-groups'
import { useChatStore } from '../../../store/chat-store'
import { useDialogFocus } from '../../use-dialog-focus'
import { requestSharedModelConnections, sharedModelConnectionHasUsableCredential } from '../../settings-section-providers-shared-api'
import { findKeyboardShortcutCommand, resolveKeyboardShortcutBindings } from '@shared/keyboard-shortcuts'
import { useKeyboardShortcutSettings } from '../../../lib/keyboard-shortcut-settings'
import { draftBinding, draftShortcut } from './chat-translation'

type Props = {
  initial: ChatTranslationSettings
  onSave: (settings: ChatTranslationSettings) => Promise<void>
  onClose: () => void
}
const field = 'min-w-0 rounded-lg border border-ds-border bg-ds-main px-2.5 py-1.5 text-[13px] text-ds-ink'
const link = 'rounded-lg px-2 py-1.5 text-ds-muted hover:bg-ds-hover hover:text-ds-ink'
const section = 'flex flex-col gap-3 border-b border-ds-border py-4 last:border-b-0'
const row = 'flex flex-wrap items-center justify-between gap-2'

function Switch({ checked, onChange, children }: { checked: boolean; onChange: (value: boolean) => void; children: ReactNode }) {
  return <label className={`${row} cursor-pointer`}>
    <span>{children}</span>
    <input type="checkbox" role="switch" className="h-[20px] w-9 shrink-0 cursor-pointer appearance-none rounded-full bg-ds-border p-[3px] transition before:block before:size-3.5 before:rounded-full before:bg-white before:shadow-sm before:transition checked:bg-accent checked:before:translate-x-4" checked={checked} onChange={(e) => onChange(e.target.checked)} />
  </label>
}

export default function TranslationSettingsDialog({ initial, onSave, onClose }: Props) {
  const { t } = useTranslation('common')
  const [value, set] = useState(initial)
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const focus = useDialogFocus<HTMLFormElement>(() => { if (!saving) onClose() })
  const [providers, setProviders] = useState<{ id: string; name: string; models: string[] }[] | null>(null)
  const modelMode = value.backend === 'llm'
  const shortcuts = useKeyboardShortcutSettings()
  const bindings = resolveKeyboardShortcutBindings(shortcuts, window.kunGui.platform)
  const occupied = (key: string) => !!findKeyboardShortcutCommand(bindings, draftBinding(key))
  const shortcutConflict = value.draftShortcut && occupied(value.draftShortcutKey)
  useEffect(() => {
    if (!modelMode) return
    let stale = false
    void requestSharedModelConnections('/v1/model-connections').then(({ providers: connections }) => {
      if (stale) return
      setProviders(connections.filter((p) => p.enabled !== false && sharedModelConnectionHasUsableCredential(p) && isKunModelProviderGroup(p))
        .map((p) => ({ id: p.id, name: p.name, models: [...new Set([...p.models, p.selectedModel ?? ''])]
          .filter((id) => isComposerChatModelId(id) && modelProfileSupportsTextChat(p.modelCapabilities?.[id])) }))
        .filter((p) => p.models.length > 0))
    }).catch(() => { if (!stale) setProviders([]) })
    return () => { stale = true }
  }, [modelMode])
  const provider = providers?.find((p) => p.id === value.providerId)
  const validModel = !!provider?.models.includes(value.model)
  const valid = !shortcutConflict && translationConfigured(value) && (!modelMode || validModel)
  // Never carry automatic disclosure of selections over to another service or account silently.
  function change(patch: Partial<ChatTranslationSettings>) {
    const next = { ...value, ...patch }
    if (translationRoute(next) !== translationRoute(value)) next.autoSelection = next.hoverParagraph = false
    set(next)
  }
  function language(key: 'draftLanguage' | 'readingLanguage') {
    return <label className={row}>{t(`chatTr.${key}`)}
      <select className={field} value={value[key]} onChange={(e) => change({ [key]: e.target.value as ChatLanguage })}>
        <option value="en">{t('chatTr.en')}</option><option value="zh">{t('chatTr.zh')}</option>
      </select>
    </label>
  }
  return createPortal(<div className="ds-no-drag fixed inset-0 z-[200] grid place-items-center bg-black/25 p-3" onMouseDown={(e) => { if (e.target === e.currentTarget && !saving) onClose() }}>
    <form {...focus} role="dialog" aria-modal="true" aria-label={t('chatTr.settings')} className="flex max-h-[90vh] w-full max-w-[510px] min-w-0 flex-col rounded-[18px] border border-ds-border bg-ds-elevated text-[13px] text-ds-ink shadow-2xl" onSubmit={(e) => {
      e.preventDefault()
      if (!valid || saving) return
      setSaving(true); setFailed(false)
      void onSave(value).catch(() => { setSaving(false); setFailed(true) })
    }}>
      <header className="flex items-center gap-2 border-b border-ds-border px-5 py-3 text-[16px] font-semibold"><Languages size={18} />{t('chatTr.settings')}
        <button type="button" className={`ml-auto ${link}`} disabled={saving} aria-label={t('chatTr.close')} onClick={onClose}><X size={16} /></button>
      </header>
      <div className="min-h-0 overflow-y-auto px-5">
        <section className={section}>
          <h3 className="font-semibold">{t('chatTr.service')}</h3>
          <div className="grid gap-2 [grid-template-columns:repeat(auto-fit,minmax(min(185px,100%),1fr))]">
            {(['mymemory', 'llm'] as const).map((backend) => <label key={backend} className={`flex cursor-pointer items-center gap-2 rounded-xl border p-3 ${value.backend === backend ? 'border-accent-tint/60 bg-accent-tint/20' : 'border-ds-border hover:bg-ds-hover'}`}>
              <input type="radio" name="translation-service" value={backend} checked={value.backend === backend} onChange={() => change({ backend })} />
              <span>{t(`chatTr.${backend}`)}</span>
            </label>)}
          </div>
          {modelMode && <div className="grid min-w-0 gap-2 [grid-template-columns:repeat(auto-fit,minmax(min(185px,100%),1fr))]">
            <select aria-label={t('chatTr.provider')} value={provider?.id ?? ''} className={field} onChange={(e) => change({ providerId: e.target.value, model: '' })}>
              <option value="">{t('chatTr.provider')}</option>
              {providers?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
            <select aria-label={t('chatTr.model')} value={validModel ? value.model : ''} className={field} disabled={!provider} onChange={(e) => change({ model: e.target.value })}>
              <option value="">{t('chatTr.model')}</option>
              {provider?.models.map((m) => <option key={m}>{m}</option>)}
            </select>
          </div>}
          {modelMode && providers && (!providers.length || (value.providerId && !provider) || (value.model && !validModel)) && <p role="alert">{t('chatTr.noProvider')}</p>}
          <p className="text-xs leading-relaxed text-ds-muted">{t(`chatTr.privacy.${value.backend}`)}</p>
        </section>
        <section className={section}>
          <h3 className="font-semibold">{t('chatTr.write')}</h3>
          {language('draftLanguage')}
          <div className={row}>
            <Switch checked={value.draftShortcut} onChange={(draftShortcut) => change({ draftShortcut })}>{t('chatTr.shortcut')}</Switch>
            <select aria-label={t('chatTr.shortcut')} className={field} disabled={!value.draftShortcut}
              value={value.draftShortcutKey} onChange={(e) => change({ draftShortcutKey: e.target.value })}>
              {[...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map((key) => (
                <option key={key} value={key} disabled={occupied(key)}>{draftShortcut(key)}</option>
              ))}
            </select>
          </div>
          {shortcutConflict && <p role="alert" className="text-xs text-ds-status-danger">{t('chatTr.shortcutConflict')}</p>}
        </section>
        <section className={section}>
          <h3 className="font-semibold">{t('chatTr.read')}</h3>
          {language('readingLanguage')}
          <Switch checked={value.autoSelection} onChange={(autoSelection) => change({ autoSelection })}>{t('chatTr.autoSelection')}</Switch>
          <Switch checked={value.hoverParagraph} onChange={(hoverParagraph) => change({ hoverParagraph })}>{t('chatTr.hover', { key: window.kunGui.platform === 'darwin' ? '⌥' : 'Alt' })}</Switch>
          <p className="text-xs text-ds-muted">{t('chatTr.readHint')}</p>
        </section>
        {failed && <p role="alert" className="pb-3 text-ds-status-danger">{t('chatTr.saveFailed')}</p>}
      </div>
      <footer className="flex flex-wrap items-center gap-2 border-t border-ds-border px-4 py-3">
        <button type="button" className={`mr-auto ${link}`} disabled={saving} onClick={() => { onClose(); useChatStore.getState().openSettings('providers') }}>{t('chatTr.manage')}</button>
        <button type="button" className={link} disabled={saving} onClick={onClose}>{t('chatTr.cancel')}</button>
        <button type="submit" className="flex items-center gap-1 rounded-lg bg-ds-ink px-4 py-2 font-medium text-ds-main disabled:opacity-40" disabled={!valid || saving}><Check size={14} />{t('chatTr.save')}</button>
      </footer>
    </form>
  </div>, document.body)
}
