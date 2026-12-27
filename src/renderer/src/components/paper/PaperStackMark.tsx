import type { ReactElement } from 'react'

/** Small paper and index marks shared by the two entry states. */
export function PaperStackMark({ search = false }: { search?: boolean }): ReactElement {
  return (
    <svg aria-hidden="true" width="104" height="80" viewBox="0 0 104 80" fill="none" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <g stroke="var(--ds-border-strong)" fill="var(--ds-surface-subtle)">
        <rect x="19" y="15" width="44" height="55" rx="5" transform="rotate(-16 41 42)" />
        <rect x="40" y="15" width="44" height="55" rx="5" transform="rotate(16 62 42)" />
        <rect x="29" y="6" width="46" height="62" rx="5" fill="var(--ds-surface-card)" />
        <path d="M38 28h28m-28 7h28m-28 7h19m-19 7h13" />
      </g>
      <path d="M38 19h13" stroke="var(--ds-accent)" strokeWidth="3" />
      {search ? <g stroke="var(--ds-accent)" strokeWidth="3">
        <circle cx="71" cy="51" r="12" fill="var(--ds-surface-card)" />
        <path d="m80 60 9 9" />
      </g> : <path fill="var(--ds-accent)" d="M57 6h11v19l-5.5-4L57 25z" />}
    </svg>
  )
}
