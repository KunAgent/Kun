import type { ReactElement } from 'react'
import { ArrowRight, CircleAlert, CircleCheck, GitBranch } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { TaskWorkspaceRecord } from '@shared/task-workspace'
import { reviewRevisionValidity } from '@shared/review-revision'
import { useReviewStore, type WorkspaceReview } from '../../store/review-store'

/** A successful test run is not a version check. Only a matching, token-backed preview is verified. */
export function reviewVerification(workspaceId: string, review?: WorkspaceReview): 'stale' | 'unverified' | 'verified' | undefined {
  const preview = review?.integratePreview
  if (!preview?.sourceRevision && !preview?.targetRevision) return undefined
  const artifact = [preview.sourceRevision, preview.targetRevision].find((revision) =>
    revision?.target.kind === 'task-workspace' && revision.target.workspaceId === workspaceId)
  const validity = reviewRevisionValidity(artifact, review?.revision)
  if (validity === 'stale') return 'stale'
  return validity === 'current' && preview.previewToken ? 'verified' : 'unverified'
}

export function ReviewRevisionSummary({ binding }: { binding: TaskWorkspaceRecord }): ReactElement {
  const { t } = useTranslation('common')
  const review = useReviewStore((s) => s.workspaces[binding.workspaceId])
  const revision = review?.revision
  const version = revision?.completeness === 'complete' && revision.contentHash
  const target = binding.targetBranch || binding.sourceRoot
  const state = review?.loading || review?.error ? undefined : reviewVerification(binding.workspaceId, review)
  const blocked = state === 'stale' || state === 'unverified'
  const label = review?.loading ? t('reviewLoading')
    : state === 'verified' ? t('reviewVerified')
      : state === 'unverified' ? t('reviewUnverified')
        : state === 'stale' ? t('reviewRevision_stale') : t(`reviewWorkspaceState.${binding.state}`)
  return (
    <div className="rv-meta">
      {version && <><code title={t('reviewContentVersion', { version })}>{version.slice(0, 8)}</code><ArrowRight /></>}
      <span className="rv-target" title={`${t('reviewScopeTarget')}: ${target}`}><GitBranch /><code dir="auto">{target}</code></span>
      <span role="status" className={`rv-status ${blocked ? 'rv-warn' : state === 'verified' ? 'rv-add' : ''}`}
        title={blocked ? t('reviewVersionCheckRequired') : label}>
        {blocked ? <CircleAlert /> : state === 'verified' ? <CircleCheck /> : null}{label}
      </span>
    </div>
  )
}
