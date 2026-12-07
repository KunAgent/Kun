import type { ReactElement } from 'react'
import { ArrowRightLeft } from 'lucide-react'
import type { TFunction } from 'i18next'

/**
 * Non-blocking notice that the next message moves the thread to another Agent.
 * It replaces the old confirmation: the pick is already made and one click
 * puts the thread's own Agent back.
 */
export function ComposerHandoffBanner({
  fromLabel, toLabel, onUndo, t
}: {
  fromLabel: string
  toLabel: string
  onUndo: () => void
  t: TFunction<'common'>
}): ReactElement {
  return (
    <div className="ds-composer-handoff" role="status" data-composer-handoff>
      <ArrowRightLeft className="h-3.5 w-3.5 shrink-0" strokeWidth={2} aria-hidden="true" />
      <span className="ds-composer-handoff-text">{t('composerHandoff.notice', { agent: toLabel })}</span>
      <button type="button" data-composer-handoff-undo onClick={onUndo} className="ds-composer-handoff-undo">
        {t('composerHandoff.undo', { agent: fromLabel })}
      </button>
    </div>
  )
}
