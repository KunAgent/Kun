import { useId, type ReactElement } from 'react'
import { ArrowRight } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import styles from './CanvasBoardCard.module.css'

export function CanvasBoardCard({ title, onOpen }: { title: string | undefined; onOpen: () => void }): ReactElement {
  const { t } = useTranslation('common')
  const id = useId()
  const boardTitle = title ?? t('appSurfaceCanvasUntitled')

  return (
    <div className={styles.container}>
      <button type="button" className={styles.card} aria-labelledby={`${id}-open ${id}-title`} onClick={onOpen}>
        <span className={styles.mark} aria-hidden="true">
          <svg viewBox="0 0 64 44" fill="none" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" focusable="false">
            <path d="M30 22h9m-3-3 3 3-3 3" stroke="var(--ds-text-muted)" />
            <rect x="9.5" y="10.5" width="21" height="23" rx="4" fill="var(--ds-surface-card)" />
            <rect x="9.5" y="10.5" width="21" height="23" rx="4" fill="var(--canvas-card-action-bg)" stroke="var(--ds-accent)" />
            <path d="M15 17h10m-10 5h8m-8 5h5" stroke="var(--canvas-card-action-ink)" />
            <rect x="41" y="15" width="14" height="14" rx="3" fill="var(--ds-surface-card)" stroke="var(--ds-text-muted)" />
            <path d="M45 22h6" stroke="var(--ds-text-muted)" />
          </svg>
        </span>
        <span className={styles.meta}>
          <span className={styles.kind}>{t('appSurfaceCanvasLabel')}</span>
          <span id={`${id}-title`} className={styles.title} title={boardTitle}>{boardTitle}</span>
        </span>
        <span className={styles.action}>
          <span id={`${id}-open`}>{t('appSurfaceOpenCanvas')}</span>
          <ArrowRight size={16} strokeWidth={1.7} aria-hidden="true" focusable="false" />
        </span>
      </button>
    </div>
  )
}
