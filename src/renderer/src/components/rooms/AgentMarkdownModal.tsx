import { useEffect, useRef, useState, type ChangeEvent, type DragEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Copy, Upload } from 'lucide-react'
import { KubaiDownload as Download } from '../icons/kubai-main-icons'
import type { AgentIdentity } from '@shared/rooms-api'
import { RoomModal } from './RoomModal'
import { agentPath } from './agent-client'
import { roomRequestId, roomsRequest } from './rooms-client'
import './agents.css'

type MarkdownBundle = {
  agentId: string
  name: string
  title: string
  revision: number
  exportedAt: string
  memoryCount: number
  truncated: boolean
  soulMarkdown: string
  memoryMarkdown: string
}

type ImportResult = {
  profileUpdated: boolean
  agent?: AgentIdentity
  memory: { candidatesCreated: number; skippedDuplicates: number; skippedFiltered: number; truncated: boolean }
}

function downloadText(filename: string, text: string): void {
  const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  URL.revokeObjectURL(url)
}

export function AgentMarkdownModal({ agentId, onClose, onImported }: {
  agentId: string
  onClose: () => void
  onImported: (result: ImportResult) => void
}) {
  const { t } = useTranslation('common')
  const [mode, setMode] = useState<'export' | 'import'>('export')
  const [fileTab, setFileTab] = useState<'soul' | 'memory'>('soul')
  const [bundle, setBundle] = useState<MarkdownBundle | null>(null)
  const [soulInput, setSoulInput] = useState('')
  const [memoryInput, setMemoryInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const soulFileRef = useRef<HTMLInputElement>(null)
  const memoryFileRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    let active = true
    setError('')
    roomsRequest<MarkdownBundle>(agentPath(agentId) + '/markdown')
      .then((data) => { if (active) setBundle(data) })
      .catch((cause) => { if (active) setError(cause instanceof Error ? cause.message : String(cause)) })
    return () => { active = false }
  }, [agentId])

  const loadFile = async (file: File | undefined, target: 'soul' | 'memory') => {
    if (!file) return
    const text = await file.text()
    if (target === 'soul') setSoulInput(text)
    else setMemoryInput(text)
  }

  const onFileInput = async (event: ChangeEvent<HTMLInputElement>, target: 'soul' | 'memory') => {
    const file = event.target.files?.[0]
    event.target.value = ''
    await loadFile(file, target)
  }

  const onDropFile = async (event: DragEvent<HTMLTextAreaElement>, target: 'soul' | 'memory') => {
    const file = event.dataTransfer.files?.[0]
    if (!file) return
    event.preventDefault()
    await loadFile(file, target)
  }

  const copyActive = async () => {
    setError('')
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable')
      await navigator.clipboard.writeText(activeText)
      setStatus(t('agentsMarkdownCopied', { file: activeFilename }))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  const runImport = async () => {
    if (busy || (!soulInput.trim() && !memoryInput.trim())) return
    setBusy(true); setError(''); setStatus('')
    try {
      const payload: Record<string, unknown> = { clientRequestId: roomRequestId() }
      if (soulInput.trim()) {
        if (!bundle) throw new Error(t('roomsLoading'))
        payload.expectedRevision = bundle.revision
        payload.soulMarkdown = soulInput
      }
      if (memoryInput.trim()) payload.memoryMarkdown = memoryInput
      const result = await roomsRequest<ImportResult>(agentPath(agentId) + '/markdown/import', 'POST', payload)
      setStatus(t('agentsMarkdownImportDone', {
        candidates: result.memory.candidatesCreated,
        duplicates: result.memory.skippedDuplicates,
        filtered: result.memory.skippedFiltered
      }))
      setSoulInput(''); setMemoryInput('')
      onImported(result)
      const fresh = await roomsRequest<MarkdownBundle>(agentPath(agentId) + '/markdown').catch(() => null)
      if (fresh) setBundle(fresh)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  const activeText = fileTab === 'soul' ? bundle?.soulMarkdown ?? '' : bundle?.memoryMarkdown ?? ''
  const activeFilename = fileTab === 'soul' ? 'SOUL.md' : 'MEMORY.md'

  return <RoomModal title={t('agentsMarkdownTitle')} onClose={onClose}>
    <div className="space-y-3 text-sm">
      <p className="rooms-run-note">{t('agentsMarkdownHint')}</p>
      <nav className="memory-section-tabs" aria-label={t('agentsMarkdownTitle')}>
        <button type="button" aria-current={mode === 'export' ? 'page' : undefined} onClick={() => setMode('export')}>{t('agentsMarkdownExport')}</button>
        <button type="button" aria-current={mode === 'import' ? 'page' : undefined} onClick={() => setMode('import')}>{t('agentsMarkdownImport')}</button>
      </nav>
      {mode === 'export' ? <>
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ds-border pb-1">
          <nav className="memory-section-tabs !my-0 !border-b-0" aria-label={t('agentsMarkdownExport')}>
            <button type="button" aria-current={fileTab === 'soul' ? 'page' : undefined} onClick={() => setFileTab('soul')}>SOUL.md</button>
            <button type="button" aria-current={fileTab === 'memory' ? 'page' : undefined} onClick={() => setFileTab('memory')}>MEMORY.md ({bundle?.memoryCount ?? 0})</button>
          </nav>
          <div className="flex gap-2">
            <button type="button" className="rooms-run-secondary inline-flex items-center gap-1 text-xs" disabled={!bundle}
              onClick={() => void copyActive()}>
              <Copy size={12} aria-hidden="true" /><span>{t('agentsMarkdownCopy')}</span>
            </button>
            <button type="button" className="rooms-run-primary inline-flex items-center gap-1 text-xs" disabled={!bundle}
              onClick={() => downloadText(activeFilename, activeText)}>
              <Download size={12} aria-hidden="true" /><span>{t('agentsMarkdownDownload', { file: activeFilename })}</span>
            </button>
          </div>
        </div>
        <textarea readOnly rows={14} value={bundle ? activeText : t('roomsLoading')}
          className="w-full rounded-lg border border-ds-border bg-ds-main p-2.5 font-mono text-xs text-ds-ink" />
      </> : <>
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-xs font-medium text-ds-ink">
            <span>SOUL.md ({t('agentsMarkdownOptional')})</span>
            <input ref={soulFileRef} type="file" hidden accept=".md,.markdown,text/markdown,text/plain" onChange={(e) => void onFileInput(e, 'soul')} />
            <button type="button" className="rooms-run-secondary inline-flex items-center gap-1 text-xs"
              onClick={() => soulFileRef.current?.click()}>
              <Upload size={11} aria-hidden="true" /><span>{t('agentsMarkdownChooseFile')}</span>
            </button>
          </div>
          <textarea rows={6} value={soulInput} onChange={(e) => setSoulInput(e.target.value)}
            onDragOver={(e) => e.preventDefault()} onDrop={(e) => void onDropFile(e, 'soul')}
            placeholder={t('agentsMarkdownSoulPlaceholder')}
            className="w-full rounded-lg border border-ds-border bg-ds-main p-2 font-mono text-xs text-ds-ink" />
        </div>
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-xs font-medium text-ds-ink">
            <span>MEMORY.md ({t('agentsMarkdownOptional')})</span>
            <input ref={memoryFileRef} type="file" hidden accept=".md,.markdown,text/markdown,text/plain" onChange={(e) => void onFileInput(e, 'memory')} />
            <button type="button" className="rooms-run-secondary inline-flex items-center gap-1 text-xs"
              onClick={() => memoryFileRef.current?.click()}>
              <Upload size={11} aria-hidden="true" /><span>{t('agentsMarkdownChooseFile')}</span>
            </button>
          </div>
          <textarea rows={6} value={memoryInput} onChange={(e) => setMemoryInput(e.target.value)}
            onDragOver={(e) => e.preventDefault()} onDrop={(e) => void onDropFile(e, 'memory')}
            placeholder={t('agentsMarkdownMemoryPlaceholder')}
            className="w-full rounded-lg border border-ds-border bg-ds-main p-2 font-mono text-xs text-ds-ink" />
        </div>
        <p className="rooms-run-note">{t('agentsMarkdownImportGovernance')}</p>
        <button type="button" className="rooms-run-primary inline-flex items-center gap-1.5"
          disabled={busy || (!soulInput.trim() && !memoryInput.trim())} onClick={() => void runImport()}>
          <Upload size={13} aria-hidden="true" /><span>{t(busy ? 'roomsLoading' : 'agentsMarkdownRunImport')}</span>
        </button>
      </>}
      {status ? <p role="status" className="rooms-run-note">{status}</p> : null}
      {error ? <p role="alert" className="rooms-run-error">{error}</p> : null}
    </div>
  </RoomModal>
}
