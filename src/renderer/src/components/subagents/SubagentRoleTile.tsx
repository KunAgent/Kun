import { useEffect, useState, type ReactElement, type ReactNode } from 'react'
import type { AppSettingsV1 } from '@shared/app-settings'
import { BUILTIN_AGENT_CATALOG_BY_ID } from '../../../../../kun/src/delegation/builtin-agent-catalog'
import { rendererRuntimeClient } from '../../agent/runtime-client'
import { SETTINGS_CHANGED_EVENT } from '../../lib/keyboard-shortcut-settings'
import type { ultraActionKey } from '../chat/message-timeline-tool-action'
import type { SubagentLivenessStatus } from './SubagentLiveness'

const ROLES = {
  research: {
    color: '#59d6ae',
    face: <>
      <path d="m19 19 6.2 6.2" stroke="#18312f" strokeWidth="4" />
      <circle cx="13.6" cy="13.6" r="9.2" />
      <circle cx="15" cy="12.8" r="4.6" fill="#14282b" />
      <circle cx="13.6" cy="11.1" r="1.35" />
    </>
  },
  alternatives: {
    color: '#ae9afb',
    face: <>
      <path d="m8 10-4.2 6L8 22m16-12 4.2 6L24 22" fill="none" stroke="#30264d" strokeWidth="2.4" />
      <ellipse cx="16" cy="16" rx="7.4" ry="10.4" />
      <ellipse cx="17.1" cy="15.6" rx="3.9" ry="5.3" fill="#26213e" />
      <circle cx="16" cy="13.6" r="1.3" />
    </>
  },
  review: {
    color: '#76a5ff',
    face: <>
      <path d="M16 4.5V7M7.5 7l1.6 2.1M24.5 7l-1.6 2.1" stroke="#182c53" strokeWidth="2.1" />
      <path d="M3 17.5Q8 9 16 9t13 8.5Q24 26 16 26T3 17.5" />
      <circle cx="15.3" cy="17.3" r="5.8" fill="#142641" />
      <circle cx="13.6" cy="15.3" r="1.6" />
    </>
  },
  quality: {
    color: '#ffd373',
    face: <>
      <path d="M12.5 5v7l-6 10c-1.6 2.6.2 5 2.7 5h13.6c2.5 0 4.3-2.4 2.7-5l-6-10V5Z" />
      <path d="M11 5h10" stroke="#55361c" strokeWidth="2.5" />
      <circle cx="16.7" cy="20" r="5.1" fill="#382919" />
      <circle cx="15.4" cy="18.3" r="1.45" />
    </>
  },
  development: {
    color: '#79c8fc',
    face: <>
      <path d="m5.7 9.6 5.8 6.4-5.8 6.4M14.5 25.4H26" fill="none" stroke="#133458" strokeWidth="2.65" />
      <circle cx="20.8" cy="13.3" r="7.3" />
      <circle cx="20.6" cy="14" r="4.2" fill="#132d4c" />
      <circle cx="19.3" cy="12.55" r="1.3" />
    </>
  },
  planning: {
    color: '#ff9879',
    face: <>
      <rect x="5.5" y="6.8" width="21" height="20.5" rx="4" />
      <path d="M11 4.6v4.2M21 4.6v4.2" stroke="#4c2823" strokeWidth="2.8" />
      <path d="M5.5 11.9H26.5" stroke="#ff9879" strokeWidth="1.8" />
      <circle cx="16.1" cy="19.6" r="5.2" fill="#40241d" />
      <circle cx="14.6" cy="17.9" r="1.5" />
    </>
  },
  operations: {
    color: '#63d6d8',
    face: <>
      <path d="M16 5v22M5 16h22M8.2 8.2l15.6 15.6M8.2 23.8 23.8 8.2" stroke="#173c45" strokeWidth="3.6" />
      <circle cx="16" cy="16" r="9.7" fill="#173c45" />
      <circle cx="16" cy="16" r="7.45" />
      <circle cx="16.9" cy="15.55" r="4.25" fill="#152c30" />
      <circle cx="15.6" cy="14" r="1.3" />
    </>
  },
  custom: {
    color: '#ff96b6',
    face: <>
      <circle cx="14.25" cy="17.8" r="10.2" />
      <circle cx="15.5" cy="17.2" r="5.4" fill="#302333" />
      <circle cx="14" cy="15.25" r="1.5" />
      <path d="M24 2.7Q24.6 7 29 8q-4.4.8-5 5.3Q23.3 8.8 19 8q4.3-1 5-5.3Z" fill="#302333" />
    </>
  }
}

