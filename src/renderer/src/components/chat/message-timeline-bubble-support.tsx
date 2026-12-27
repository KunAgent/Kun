import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { captureOptionalCompletion } from '../../product-analytics/optional-completion'
import { Check, CircleAlert, Copy, Loader2, Presentation } from 'lucide-react'
import { KubaiDownload as Download } from '../icons/kubai-main-icons'
import type { WriteExportFormat } from '@shared/write-export'
import { ExportMenu, ExportMenuItem, formatHints } from '../export-menu'
import { ActionLabel } from './ActionLabel'
import { AudioExportItem, saveSpeakTrack, storedTrackFor } from './AssistantSpeakTrackButton'
import { ComposerContextAttachmentSchema } from '@kun/extension-api'
import { messageQuoteFromComposerContext } from '../../lib/message-quote'
import { useChatStore } from '../../store/chat-store'
import { assistantExportMarkdown } from '../../lib/conversation-export-markdown'
import {
  readWorkspaceOfficeViewPosition,
  type WorkspaceOfficeViewPosition
} from '../../lib/workspace-office-view-context'
import { InjectedMemoryMetaChip } from './injected-memory-meta-chip'
import {
  metaInstructionSources,
  metaStringArray
} from './message-timeline-bubble-meta'

const COPY_FEEDBACK_RESET_MS = 1600
const ASSISTANT_EXPORT_FORMATS: WriteExportFormat[] = ['pdf', 'docx', 'png', 'html']

export function metaSources(meta: Record<string, unknown> | undefined): Array<{ title?: string; url?: string }> {
  const value = meta?.sources
  if (!Array.isArray(value)) return []
  return value
    .map((entry) => {
      if (!entry || typeof entry !== 'object') return null
      const raw = entry as Record<string, unknown>
      const title = typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : undefined
      const url = typeof raw.url === 'string' && raw.url.trim() ? raw.url.trim() : undefined
      return title || url ? { ...(title ? { title } : {}), ...(url ? { url } : {}) } : null
    })
    .filter((entry): entry is { title?: string; url?: string } => entry !== null)
}

export function metaComposerContextLabels(meta: Record<string, unknown> | undefined): string[] {
  const value = meta?.composerContexts
  if (!Array.isArray(value)) return []
  return value.flatMap((entry) => {
    if (!entry || typeof entry !== 'object') return []
    const record = entry as Record<string, unknown>
    const parsed = ComposerContextAttachmentSchema.safeParse(entry)
    if (parsed.success && readWorkspaceOfficeViewPosition(parsed.data)) return []
    // Reply quotes render as quotes above the message text.
    if (messageQuoteFromComposerContext(entry)) return []
    const title = typeof record.title === 'string' ? record.title.trim() : ''
    const provenance = record.provenance && typeof record.provenance === 'object'
      ? record.provenance as Record<string, unknown>
      : undefined
    const extensionId = typeof provenance?.extensionId === 'string'
      ? provenance.extensionId.trim()
      : ''
    return title ? [`${title}${extensionId ? ` (${extensionId})` : ''}`] : []
  })
}

export function metaOfficeViewPositions(
  meta: Record<string, unknown> | undefined
): WorkspaceOfficeViewPosition[] {
  const value = meta?.composerContexts
  if (!Array.isArray(value)) return []
  return value.flatMap((entry) => {
    const parsed = ComposerContextAttachmentSchema.safeParse(entry)
    if (!parsed.success) return []
    const position = readWorkspaceOfficeViewPosition(parsed.data)
    return position ? [position] : []
  })
}

