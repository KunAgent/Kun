import { useId, useMemo, useState, type ReactElement, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, Layers } from 'lucide-react'
import type { ChatBlock, ToolBlock } from '../../agent/types'
import { groupDesignOpenBlocks, mergeDesignOpenRequests, readDesignOpenRequest } from '../../agent/design-open-request'
import { latestReportOpenBlocks } from '../../agent/report-open-request'
import { readBrowserStorageItem, removeBrowserStorageItem, writeBrowserStorageItem } from '../../lib/browser-storage'
import { DesignOpenCard } from './DesignOpenCard'
import { GeneratedDocumentFilesPanel } from './GeneratedDocumentFilesPanel'
import type { GeneratedDocumentArtifact, GeneratedDocumentCollection } from './generated-document-artifacts'
import { generatedMediaForTurn, MediaAttachmentGallery } from './message-timeline-media-views'
import { mediaIsImage } from './message-timeline-media-logic'
import { PptDeckCard } from './PptDeckCard'
import { latestPptDeckCards } from './ppt-deck-card-model'
import { ReportOpenCard } from './ReportOpenCard'
import './turn-artifacts.css'

type TurnArtifactsProps = {
  threadId?: string
  turnId: string
  workspaceRoot: string
  live: boolean
  readOnly: boolean
  designBlocks: readonly ToolBlock[]
  reportBlocks: readonly ToolBlock[]
  deckBlocks: readonly ChatBlock[]
  fileBlocks: readonly ToolBlock[]
  documents: readonly GeneratedDocumentArtifact[]
  onPreview?: (file: GeneratedDocumentArtifact, workspaceRoot: string) => void
  onOpenAll?: (collection: GeneratedDocumentCollection) => void
}

function ArtifactDisclosure({ storageKey, count, summary, children }: {
  storageKey?: string
  count: number
  summary: string
  children: ReactNode
}): ReactElement {
  const { t } = useTranslation('common')
  const id = useId()
  const [expanded, setExpanded] = useState(() => !storageKey || readBrowserStorageItem(storageKey) !== '1')
  const toggle = (): void => {
    setExpanded(!expanded)
    if (!storageKey) return
    if (expanded) writeBrowserStorageItem(storageKey, '1')
    else removeBrowserStorageItem(storageKey)
  }

  return (
    <section data-turn-artifacts={count} className="my-1 w-full min-w-0 max-w-[560px] rounded-[15px] border border-ds-border bg-ds-card">
      <button type="button" aria-expanded={expanded} aria-controls={id} onClick={toggle}
        className="ds-no-drag flex h-11 w-full items-center gap-2 rounded-[14px] px-[15px] text-[13px] font-semibold text-ds-ink transition-colors hover:bg-ds-hover/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent">
        <Layers className="size-4 shrink-0" strokeWidth={1.65} aria-hidden />
        <span className="shrink-0">{t('turnArtifactsTitle')}</span>
        <span className="rounded-md bg-ds-hover px-1.5 text-[11px] leading-[18px] text-ds-muted">{count}</span>
        {!expanded && <span className="truncate text-[12px] font-normal text-ds-muted" title={summary}>{summary}</span>}
        <span className="ml-auto flex shrink-0 items-center gap-1 text-[12px] font-normal text-ds-muted">
          {t(expanded ? 'conversationInfoShowLess' : 'conversationInfoShowMore')}
          <ChevronDown className={`size-3.5 motion-safe:transition-transform motion-safe:duration-150 ${expanded ? 'rotate-180' : ''}`} aria-hidden />
        </span>
      </button>
      <div id={id} inert={!expanded} aria-hidden={!expanded} className="turn-artifacts-body">
        <div className="min-h-0 min-w-0">{children}</div>
      </div>
    </section>
  )
}

export function TurnArtifacts({
  threadId, turnId, workspaceRoot, live, readOnly, designBlocks, reportBlocks, deckBlocks,
  fileBlocks, documents, onPreview, onOpenAll
}: TurnArtifactsProps): ReactElement | null {
  const { t } = useTranslation('common')
  const designs = useMemo(() => groupDesignOpenBlocks(designBlocks), [designBlocks])
  const reports = useMemo(() => latestReportOpenBlocks(reportBlocks), [reportBlocks])
  const decks = useMemo(() => live ? [] : latestPptDeckCards(deckBlocks), [live, deckBlocks])
  // Live media already appears in the process timeline. Count the same deduplicated files we display.
  const media = useMemo(() => live ? [] : generatedMediaForTurn(fileBlocks), [live, fileBlocks])
  const count = designs.length + reports.length + decks.length + documents.length + media.length
  if (!count) return null

  const kinds = new Map<string, number>()
  function add(kind: string, n = 1): void {
    if (n) kinds.set(kind, (kinds.get(kind) ?? 0) + n)
  }
  add(t('artifactsKindDesign'), designs.length)
  for (const file of documents) {
    add(t(file.kind === 'spreadsheet' ? 'artifactsKindSheet'
      : file.kind === 'presentation' || file.kind === 'kun-html' ? 'artifactsKindSlides' : 'artifactsKindDoc'))
  }
  add(t('artifactsKindSlides'), decks.length)
  add(t('artifactsKindReport'), reports.length)
  for (const item of media) add(t(mediaIsImage(item) ? 'artifactsKindImage' : 'artifactsFieldFile'))
  const labels = [...kinds].map(([kind, n]) => count === 1 ? kind : t('turnArtifactsCount', { count: n, kind }))
  if (count === 1 && designs.length) {
    const design = mergeDesignOpenRequests(designs[0].flatMap(block => readDesignOpenRequest(block) ?? []))
    if (design?.screens.length) labels.push(t('turnArtifactBoards', { count: design.screens.length }))
  }
  const identity = JSON.stringify([threadId, turnId])
  return (
    <ArtifactDisclosure key={identity} count={count} summary={labels.join(' · ')}
      storageKey={threadId && turnId ? `kun:turn-artifacts:collapsed:${identity}` : undefined}>
      {designs.map(group => (
        <DesignOpenCard key={group[0].id} blocks={group} threadId={threadId} requestTurnLive={live} featured={count === 1} />
      ))}
      {documents.length > 0 && (
        <GeneratedDocumentFilesPanel files={documents} workspaceRoot={workspaceRoot}
          onPreview={onPreview ? file => onPreview(file, workspaceRoot) : undefined}
          onOpenAll={onOpenAll && threadId && turnId
            ? files => onOpenAll({ threadId, turnId, workspaceRoot, files: [...files] }) : undefined} />
      )}
      {decks.map(card => (
        <div className="p-3" key={card.blockId}><PptDeckCard card={card} readOnly={readOnly} /></div>
      ))}
      {reports.map(block => (
        <div className="px-3" key={block.id}><ReportOpenCard block={block} threadId={threadId} requestTurnLive={live} /></div>
      ))}
      {media.length > 0 && (
        <div className="min-w-0 p-3" data-generated-files-placement="turn">
          <MediaAttachmentGallery media={media} variant="conversation" />
        </div>
      )}
    </ArtifactDisclosure>
  )
}
