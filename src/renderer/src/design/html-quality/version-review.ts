import { designPreviewRenderState } from '../design-preview-file'
import { designArtifactVersionNumber, type DesignArtifact } from '../design-types'
import { severityRank } from './repair-prompt'
import { auditDesignHtmlQuality } from './static-audit'
import type { DesignHtmlQualityAuditInput, DesignHtmlQualityFinding } from './types'

export function reviewableDesignHtml(html: string): boolean {
  return html.length <= 1_000_000 && designPreviewRenderState(html) === 'renderable' &&
    !/<html\b[^>]*\bdata-kun-design-3d\b/i.test(html)
}

/** Resolve only within the selected artifact. Legacy snapshots are stored newest first. */
export function designReviewBasePath(artifact: DesignArtifact | undefined, path: string): string | undefined {
  if (artifact?.kind !== 'html') return undefined
  const index = artifact.versions.findIndex(v => v.relativePath === path)
  if (index < 0) return undefined
  const current = artifact.versions[index]
  const number = designArtifactVersionNumber(current)
  const base = current.baseVersionId
    ? artifact.versions.find(v => v.id === current.baseVersionId)
    : number === null ? artifact.versions[index + 1] : artifact.versions.find(v => designArtifactVersionNumber(v) === number - 1)
  if (base && number !== null && (designArtifactVersionNumber(base) ?? number) >= number) return undefined
  if (!base || base.relativePath === path) return undefined
  const directory = path.slice(0, path.lastIndexOf('/') + 1)
  return base.relativePath.startsWith(directory) && /^v\d+\.html?$/i.test(base.relativePath.slice(directory.length))
    ? base.relativePath : undefined
}

export async function readReviewSource(workspaceRoot: string, path: string): Promise<string> {
  if (typeof window === 'undefined' || !window.kunGui?.readWorkspaceFile) return ''
  const result = await window.kunGui.readWorkspaceFile({ path, workspaceRoot }).catch(() => null)
  return result?.ok && !result.truncated ? result.content : ''
}

/** The checker reports one finding per rule. Compare before the presentation limits:
 * the 13th existing warning must not appear as a regression if another one disappears. */
export function designQualityRegressions(
  current: readonly DesignHtmlQualityFinding[],
  previous: readonly DesignHtmlQualityFinding[] = []
): DesignHtmlQualityFinding[] {
  const strongest = (items: readonly DesignHtmlQualityFinding[]) => {
    const byCode = new Map<string, DesignHtmlQualityFinding>()
    for (const item of items) {
      const old = byCode.get(item.code)
      if (!old || severityRank(item.severity) < severityRank(old.severity)) byCode.set(item.code, item)
    }
    return byCode
  }
  const baseline = strongest(previous)
  return [...strongest(current).values()].filter(finding => {
    const prior = baseline.get(finding.code)
    return !prior || severityRank(finding.severity) < severityRank(prior.severity)
  }).sort((a, b) => severityRank(a.severity) - severityRank(b.severity))
}

export function reviewDesignHtmlVersion(
  input: DesignHtmlQualityAuditInput,
  baseline?: string,
  runtime: { current: DesignHtmlQualityFinding[]; previous: DesignHtmlQualityFinding[] } = { current: [], previous: [] }
): DesignHtmlQualityFinding[] | undefined {
  if (!reviewableDesignHtml(input.html) || (baseline !== undefined && !reviewableDesignHtml(baseline))) return undefined
  // Use the same siblings and design notes for both snapshots so context changes alone don't count.
  const current = [...auditDesignHtmlQuality(input), ...runtime.current]
  const previous = baseline === undefined ? [] : [...auditDesignHtmlQuality({ ...input, html: baseline }), ...runtime.previous]
  return designQualityRegressions(current, previous)
}