export function RuntimeMetaChips({
  meta,
  align = 'left',
  hideAttachments = false,
  hideTurnDisclosure = false
}: {
  meta?: Record<string, unknown>
  align?: 'left' | 'right'
  hideAttachments?: boolean
  hideTurnDisclosure?: boolean
}): ReactElement | null {
  const { t } = useTranslation('common')
  const attachmentIds = hideTurnDisclosure || hideAttachments ? [] : metaStringArray(meta, 'attachmentIds')
  const activeSkillIds = hideTurnDisclosure ? [] : metaStringArray(meta, 'activeSkillIds')
  const injectedMemoryIds = hideTurnDisclosure ? [] : metaStringArray(meta, 'injectedMemoryIds')
  const injectedDirectiveIds = hideTurnDisclosure ? [] : metaStringArray(meta, 'injectedDirectiveIds')
  const injectedInstructionSources = hideTurnDisclosure ? [] : metaInstructionSources(meta)
  const composerContextLabels = hideTurnDisclosure ? [] : metaComposerContextLabels(meta)
  const officeViewPositions = hideTurnDisclosure ? [] : metaOfficeViewPositions(meta)
  const sources = metaSources(meta)
  const child = meta?.child && typeof meta.child === 'object' ? meta.child as Record<string, unknown> : null
  const childLabel =
    typeof child?.childLabel === 'string' && child.childLabel.trim()
      ? child.childLabel.trim()
      : typeof child?.childProfile === 'string' && child.childProfile.trim()
        ? child.childProfile.trim()
        : typeof child?.childId === 'string'
          ? child.childId
          : ''
  if (
    (hideAttachments || attachmentIds.length === 0) &&
    activeSkillIds.length === 0 &&
    injectedMemoryIds.length === 0 &&
    injectedDirectiveIds.length === 0 &&
    injectedInstructionSources.length === 0 &&
    composerContextLabels.length === 0 &&
    officeViewPositions.length === 0 &&
    sources.length === 0 &&
    !childLabel
  ) {
    return null
  }
  const chipClass = 'inline-flex max-w-full items-center gap-1 rounded-md border border-ds-border-muted bg-ds-card/75 px-1.5 py-0.5 text-[11px] font-medium text-ds-faint'
  return (
    <div className={`mt-2 flex min-w-0 flex-wrap gap-1.5 ${align === 'right' ? 'justify-end' : ''}`}>
      {!hideAttachments && attachmentIds.length > 0 ? (
        <span className={chipClass} title={attachmentIds.join(', ')}>
          {t('toolAttachments')} {attachmentIds.length}
        </span>
      ) : null}
      {activeSkillIds.length > 0 ? (
        <span className={chipClass} title={activeSkillIds.join(', ')}>
          {t('toolActiveSkills')} {activeSkillIds.length}
        </span>
      ) : null}
      {injectedMemoryIds.length > 0 || injectedDirectiveIds.length > 0 ? (
        <InjectedMemoryMetaChip meta={meta} memoryIds={injectedMemoryIds} chipClass={chipClass} />
      ) : null}
      {injectedInstructionSources.length > 0 ? (
        <span className={chipClass} title={injectedInstructionSources.map((source) => `${source.scope}: ${source.path}`).join('\n')}>
          {t('toolInjectedInstructions')} {injectedInstructionSources.length}
        </span>
      ) : null}
      {composerContextLabels.length > 0 ? (
        <span className={chipClass} title={composerContextLabels.join('\n')}>
          {t('toolExtensionContexts')} {composerContextLabels.length}
        </span>
      ) : null}
      {officeViewPositions.map((position) => (
        <span
          key={`${position.sourceSha256}-${position.slide}`}
          data-office-view-position
          className={chipClass}
          title={`${position.sourceName} · ${t('writeAssistantSlidePosition', {
            slide: position.slide,
            slideCount: position.slideCount
          })}`}
        >
          <Presentation className="h-3 w-3 shrink-0 text-accent" strokeWidth={1.8} />
          <span>{t('writeAssistantCurrentView')}</span>
          <span>·</span>
          <span className="max-w-36 truncate text-ds-muted">{position.sourceName}</span>
          <span>
            · {t('writeAssistantSlidePosition', {
              slide: position.slide,
              slideCount: position.slideCount
            })}
          </span>
        </span>
      ))}
      {childLabel ? (
        <span className={chipClass} title={childLabel}>
          {t('toolChildAgent')} <span className="max-w-28 truncate font-mono text-ds-muted">{childLabel}</span>
        </span>
      ) : null}
      {sources.slice(0, 4).map((source, index) =>
        source.url ? (
          <a
            key={`${source.url}-${index}`}
            href={source.url}
            target="_blank"
            rel="noreferrer"
            className={chipClass}
            title={source.url}
          >
            {t('toolSources')} {index + 1}
          </a>
        ) : (
          <span key={`${source.title}-${index}`} className={chipClass} title={source.title}>
            {t('toolSources')} {index + 1}
          </span>
        )
      )}
    </div>
  )
}

