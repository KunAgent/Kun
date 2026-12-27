import type { ReactElement } from 'react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, ListChecks, Loader2 } from 'lucide-react'
import { KubaiDownload as Download } from './icons/kubai-main-icons'
import { ExportMenu, ExportMenuItem, ExportMenuLabel, ExportMenuSeparator } from './export-menu'
import { useTranslation } from 'react-i18next'
import {
  CONVERSATION_EXPORT_MAX_MARKDOWN_CHARS,
  type ConversationExportFormat
} from '@shared/conversation-export'
import type { ChatBlock } from '../agent/types'
import { buildConversationExportDocument } from '../lib/conversation-export'
import { ConversationExportDialog } from './conversation-export/ConversationExportDialog'
import { useConversationExportLabels } from './conversation-export/use-conversation-export-labels'
import { HEADER_ICON_BUTTON_CLASS, HEADER_ICON_CLASS, HEADER_ICON_STROKE } from './workbench/header-action-button'

type Props = {
  title: string
  blocks: ChatBlock[]
  busy: boolean
  currentTurnId?: string | null
  currentTurnUserId?: string | null
  /** Driven by another menu: each increment opens the format list; the button only shows progress. */
  openRequest?: number
}

const SUCCESS_RESET_MS = 1_800

export function SessionExportMenu({
  title,
  blocks,
  busy,
  currentTurnId,
  currentTurnUserId,
  openRequest
}: Props): ReactElement {
  const { t, i18n } = useTranslation('common')
  const rootRef = useRef<HTMLDivElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const successTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [open, setOpen] = useState(false)
  const [exportingFormat, setExportingFormat] = useState<ConversationExportFormat | null>(null)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState(false)

  const labels = useConversationExportLabels()
  const [dialogOpen, setDialogOpen] = useState(false)

  const preview = useMemo(() => buildConversationExportDocument({
    title,
    blocks,
    locale: i18n.language,
    exportedAt: new Date(),
    labels,
    busy,
    currentTurnId,
    currentTurnUserId
  }), [blocks, busy, currentTurnId, currentTurnUserId, i18n.language, labels, title])
  const disabled = exportingFormat !== null
  const currentEmpty = preview.messageCount === 0

  useEffect(() => {
    setOpen(false)
    setError('')
    setSuccess(false)
  }, [title])

  useEffect(() => {
    if (openRequest) setOpen(true)
  }, [openRequest])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target
      if (target instanceof Node && rootRef.current?.contains(target)) return
      setOpen(false)
      setError('')
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      setOpen(false)
      setError('')
      triggerRef.current?.focus()
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  useEffect(() => () => {
    if (successTimerRef.current) clearTimeout(successTimerRef.current)
  }, [])

  const formatLabel = (format: ConversationExportFormat): string =>
    format === 'md' ? t('conversationExportMarkdown') : t('conversationExportPdf')

  const markSuccess = (): void => {
    setSuccess(true)
    if (successTimerRef.current) clearTimeout(successTimerRef.current)
    successTimerRef.current = setTimeout(() => {
      setSuccess(false)
      successTimerRef.current = null
    }, SUCCESS_RESET_MS)
  }

  const exportFormat = async (format: ConversationExportFormat): Promise<void> => {
    if (typeof window.kunGui?.exportConversation !== 'function') {
      setError(t('conversationExportUnavailable'))
      return
    }

    const document = buildConversationExportDocument({
      title,
      blocks,
      locale: i18n.language,
      exportedAt: new Date(),
      labels,
      busy,
      currentTurnId,
      currentTurnUserId
    })
    if (document.messageCount === 0) return
    if (document.markdown.length > CONVERSATION_EXPORT_MAX_MARKDOWN_CHARS) {
      setError(t('conversationExportTooLarge'))
      return
    }

    setError('')
    setExportingFormat(format)
    try {
      const result = await window.kunGui.exportConversation({
        title,
        format,
        markdown: document.markdown,
        defaultFileName: document.defaultFileName
      })
      if (result.ok) {
        setOpen(false)
        markSuccess()
      } else if (!result.canceled) {
        setError(t('conversationExportFailed', { message: result.message }))
      }
    } catch (exportError) {
      setError(t('conversationExportFailed', {
        message: exportError instanceof Error ? exportError.message : String(exportError)
      }))
    } finally {
      setExportingFormat(null)
    }
  }

  const tooltip = preview.messageCount === 0
    ? t('conversationExportEmpty')
    : success
      ? t('conversationExportSuccess')
      : error || t('conversationExport')

  return (
    <div ref={rootRef} className="ds-no-drag relative shrink-0">
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        onClick={() => {
          setOpen((value) => !value)
          setError('')
        }}
        className={`${HEADER_ICON_BUTTON_CLASS}${openRequest !== undefined && !open && !exportingFormat && !success ? ' hidden' : ''}`}
        data-tooltip={tooltip}
        aria-label={tooltip}
        aria-haspopup="menu"
        aria-expanded={open}
      >
        {exportingFormat ? (
          <Loader2 className={`${HEADER_ICON_CLASS} animate-spin`} strokeWidth={HEADER_ICON_STROKE} />
        ) : success ? (
          <Check className="h-4 w-4 text-emerald-500" strokeWidth={2} />
        ) : (
          <Download className={HEADER_ICON_CLASS} strokeWidth={HEADER_ICON_STROKE} />
        )}
      </button>

      {open ? (
        <ExportMenu label={t('conversationExportMenu')} width={244} onDismiss={() => {
            setOpen(false)
            setError('')
          }}>
          <ExportMenuLabel>{t('exportDialogMenuCurrent')}</ExportMenuLabel>
          {(['md', 'pdf'] as const).map((format) => (
            <ExportMenuItem
              key={format}
              format={format}
              aria-label={formatLabel(format)}
              hint={exportingFormat === format ? <Loader2 size={16} className="animate-spin" /> : `.${format}`}
              disabled={disabled || currentEmpty}
              onClick={() => void exportFormat(format)}
            >
              {format === 'md' ? 'Markdown' : 'PDF'}
            </ExportMenuItem>
          ))}
          <ExportMenuSeparator />
          <ExportMenuItem
            icon={<ListChecks size={16} strokeWidth={1.8} />}
            disabled={disabled}
            onClick={() => {
              setOpen(false)
              setError('')
              setDialogOpen(true)
            }}
          >
            {t('exportDialogMenuMulti')}
          </ExportMenuItem>
          {busy ? (
            <p className="border-t border-ds-border-muted px-3 py-2 text-[11px] leading-4 text-ds-faint">
              {t('conversationExportBusyHint')}
            </p>
          ) : null}
          {error ? (
            <p role="alert" className="border-t border-ds-border-muted px-3 py-2 text-[11px] leading-4 text-rose-500">
              {error}
            </p>
          ) : null}
        </ExportMenu>
      ) : null}
      {dialogOpen ? <ConversationExportDialog onClose={() => setDialogOpen(false)} /> : null}
    </div>
  )
}
