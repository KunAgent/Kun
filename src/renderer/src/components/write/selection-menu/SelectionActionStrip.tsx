import type { ReactElement } from 'react'
import { BookOpenText, Ellipsis, Expand, Highlighter, Languages, MessageSquarePlus, MessageSquareQuote, PenLine } from 'lucide-react'
import { useTranslation } from 'react-i18next'

/**
 * Top row of the selection menu: 改写 and 扩写 edit the selection in place
 * (with review), 解释 asks in the session, 引用到会话 quotes it into the
 * composer. Editing moves only appear where the document can be edited.
 */
export function SelectionActionStrip({ editEnabled, onAskEdit, onAskChat, onQuoteSelection, onAnnotate, onHighlight, readingActions, onTranslate, translating, more, onMore, onDone }: {
  editEnabled: boolean
  onAskEdit?: (instruction: string) => void
  onAskChat?: (instruction: string) => void
  onQuoteSelection?: () => void
  onAnnotate?: () => void
  onHighlight?: () => void
  readingActions?: boolean
  onTranslate?: () => void
  translating?: boolean
  more?: boolean
  onMore?: () => void
  onDone: () => void
}): ReactElement {
  const { t } = useTranslation('common')
  const actions = [
    { id: 'highlight', show: Boolean(onHighlight), Icon: Highlighter, label: t('workHighlight'),
      run: () => onHighlight?.() },
    { id: 'annotate', show: Boolean(onAnnotate), Icon: MessageSquarePlus, label: t('writeAnnotationAdd'),
      run: () => onAnnotate?.() },
    { id: 'translate', show: Boolean(onTranslate), Icon: Languages,
      label: t('workReadTranslate', { defaultValue: t('chatTr.translate', { defaultValue: 'Translate' }) }),
      run: onTranslate, expanded: Boolean(translating) },
    { id: 'rewrite', show: editEnabled && Boolean(onAskEdit), Icon: PenLine, label: t('writeSelectionActionRewrite'),
      run: () => onAskEdit?.(t('writeSelectionActionRewritePrompt')) },
    { id: 'expand', show: editEnabled && Boolean(onAskEdit), Icon: Expand, label: t('writeSelectionActionExpand'),
      run: () => onAskEdit?.(t('writeSelectionActionExpandPrompt')) },
    { id: 'explain', show: !readingActions && Boolean(onAskChat), Icon: BookOpenText, label: t('writeQuickActionExplain'),
      run: () => onAskChat?.(t('writeQuickActionExplainPrompt')) },
    { id: 'quote', show: Boolean(onQuoteSelection), Icon: MessageSquareQuote, label: t(readingActions ? 'workAskKun' : 'writeSelectionActionQuote'),
      run: () => onQuoteSelection?.() },
    { id: 'more', show: Boolean(onMore), Icon: Ellipsis,
      label: t('workReadMore', { defaultValue: t('writeToolbarMore', { defaultValue: 'More' }) }),
      run: onMore, expanded: Boolean(more) }
  ].filter((action) => action.show)
  return (
    <div className="write-selection-strip" role="toolbar" aria-label={t('writeSelectionActions')}>
      {actions.map(({ id, Icon, label, run, expanded }) => (
        <button key={id} type="button" className="write-selection-strip-button" data-selection-action={id} title={label}
          onMouseDown={(event) => event.preventDefault()}
          aria-label={label} aria-expanded={expanded}
          onClick={() => { run?.(); if (expanded === undefined) onDone() }}>
          <Icon aria-hidden="true" />
          <span className="truncate">{label}</span>
        </button>
      ))}
    </div>
  )
}
