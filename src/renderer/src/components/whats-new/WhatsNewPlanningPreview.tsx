import { useId, type ReactElement } from 'react'

/** Decorative task list and brief, with no copy to duplicate the adjacent announcement. */
export function WhatsNewPlanningPreview(): ReactElement {
  const dotsId = useId()
  return (
    <svg className="kun-wn-planning-preview" viewBox="0 0 244 124" aria-hidden="true" focusable="false">
      <defs>
        <pattern id={dotsId} width="12" height="12" patternUnits="userSpaceOnUse">
          <circle cx="2" cy="2" r="1" fill="var(--ds-accent)" opacity=".35" />
        </pattern>
      </defs>
      <rect x="4" y="1" width="228" height="120" rx="14" fill={`url(#${dotsId})`} />
      <rect x="24" y="8" width="174" height="102" rx="12" fill="var(--wn-planning-tint)" stroke="var(--wn-planning-line)" />
      <rect x="14" y="18" width="174" height="102" rx="12" fill="var(--wn-planning-panel)" stroke="var(--wn-planning-line)" />
      <rect x="26" y="30" width="20" height="20" rx="6" fill="var(--wn-planning-tint)" />
      <path d="M31 37h10m-10 5h10" stroke="var(--wn-accent-ink)" strokeWidth="1.5" strokeLinecap="round" />
      <rect x="54" y="36" width="40" height="6" rx="3" fill="var(--wn-text-2)" opacity=".7" />
      <path d="M26 56h149m-149 25h149" stroke="var(--wn-planning-line)" />
      <rect x="27" y="64" width="10" height="10" rx="3" fill="var(--wn-planning-ok-bg)" stroke="var(--wn-planning-ok)" />
      <path d="m29 69 2 2 4-4" fill="none" stroke="var(--wn-planning-ok)" strokeLinecap="round" />
      <rect x="44" y="67" width="72" height="4" rx="2" fill="var(--wn-text-3)" opacity=".5" />
      <rect x="27" y="89" width="10" height="10" rx="3" fill="none" stroke="var(--wn-accent-ink)" />
      <rect x="44" y="92" width="88" height="4" rx="2" fill="var(--wn-text-2)" opacity=".7" />
      <rect x="156" y="69" width="78" height="31" rx="8" fill="var(--wn-planning-panel)" stroke="var(--wn-planning-line)" />
      <circle cx="168" cy="84.5" r="4" fill="var(--ds-accent)" />
      <path d="M178 82h39m-39 5h26" stroke="var(--wn-text-3)" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  )
}
