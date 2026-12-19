import { useId, type ReactElement } from 'react'
import { ChevronRight, CircleAlert, FileCode2 } from 'lucide-react'
import type { TFunction } from 'i18next'
import { FileTypeIcon } from '../FileTypeIcon'
import type { NormalizedEvidenceItem, ParsedFastContextOutput } from './fast-context-view-model'
import './fast-context-card.css'
import './fast-context-evidence.css'

export function FastContextEvidenceDetail({
  parsed,
  topSummary,
  compact = false,
  t
}: {
  parsed: ParsedFastContextOutput
  topSummary?: string
  compact?: boolean
  t: TFunction<'common'>
}): ReactElement | null {
  if (parsed.kind !== 'structured') return null
  if (compact) {
    return parsed.evidence.length > 0 ? (
      <EvidenceDetailsList items={parsed.evidence} duplicateFileNames={parsed.duplicateFileNames} compact
        label={t('fastContextEvidenceCount', { count: parsed.evidenceCount, defaultValue: '{{count}} evidence' })} />
    ) : null
  }
  const hasConclusions = parsed.tasks.some((task) => Boolean(task.conclusion && task.conclusion !== topSummary))
  if (parsed.evidence.length === 0 && !hasConclusions) return null

  const multiTask = parsed.tasks.length > 1
  const singleTask = parsed.tasks.length === 1 ? parsed.tasks[0] : undefined

  return (
    <div className={topSummary ? 'mt-2.5 space-y-2' : 'space-y-2'} data-testid="fast-context-evidence-detail">
      {parsed.evidenceCount > 0 ? (
        <p className="text-[11.5px] font-semibold text-ds-muted">
          {t('fastContextEvidenceLabel', { defaultValue: 'Evidence' })} · {t('fastContextEvidenceCount', {
            count: parsed.evidenceCount,
            defaultValue: `${parsed.evidenceCount} evidence`
          })}
        </p>
      ) : null}

      {multiTask ? (
        <div className="space-y-2.5">
          {parsed.tasks.map((task) => (
            <section key={task.index} className="space-y-1.5">
              <p className="flex items-baseline gap-1.5 text-[12px] font-semibold text-ds-ink" title={task.query}>
                <span className="shrink-0 font-mono text-[10.5px] text-ds-faint">T{task.index + 1}</span>
                <span className="min-w-0 break-words">{task.title}</span>
              </p>
              {task.conclusion ? (
                <p className="break-words text-[12.5px] leading-5 text-ds-muted">{task.conclusion}</p>
              ) : null}
              {task.evidence.length > 0 ? (
                <EvidenceDetailsList items={task.evidence} duplicateFileNames={parsed.duplicateFileNames} />
              ) : null}
            </section>
          ))}
        </div>
      ) : (
        <>
          {singleTask?.conclusion && singleTask.conclusion !== topSummary ? (
            <p className="break-words text-[12.5px] leading-5 text-ds-ink">{singleTask.conclusion}</p>
          ) : null}
          {parsed.evidence.length > 0 ? (
            <EvidenceDetailsList items={parsed.evidence} duplicateFileNames={parsed.duplicateFileNames} />
          ) : null}
        </>
      )}
    </div>
  )
}

