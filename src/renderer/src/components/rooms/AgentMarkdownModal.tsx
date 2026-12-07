import { useEffect, useState, type ChangeEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Copy, Download, Upload } from 'lucide-react'
import { RoomModal } from './RoomModal'
import { agentPath } from './agent-client'
import { roomRequestId, roomsRequest } from './rooms-client'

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

  useEffect(() => {
    let active = true
    setError('')
    roomsRequest<MarkdownBundle>(agentPath(agentId) + '/markdown')
      .then((data) => { if (active) setBundle(data) })
      .catch((cause) => { if (active) setError(cause instanceof Error ? cause.message : String(cause)) })
    return () => { active = false }
  }, [agentId])

  const readFile = async (event: ChangeEvent<HTMLInputElement>, target: 'soul' | 'memory') => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    const text = await file.text()
    if (target === 'soul') setSoulInput(text)
    else setMemoryInput(text)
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
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex gap-2">
            <button type="button" className="rooms-run-secondary text-xs" aria-pressed={fileTab === 'soul'} onClick={() => setFileTab('soul')}>SOUL.md</button>
            <button type="button" className="rooms-run-secondary text-xs" aria-pressed={fileTab === 'memory'} onClick={() => setFileTab('memory')}>MEMORY.md ({bundle?.memoryCount ?? 0})</button>
          </div>
          <div className="flex gap-2">
            <button type="button" className="rooms-run-secondary inline-flex items-center gap-1 text-xs" disabled={!bundle}
              onClick={() => { void navigator.clipboard?.writeText(activeText); setStatus(t('agentsMarkdownCopied', { file: activeFilename })) }}>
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
        <label className="block space-y-1">
          <span className="flex items-center justify-between text-xs font-medium text-ds-ink">
            <span>SOUL.md ({t('agentsMarkdownOptional')})</span>
            <input type="file" accept=".md,.markdown,text/markdown,text/plain" className="text-xs" onChange={(e) => void readFile(e, 'soul')} />
          </span>
          <textarea rows={6} value={soulInput} onChange={(e) => setSoulInput(e.target.value)} placeholder={t('agentsMarkdownSoulPlaceholder')}
            className="w-full rounded-lg border border-ds-border bg-ds-main p-2 font-mono text-xs text-ds-ink" />
        </label>
        <label className="block space-y-1">
          <span className="flex items-center justify-between text-xs font-medium text-ds-ink">
            <span>MEMORY.md ({t('agentsMarkdownOptional')})</span>
            <input type="file" accept=".md,.markdown,text/markdown,text/plain" className="text-xs" onChange={(e) => void readFile(e, 'memory')} />
          </span>
          <textarea rows={6} value={memoryInput} onChange={(e) => setMemoryInput(e.target.value)} placeholder={t('agentsMarkdownMemoryPlaceholder')}
            className="w-full rounded-lg border border-ds-border bg-ds-main p-2 font-mono text-xs text-ds-ink" />
        </label>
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