export function CopyFeedbackButton({
  text,
  copyLabel,
  iconOnly = false,
  onCopied,
  onCopyStarted
}: {
  text: string
  copyLabel?: string
  iconOnly?: boolean
  onCopied?: () => void
  onCopyStarted?: () => (() => void)
}): ReactElement {
  const { t } = useTranslation('common')
  const [status, setStatus] = useState<'idle' | 'pending' | 'success' | 'error'>('idle')
  const copying = useRef(false)
  useEffect(() => {
    if (status !== 'success' && status !== 'error') return
    const timer = window.setTimeout(() => setStatus('idle'), COPY_FEEDBACK_RESET_MS)
    return () => window.clearTimeout(timer)
  }, [status])

  const handleCopy = async (): Promise<void> => {
    if (copying.current) return
    copying.current = true
    setStatus('pending')
    const copied = captureOptionalCompletion(onCopyStarted)
    try {
      if (!navigator?.clipboard?.writeText) throw new Error('Clipboard unavailable')
      await navigator.clipboard.writeText(text)
      setStatus('success')
      onCopied?.()
      copied?.()
    } catch {
      setStatus('error')
    } finally {
      copying.current = false
    }
  }

  const pending = status === 'pending'
  const success = status === 'success'
  const error = status === 'error'
  const labels = [copyLabel ?? t('copyMessage'), t('copySuccess'), t('copyFailed')]
  const active = success ? 1 : error ? 2 : 0
  const label = labels[active]
  const Icon = pending ? Loader2 : success ? Check : error ? CircleAlert : Copy
  const iconClassName = iconOnly ? 'h-4 w-4' : 'h-3.5 w-3.5'

  return (
    <button
      type="button"
      onClick={() => void handleCopy()}
      title={error ? t('copyRetryHint') : label}
      aria-label={label}
      aria-description={error ? t('copyRetryHint') : undefined}
      aria-busy={pending}
      aria-disabled={pending}
      aria-live="polite"
      data-copy-state={status}
      className={`flex shrink-0 items-center transition-colors ${
        iconOnly
          ? 'gap-0 rounded-full p-1.5 hover:bg-ds-hover'
          : 'gap-1 rounded-md px-1.5 py-0.5 hover:bg-ds-hover'
      } ${
        success
          ? 'text-emerald-500'
          : error
            ? 'text-rose-400'
            : 'text-ds-faint hover:text-ds-muted'
      }`}
      data-assistant-action={copyLabel ? 'copy-with-source' : 'copy'}
    >
      <Icon aria-hidden className={`${iconClassName} ${pending ? 'motion-safe:animate-spin' : ''}`} strokeWidth={1.8} />
      {!iconOnly && <ActionLabel labels={labels} active={active} />}
    </button>
  )
}