function EvidenceDetailsList({
  items,
  duplicateFileNames,
  compact = false,
  label
}: {
  items: readonly NormalizedEvidenceItem[]
  duplicateFileNames: ReadonlySet<string>
  compact?: boolean
  label?: string
}): ReactElement {
  const groupId = useId()
  const directories = new Map<string, Set<string>>()
  for (const { fileName, parentHint, directory } of items) {
    if (!directory || !parentHint || !duplicateFileNames.has(fileName)) continue
    const key = `${parentHint}/${fileName}`
    const paths = directories.get(key) ?? new Set<string>()
    paths.add(directory)
    directories.set(key, paths)
  }
  return (
    <div className={compact ? 'ds-fc-evidence-list' : 'overflow-hidden rounded-lg border border-ds-border-muted bg-ds-card'}
      role={compact ? 'group' : undefined} aria-label={label} data-testid={compact ? 'fast-context-evidence-detail' : undefined}>
      {items.map((item) => {
        const showParent = Boolean(item.parentHint && duplicateFileNames.has(item.fileName))
        const ambiguous = (directories.get(`${item.parentHint}/${item.fileName}`)?.size ?? 0) > 1
        const parent = ambiguous ? item.directory : item.parentHint
        return (
          <details
            key={item.key}
            name={compact ? `fast-context-evidence-${groupId}` : undefined}
            className={compact ? 'ds-fc-evidence-item' : 'ds-fc-evidence-item border-t border-ds-border-muted first:border-t-0'}
            data-testid="fast-context-evidence-item"
          >
            <summary className="ds-fc-evidence-summary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent">
              {compact ? (
                <span className="ds-fc-evidence-icon" aria-hidden="true">
                  <FileTypeIcon path={item.path} size={14} />
                </span>
              ) : <FileCode2 size={14} className="shrink-0 text-ds-muted" aria-hidden="true" />}
              {compact ? (
                <>
                  <span className="ds-fc-path min-w-0 truncate text-[13px] font-medium text-ds-ink" title={item.path}>
                    {showParent ? <span className="text-ds-muted">{parent}/</span> : null}{item.fileName}
                  </span>
                  <code className="ds-fc-path min-w-0 truncate font-mono text-[11.5px] tabular-nums text-ds-muted"
                    title={`${item.path}:${item.rangesLabel}`}>
                    {item.ranges.map(([start, end]) => start === end ? `L${start}` : `L${start}–${end}`).join(', ')}
                  </code>
                </>
              ) : <code
                className="ds-fc-path min-w-0 truncate font-mono text-[12px] text-ds-ink"
                title={`${item.path}:${item.rangesLabel}`}
              >
                {showParent ? <span className="text-ds-faint">{parent}/</span> : null}
                <span className="font-medium">{item.fileName}</span>
                <span className="text-ds-muted">:{item.rangesLabel}</span>
              </code>}
              {!compact && item.id ? (
                <span className="ds-fc-path shrink-0 rounded bg-ds-subtle px-1.5 py-[1px] font-mono text-[10.5px] text-ds-faint">
                  {item.id}
                </span>
              ) : null}
              <ChevronRight size={14} className="ds-fc-chevron ms-auto text-ds-faint" aria-hidden="true" />
            </summary>
            <div className={`space-y-1.5 bg-ds-subtle px-3 py-2 text-[12px] leading-5 ${compact ? 'ds-fc-evidence-clip' : 'border-t border-ds-border-muted'}`}>
              <code className="ds-fc-path block break-all font-mono text-[11px] text-ds-muted">
                {item.path}:{item.rangesLabel}
              </code>
              {item.reason ? <p className="break-words text-ds-ink">{item.reason}</p> : null}
              {item.excerpt ? (
                <pre className={`ds-fc-code max-h-48 overflow-auto font-mono text-[11.5px] leading-[1.5] text-ds-ink ${compact ? 'whitespace-pre-wrap [overflow-wrap:anywhere]' : 'rounded-md border border-ds-border-muted bg-ds-card px-2.5 py-2'}`}>
                  {compact ? renderExcerpt(item.excerpt, item.ranges) : item.excerpt}
                </pre>
              ) : null}
            </div>
          </details>
        )
      })}
    </div>
  )
}

function renderExcerpt(excerpt: string, ranges: NormalizedEvidenceItem['ranges']): ReactElement[] | string {
  const range = ranges[0]
  // The view model caps excerpts at 2,000 characters; a snippet may cover only part of a hit.
  if (!range || ranges.length !== 1 || excerpt.length >= 2_000 || !excerpt.includes('\n')) return excerpt
  const [start, end] = range
  const lines = excerpt.split(/(?<=\n)/)
  if (!Number.isSafeInteger(end) || end - start + 1 !== lines.length) return excerpt
  return lines.map((line, index) => (
    <span key={start + index} className="ds-fc-evidence-line" data-line={start + index}>{line}</span>
  ))
}

// Native evidence packs can record truncation in source uncertainties without a top-level flag.
const sourceTruncation = /^(?:Unattributed source uncertainty: )?(?:Search|Read|Glob) (?:result|command output) was truncated;/i

export function FastContextCompactCoverage({ parsed, t }: {
  parsed: ParsedFastContextOutput
  t: TFunction<'common'>
}): ReactElement | null {
  if (parsed.quality !== 'partial') return null
  const truncated = parsed.truncated || parsed.missing.some((message) => sourceTruncation.test(message))
  const label = truncated
    ? t('fastContextResultTruncated', { defaultValue: 'Some results were truncated' })
    : t('fastContextStatusPartial', { defaultValue: 'Partial' })
  const notes = [
    ...(parsed.truncated ? [t('fastContextResultTruncatedDetail', { defaultValue: 'The retrieval output may not contain all available evidence.' })] : []),
    ...(parsed.droppedCount > 0
      ? [t('fastContextDroppedEvidence', { count: parsed.droppedCount, defaultValue: 'Skipped {{count}} invalid evidence items.' })]
      : []),
    ...parsed.missing
  ]
  const indicator = <><CircleAlert size={13} aria-hidden="true" /><span className="truncate" title={label}>{label}</span></>
  return notes.length > 0 ? (
    <details className="ds-fc-coverage" data-testid="fast-context-missing">
      <summary className="ds-fc-coverage-label">
        {indicator}
        <ChevronRight size={12} className="ds-fc-chevron" aria-hidden="true" />
      </summary>
      <ul>
        {notes.map((note) => <li key={note}>{note}</li>)}
      </ul>
    </details>
  ) : <span className="ds-fc-coverage-label">{indicator}</span>
}