const SIZES = { sm: 28, md: 32, lg: 40 }
export type SubagentRoleTileSize = keyof typeof SIZES | number
type Ultra = ReturnType<typeof ultraActionKey>

function roleFor(id?: string, ultra?: Ultra): keyof typeof ROLES {
  if (ultra === 'ultraAlternatives' || ultra === 'ultraCounterpart') return 'alternatives'
  if (ultra === 'ultraExplore' || ultra === 'ultraSource') return 'research'
  if (ultra === 'ultraReview' || ultra === 'ultraRisk') return 'review'
  if (ultra === 'ultraTests') return 'quality'
  if (ultra === 'ultraTrace') return 'development'
  if (id === 'code-review') return 'review'
  return (id && BUILTIN_AGENT_CATALOG_BY_ID[id]?.category) || 'custom'
}

// A runtime snapshot has the role id but not the user's avatar color. Only look up
// the cosmetic field, never overwrite the recorded name, route or access policy.
function useProfileColor(id?: string): string | undefined {
  const [custom, setCustom] = useState<{ id: string; color?: string }>()
  useEffect(() => {
    if (!id || id === 'custom' || id.startsWith('generated:') || typeof window === 'undefined' || !window.kunGui?.getSettings) return
    let stale = false
    const update = (settings: AppSettingsV1): void => {
      setCustom({ id, color: settings.agents?.kun?.subagents?.profiles?.find((profile) => profile.id === id)?.color })
    }
    const changed = (event: Event): void => {
      stale = true
      update((event as CustomEvent<AppSettingsV1>).detail)
    }
    void rendererRuntimeClient.getSettings().then((settings) => { if (!stale) update(settings) }).catch(() => undefined)
    window.addEventListener(SETTINGS_CHANGED_EVENT, changed)
    return () => { stale = true; window.removeEventListener(SETTINGS_CHANGED_EVENT, changed) }
  }, [id])
  return custom?.id === id ? custom?.color : undefined
}

export function SubagentRoleTile({ profileId, color, ultra, status, size = 'md', neutral, children, className = '' }: {
  profileId?: string
  color?: string
  ultra?: Ultra
  status?: SubagentLivenessStatus
  size?: SubagentRoleTileSize
  neutral?: boolean
  children?: ReactNode
  className?: string
}): ReactElement {
  const dim = typeof size === 'number' ? size : SIZES[size]
  const role = roleFor(profileId, ultra)
  const configured = useProfileColor(role === 'custom' && !neutral && !color ? profileId : undefined)
  const tint = color || configured
  const fill = role === 'custom' && tint && /^#[\da-f]{6}$/i.test(tint) ? tint : ROLES[role].color
  return (
    <span className={`inline-flex shrink-0 items-center justify-center ${neutral ? 'bg-ds-card-muted' : ''} ${className}`}
      style={{ width: dim, height: dim, borderRadius: dim / 4 }} aria-hidden="true"
      data-status={status} data-subagent-role={neutral ? 'external' : role}>
      {children ?? <svg width={dim} height={dim} viewBox="0 0 32 32" fill="white" strokeLinecap="round" strokeLinejoin="round">
        <rect width="32" height="32" rx="8" fill={fill} />
        {ROLES[role].face}
      </svg>}
    </span>
  )
}
