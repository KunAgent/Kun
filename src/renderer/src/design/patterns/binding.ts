import type { DesignWorkspaceState } from '../design-workspace-store-types'
import type { DesignArtifact } from '../design-types'
import type { DesignTaskProfile } from '../../agent/design-task-profile'
import type { PatternSnapshot } from './types'

// Sidecars store only an association, never workbench-supplied prompt text.
export function bindPatternVersion(state: DesignWorkspaceState, documentId: string, relativePath: string, snapshot: PatternSnapshot): void {
  if (state.activeDocumentId !== documentId) return
  const artifact = state.artifacts.find(a => a.kind === 'html' && a.relativePath === relativePath)
  if (artifact) state.setVersionPattern(artifact.id, relativePath, snapshot.hash)
}

export function matchesPatternVersion(artifact: DesignArtifact, snapshot: PatternSnapshot): boolean {
  return artifact.kind === 'html' && !artifact.role && artifact.direction?.status !== 'archived' &&
    artifact.versions.some(v => v.relativePath === artifact.relativePath && v.patternHash === snapshot.hash)
}

export function implementationPattern(profile: DesignTaskProfile | undefined, documentId: string | null, artifact: DesignArtifact) {
  const snapshot = profile?.patternSnapshot
  return snapshot && profile.documentTarget.documentId === documentId && matchesPatternVersion(artifact, snapshot)
    ? snapshot : undefined
}
