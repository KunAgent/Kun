import { useId, type ReactElement, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { FolderOpen, Plus } from 'lucide-react'

const actionClass =
  'inline-flex min-h-9 items-center justify-center gap-1.5 rounded-[8px] border px-3 py-1.5 text-[13px] font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent'

function NotebookIllustration(): ReactElement {
  const dotsId = useId()
  return (
    <svg aria-hidden="true" viewBox="0 0 176 134" className="mx-auto mb-3 h-[122px] w-40" fill="none">
      <defs>
        <pattern id={dotsId} width="10" height="10" patternUnits="userSpaceOnUse">
          <circle cx="1.5" cy="1.5" r="1" className="fill-accent-tint/25" />
        </pattern>
      </defs>
      <rect x="25" y="14" width="126" height="108" rx="27" className="fill-accent-soft" />
      <rect x="16" y="6" width="146" height="123" rx="31" fill={`url(#${dotsId})`} />
      <circle cx="146" cy="32" r="4" className="fill-amber-400/70" />
      <circle cx="29" cy="91" r="3" className="fill-accent-tint/65" />
      <path d="M143 82h12m-6-6v12M24 40h9m-4.5-4.5v9" className="stroke-accent-tint/45" strokeWidth="1.5" strokeLinecap="round" />
      <rect x="59" y="28" width="65" height="79" rx="12" transform="rotate(10 59 28)" className="fill-accent-soft stroke-accent-tint/35" />
      <rect x="49" y="31" width="67" height="79" rx="12" transform="rotate(-6 49 31)" className="fill-accent-tint/15" />
      <rect x="47" y="28" width="67" height="79" rx="12" transform="rotate(-6 47 28)" className="fill-ds-card stroke-accent-tint/55" strokeWidth="1.5" />
      <path d="M63 38l6 60M43 47l13-1M44 62l13-1M46 77l13-1M48 92l13-1" className="stroke-accent-tint/80" strokeWidth="2" strokeLinecap="round" />
      <path d="m80 57 5-5m-5 5 6 4m9-10 6 4-5 5m-6-10-2 13M80 75l22-2m-21 10 16-2" className="stroke-accent-tint/70" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      <rect x="107" y="81" width="29" height="29" rx="10" className="fill-amber-100 stroke-amber-300 dark:fill-amber-950 dark:stroke-amber-600" />
      <path d="M121.5 88v15m-7.5-7.5h15" className="stroke-amber-700 dark:stroke-amber-300" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  )
}

export function NotebookEmptyState({
  hasWorkspace,
  hasNotebooks,
  showConnectHint,
  onCreate,
  onImport,
  onChooseWorkspace,
  onConnect,
  children
}: {
  hasWorkspace: boolean
  hasNotebooks: boolean
  showConnectHint: boolean
  onCreate: () => void
  onImport: () => void
  onChooseWorkspace: () => void
  onConnect: () => void
  children?: ReactNode
}): ReactElement {
  const { t } = useTranslation('common')
  const secondaryClass = `${actionClass} border-ds-border bg-ds-card text-ds-ink transition hover:bg-ds-hover`
  const descriptionKey = !hasWorkspace
    ? 'colabNb.noWorkspace'
    : hasNotebooks ? 'colabNb.pickNotebook' : 'colabNb.emptyDescription'

  return (
    <div data-colab-notebook-empty className="flex min-h-full flex-col items-center justify-center px-5 py-10 text-center">
      <div className="w-full max-w-[510px]">
        <NotebookIllustration />
        <h1 className="text-[29px] font-bold leading-tight tracking-tight text-ds-ink">
          {t('colabNb.emptyTitle')}
        </h1>
        <p className="mb-5 mt-2 text-[13px] leading-relaxed text-ds-muted">
          {t(descriptionKey)}
        </p>
        <div className="flex flex-wrap justify-center gap-2">
          {hasWorkspace ? (
            <>
              <button
                type="button"
                onClick={onCreate}
                className={`${actionClass} border-transparent bg-[var(--ds-accent-strong)] font-semibold text-white shadow-sm transition hover:brightness-95`}
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                {t('colabNb.newNotebook')}
              </button>
              <button type="button" onClick={onImport} className={secondaryClass}>
                <FolderOpen className="h-4 w-4" aria-hidden="true" />
                {t('colabNb.importLocalBtn')}
              </button>
            </>
          ) : (
            <button type="button" onClick={onChooseWorkspace} className={secondaryClass}>
              <FolderOpen className="h-4 w-4" aria-hidden="true" />
              {t('colabNb.chooseProject')}
            </button>
          )}
        </div>
        {hasWorkspace && showConnectHint ? (
          <div className="mt-3 flex flex-wrap items-center justify-center gap-x-1.5 text-[12px] text-ds-muted">
            <span>{t('colabNb.emptyOfflineHint')}</span>
            <button
              type="button"
              onClick={onConnect}
              className="rounded px-1 py-0.5 font-medium text-accent hover:bg-accent-soft focus-visible:outline-2 focus-visible:outline-accent"
            >
              {t('colabNb.connectRuntimeBtn')}
            </button>
          </div>
        ) : null}
        {children ? <div className="mt-3 text-left">{children}</div> : null}
      </div>
    </div>
  )
}
