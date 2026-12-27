import type { ReactElement, RefObject } from 'react'
import type { TFunction } from 'i18next'
import { PaperSelectionMenu } from './PaperSelectionMenu'
import { PaperAskPopover } from './PaperAskPopover'
import { PaperTranslateSettingsDialog } from './PaperTranslateSettingsDialog'
import type { PaperTranslateNotice } from './use-paper-translate-card'
import type { usePaperSelection } from './use-paper-selection'

export function PaperReaderOverlays({
  selection, onSaveExcerpt, translateNotice, regionNotice, translateSettingsOpen, openTranslateSettings,
  closeTranslateSettings, onTranslateSettingsSaved, rootRef, t
}: {
  onSaveExcerpt?: (kind: 'notes' | 'evidence') => void
  selection: ReturnType<typeof usePaperSelection>
  translateNotice: PaperTranslateNotice | null
  regionNotice: string
  translateSettingsOpen: boolean
  openTranslateSettings: () => void
  closeTranslateSettings: () => void
  onTranslateSettingsSaved: () => void
  rootRef: RefObject<HTMLElement | null>
  t: TFunction
}): ReactElement {
  const { pending } = selection
  return <>
    {translateNotice || regionNotice ? (
      <div role="status" className="pointer-events-none absolute bottom-14 left-1/2 z-20 flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-ds-border bg-ds-elevated px-3 py-1 text-[11px] text-ds-muted shadow">
        <span>{regionNotice || translateNotice?.message}</span>
        {!regionNotice && translateNotice?.config ? (
          <button type="button" className="pointer-events-auto font-medium text-accent hover:underline" onClick={openTranslateSettings}>
            {t('writePaperTranslateConfigure')}
          </button>
        ) : null}
      </div>
    ) : null}
    {pending && !selection.askOpen && <PaperSelectionMenu
      key={JSON.stringify([pending.page, pending.rects[0], pending.text])}
      selection={pending}
      containerRef={rootRef}
      onHighlight={selection.addHighlight}
      onSaveExcerpt={onSaveExcerpt}
      onAnnotate={(comment) => selection.addHighlight('yellow', comment)}
      onAsk={() => selection.setAskOpen(true)}
      onAddToChat={selection.addToConversation}
      onClose={selection.clearPendingSelection}
      t={t}
    />}
    {pending && selection.askOpen && <PaperAskPopover
      anchor={pending.anchor}
      containerRef={rootRef}
      onSubmit={selection.submitQuickAsk}
      onClose={selection.clearPendingSelection}
      t={t}
    />}
    {translateSettingsOpen && <PaperTranslateSettingsDialog retry={Boolean(translateNotice?.config)}
      onClose={closeTranslateSettings} onSaved={onTranslateSettingsSaved} />}
  </>
}
