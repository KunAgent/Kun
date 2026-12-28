import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, Info, Languages, Loader2, Settings2, Sparkles, Undo2, X } from 'lucide-react'
import type { ComposerPromptEnhance } from '../use-composer-prompt-enhance'
import { draftShortcut } from './chat-translation'
import { TranslationMenu } from './TranslationMenu'
import './translation.css'

type Props = { enhance: ComposerPromptEnhance }
const action = 'inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-ds-ink hover:bg-ds-hover'
const option = 'flex w-full items-center gap-3 rounded-[10px] px-3 py-2 text-left text-[13px] font-medium hover:bg-ds-hover disabled:opacity-50'

export function DraftTranslationControls({ enhance, translation }: Props & { translation: NonNullable<ComposerPromptEnhance['translation']> }) {
  const { t } = useTranslation('common')
  const { settings, openSettings } = translation
  const lang = settings.draftLanguage
  const translating = !!enhance.state.running?.translation
  const label = t(`chatTr.draft.${lang}`)
  const shortcut = settings.draftShortcut ? draftShortcut(settings.draftShortcutKey) : ''
  const disabled = !enhance.editable || enhance.running
  const name = translating ? t('chatTr.cancel') : label
  return (
    <TranslationMenu label={t('chatTr.more')} disabled={enhance.running} renderTrigger={(props, setOpen) => (
      <button {...props} type="button" aria-label={name} title={`${name} ${translating ? 'Esc' : shortcut}`.trim()}
        data-ready={enhance.translationReady || undefined} disabled={!translating && disabled}
        onClick={() => {
          setOpen(false)
          if (translating) enhance.onClick()
          else enhance.translate()
        }}
        onContextMenu={(event) => {
          event.preventDefault()
          event.stopPropagation()
          if (!enhance.running) setOpen(true)
        }}
        onKeyDown={(event) => {
          if (enhance.running || !(event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10') || event.key === 'ArrowDown')) return
          event.preventDefault()
          event.stopPropagation()
          setOpen(true)
        }}
        className="ds-draft-translate flex size-[32px] shrink-0 items-center justify-center rounded-[9px] text-ds-muted transition-colors hover:bg-ds-hover hover:text-ds-ink disabled:cursor-not-allowed disabled:opacity-50">
        {translating ? <Loader2 className="motion-safe:animate-spin" size={18} aria-hidden /> : <Languages size={18} aria-hidden />}
      </button>
    )}>
      {(close) => <>
        <button type="button" className={`${option} ds-translation-accent`} disabled={disabled} onClick={() => { close(); enhance.translate() }}>
          <Languages size={16} /><span>{label}<small className="block font-normal text-ds-muted">{t('chatTr.literal')}</small></span>
          <span className="ml-auto text-xs text-ds-muted">{shortcut}</span>
        </button>
        <button type="button" className={option} disabled={disabled} onClick={() => { close(); enhance.translate('polish') }}>
          <Sparkles size={16} /><span>{t(`chatTr.polish.${lang}`)}<small className="block font-normal text-ds-muted">{t(settings.backend === 'llm' ? 'chatTr.polishHint' : 'chatTr.polishLlm')}</small></span>
        </button>
        {enhance.optimizeVisible && <button type="button" className={option} disabled={disabled} onClick={() => { close(); enhance.onClick() }}>
          <Sparkles size={16} /><span>{t('composerPromptEnhance')}<small className="block font-normal text-ds-muted">{t('chatTr.optimizeOnly')}</small></span>
        </button>}
        <hr className="mx-2 my-1 border-ds-border" />
        <button type="button" className={option} onClick={() => { close(); openSettings() }}><Settings2 size={16} />{t('chatTr.settings')}</button>
      </>}
    </TranslationMenu>
  )
}

export function DraftTranslationStatus({ enhance }: Props) {
  const { t } = useTranslation('common')
  const [expanded, setExpanded] = useState(false)
  const { running, notice, undo } = enhance.state
  const error = notice?.kind === 'translation' ? notice : null
  const shortcut = window.kunGui?.platform === 'darwin' ? '⌘Z' : 'Ctrl+Z'
  return <div className="ds-no-drag mx-1 rounded-[10px] bg-ds-subtle px-2.5 py-1 text-xs text-ds-muted" role="status">
    <div className="flex flex-wrap items-center gap-1">
      {running?.translation ? <>
        <Loader2 size={14} className="animate-spin" /><span className="mr-auto">{t(`chatTr.running.${running.translation.language}`)}</span>
        <button className={action} type="button" onClick={enhance.onClick}>{t('chatTr.cancel')} <kbd>Esc</kbd></button>
      </> : error ? <>
        <Info size={14} /><span className="mr-auto">{t(`chatTr.error.${error.code}`)}</span>
        {!['unchanged', 'empty', 'limit', 'config'].includes(error.code) && <button type="button" className={action} onClick={() => enhance.translate(error.action.kind)}>{t(error.code === 'stale' ? 'chatTr.newDraft' : 'chatTr.retry')}</button>}
        <button type="button" className={action} aria-label={t('chatTr.settings')} onClick={enhance.translation?.openSettings}>
          <Settings2 size={14} />{(error.code === 'config' || error.code === 'changed') && t('chatTr.settings')}
        </button>
      </> : undo?.translation && <>
        <Check size={15} className="text-ds-status-success" /><span className="mr-auto">{t(`chatTr.done.${undo.translation.language}`)}</span>
        <button type="button" className={action} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{t(expanded ? 'chatTr.hideOriginal' : 'chatTr.original')}</button>
        <button type="button" className={`${action} border border-ds-border bg-ds-card`} onClick={enhance.onUndo}><Undo2 size={14} />{t('composerPromptEnhanceUndo')} <kbd className="text-ds-faint">{shortcut}</kbd></button>
      </>}
      {!running && <button type="button" className={action} aria-label={t('chatTr.close')} onClick={enhance.onDismiss}><X size={14} /></button>}
    </div>
    {expanded && !running && !notice && undo && <div className="my-1.5 max-h-28 overflow-y-auto whitespace-pre-wrap border-t border-ds-border pt-2 text-[13.5px] leading-relaxed text-ds-ink [overflow-wrap:anywhere]">
      <span className="mr-3 text-xs text-ds-muted">{t('chatTr.source')}</span>{undo.original}
    </div>}
  </div>
}
