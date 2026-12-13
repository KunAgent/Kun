import { artifactDisclosure } from './cards/artifact-disclosure'
import { contextToolbar } from './cards/context-toolbar'
import { directionComparison } from './cards/direction-comparison'
import { featureHierarchy } from './cards/feature-hierarchy'
import { liveStatus } from './cards/live-status'
import { localHero } from './cards/local-hero'
import { orderFilter } from './cards/order-filter'
import { reviewDecision } from './cards/review-decision'
import { runEvidence } from './cards/run-evidence'
import { selectionFeedback } from './cards/selection-feedback'
import { sourceQuota } from './cards/source-quota'
import type { PatternCard } from './types'

function freezeCard(card: PatternCard): PatternCard {
  for (const list of Object.values(card.matches)) Object.freeze(list)
  Object.freeze(card.matches)
  if (card.assistantIds) Object.freeze(card.assistantIds)
  Object.freeze(card.slots)
  Object.freeze(card.variants)
  Object.freeze(card.states)
  Object.freeze(card.rules)
  Object.freeze(card.checks)
  Object.freeze(card.reference)
  return Object.freeze(card)
}

export const patternCatalog: readonly PatternCard[] = Object.freeze([
  sourceQuota, runEvidence, reviewDecision, artifactDisclosure, orderFilter, selectionFeedback,
  contextToolbar, directionComparison, featureHierarchy, liveStatus, localHero
].map(freezeCard))