export function AssistantExportButton({
  text,
  createdAt,
  renderMode,
  includeAudio = false,
  onExportStarted
}: {
  text: string
  createdAt?: string
  renderMode?: 'plain-text' | 'safe-markdown'
  includeAudio?: boolean
  onExportStarted?: () => (() => void)
}): ReactElement {
  const { t } = useTranslation('common')
  const workspaceRoot = useChatStore((state) => state.workspaceRoot)
  const detailsRef = useRef<HTMLDetailsElement | null>(null)
  const [open, setOpen] = useState(false)
  // Native toggle events can coalesce on a rapid Escape → Enter. Reset the
  // menu immediately so the next opening takes a new snapshot and focus.
  const closeMenu = useCallback(() => {
    detailsRef.current?.removeAttribute('open')
    setOpen(false)
  }, [])
  useEffect(() => {
    const root = detailsRef.current
    if (!open || !root) return
    const dismissOutside = (event: PointerEvent): void => {
      if (event.target instanceof Node && !root.contains(event.target)) closeMenu()
    }
    document.addEventListener('pointerdown', dismissOutside, true)
    return () => document.removeEventListener('pointerdown', dismissOutside, true)
  }, [closeMenu, open])
  const [exportingFormat, setExportingFormat] = useState<WriteExportFormat | 'audio' | null>(null)
  const exporting = useRef(false)
  const [savedKey, setSavedKey] = useState<string | null>(null)
  const [error, setError] = useState('')
  const busy = exportingFormat !== null
  useEffect(() => {
    if (!savedKey) return
    const timer = window.setTimeout(() => setSavedKey(null), 2_000)
    return () => window.clearTimeout(timer)
  }, [savedKey])

  const handleExport = async (format: WriteExportFormat | 'audio', key?: string): Promise<void> => {
    if (exporting.current) return
    exporting.current = true
    setError('')
    setSavedKey(null)
    setExportingFormat(format)
    try {
      if (format === 'audio') {
        if (!key || key !== storedTrackFor(text)) return
        const result = await saveSpeakTrack(key, createdAt)
        if (result.ok) setSavedKey(key)
        else if (!result.canceled) setError(t('speakTrackSaveFailed', { message: result.message || t('writeExportUnavailable') }))
        return
      }
      const exported = captureOptionalCompletion(onExportStarted)
      if (typeof window.kunGui?.exportWriteDocument !== 'function') {
        setError(t('writeExportUnavailable'))
        return
      }
      const parsedDate = createdAt ? new Date(createdAt) : new Date()
      const date = Number.isNaN(parsedDate.getTime()) ? new Date() : parsedDate
      const title = `Kun-answer-${date.toISOString().replace(/[:.]/g, '-')}`
      const result = await window.kunGui.exportWriteDocument({
        title,
        workspaceRoot: workspaceRoot || undefined,
        format,
        content: assistantExportMarkdown(text, renderMode)
      })
      if (!result.ok && !result.canceled) {
        setError(t('exportAnswerFailed', { message: result.message }))
      } else if (result.ok) {
        const details = detailsRef.current
        if (details?.open && details.contains(document.activeElement)) details.querySelector('summary')?.focus({ preventScroll: true })
        closeMenu()
        exported?.()
      }
    } catch (exportError) {
      const message = exportError instanceof Error ? exportError.message : String(exportError)
      setError(t(format === 'audio' ? 'speakTrackSaveFailed' : 'exportAnswerFailed', { message }))
    } finally {
      exporting.current = false
      setExportingFormat(null)
    }
  }

  return (
    <details ref={detailsRef} className="relative" data-assistant-action="export"
      onToggle={event => setOpen(event.currentTarget.open)}>
      <summary aria-haspopup="menu" aria-expanded={open}
        className="flex cursor-pointer list-none items-center gap-1 rounded-md px-1.5 py-0.5 text-ds-faint transition hover:bg-ds-hover hover:text-ds-muted"
        title={error || t(busy ? 'writeExporting' : 'exportAnswer')}
        aria-busy={busy}
        aria-description={error || (busy ? t('writeExporting') : undefined)}
        aria-label={t('exportAnswer')}
      >
        {busy ? <Loader2 aria-hidden className="size-3.5 shrink-0 motion-safe:animate-spin" strokeWidth={1.8} />
          : <Download aria-hidden className="size-3.5 shrink-0" strokeWidth={1.8} />}
        <span className="whitespace-normal [overflow-wrap:anywhere]">{t('exportAnswer')}</span>
      </summary>
      <ExportMenu label={t('exportAnswer')} hidden={!open} placement="top-start" width={222}
        onDismiss={closeMenu}>
        {ASSISTANT_EXPORT_FORMATS.map((format) => {
          const label =
            format === 'pdf'
              ? t('writeExportPdf')
              : format === 'png'
                ? t('writeExportPng')
                : format === 'html'
                  ? t('writeExportHtml')
                  : t('writeExportDocx')
          return (
            <ExportMenuItem key={format} format={format} aria-label={label}
              hint={t(formatHints[format])} aria-disabled={busy}
              onClick={() => void handleExport(format)}>
              {format.toUpperCase()}
            </ExportMenuItem>
          )
        })}
        {includeAudio && open && <AudioExportItem text={text} busy={busy} saving={exportingFormat === 'audio'}
          savedKey={savedKey} onSave={(key) => void handleExport('audio', key)} />}
        {error ? (
          <p role="alert" className="max-w-64 px-2.5 py-1 text-[11px] leading-4 text-ds-status-danger">
            {error}
          </p>
        ) : null}
      </ExportMenu>
    </details>
  )
}

export function formatMessageDateTime(input: string, locale: string): string {
  const date = new Date(input)
  if (Number.isNaN(date.getTime())) return input
  const now = new Date()
  const sameYear = date.getFullYear() === now.getFullYear()
  return new Intl.DateTimeFormat(locale, {
    ...(sameYear ? {} : { year: 'numeric' }),
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  }).format(date)
}

/**
 * Memoized so settled bubbles skip re-render while streaming deltas
 * re-render only the live bubble; block references stay stable in the
 * store for unchanged blocks.
 */
