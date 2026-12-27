import type { ReactElement } from 'react'
import { ListPlus } from 'lucide-react'
import { ActivityGlyph } from '../icons/ActivityGlyph'
import { KubaiSend as Send } from '../icons/kubai-main-icons'
import type { ComposerPrimaryActionKind } from './floating-composer-policy'

type Translate = (key: string, options?: Record<string, unknown>) => string

const BASE_CLASS =
  'ds-no-drag flex h-10 w-10 shrink-0 items-center justify-center rounded-full transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-tint/45'

/** Esc only stops an empty draft. Never advertise the shortcut when a draft is present. */
export function ComposerStopButton({ hasDraft, onInterrupt, t }: {
  hasDraft: boolean
  onInterrupt: () => void
  t: Translate
}): ReactElement {
  return (
    <button
      type="button"
      onClick={onInterrupt}
      data-primary-action="interrupt"
      className={`${BASE_CLASS} ds-composer-stop-action ${hasDraft ? '' : 'ds-composer-primary-action'}`}
      aria-label={t('interrupt')}
      aria-keyshortcuts={hasDraft ? undefined : 'Escape'}
      title={t(hasDraft ? 'composerDock.stopKeepDraft' : 'composerDock.stopWithShortcut')}
    >
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
        <rect x="2" y="2" width="12" height="12" rx="2.5" fill="currentColor" />
      </svg>
    </button>
  )
}

/** Keep Stop mounted at the right edge as the draft appears and disappears. */
export function FloatingComposerPrimaryAction({
  kind, label, disabled, loading, onInterrupt, onSubmit, t, queueDraft = kind === 'queue'
}: {
  kind: ComposerPrimaryActionKind
  label: string
  disabled: boolean
  loading: boolean
  onInterrupt: () => void
  onSubmit: () => void
  t: Translate
  queueDraft?: boolean
}): ReactElement {
  return (
    <>
      {kind !== 'interrupt' && (
        <button
          type="button"
          disabled={disabled}
          aria-busy={loading || undefined}
          onClick={onSubmit}
          data-composer-send
          data-primary-action={kind}
          className={`${BASE_CLASS} ds-composer-primary-action bg-control text-control-foreground hover:opacity-90 disabled:cursor-not-allowed disabled:bg-ds-card disabled:text-ds-faint`}
          aria-label={label}
          title={label}
        >
          {loading ? (
            <ActivityGlyph action="working" size={16} />
          ) : queueDraft ? (
            <ListPlus size={20} viewBox="-0.6 0 24 24" strokeWidth={2} aria-hidden="true" />
          ) : (
            <Send className="h-4 w-4" strokeWidth={2.2} aria-hidden="true" />
          )}
        </button>
      )}
      {kind !== 'submit' && <ComposerStopButton hasDraft={kind === 'queue'} onInterrupt={onInterrupt} t={t} />}
    </>
  )
}
