import type { CollaborationSource } from '../../store/activity-selectors'

type Translate = (key: string) => string

export function sourceLabel(source: CollaborationSource, t: Translate): string {
  if (source === 'team') return 'Worker'
  return t(source === 'subagent' ? 'subagentDefaultName' : 'userInputOther')
}

/** Count visible records separately; only team rows represent roster members. */
export function collaborationLabel(sources: readonly CollaborationSource[], t: Translate): string {
  const counts = { team: 0, subagent: 0, unknown: 0 }
  for (const source of sources) counts[source]++
  return (['team', 'subagent', 'unknown'] as const)
    .filter((source) => counts[source])
    .map((source) => `${sourceLabel(source, t)} ${counts[source]}`)
    .join(' · ')
}
