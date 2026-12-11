import { Check, X } from 'lucide-react'
import { KubaiFilePlus as FilePlus, KubaiFolderPlus as FolderPlus } from '../icons/kubai-main-icons'
import { useId, useLayoutEffect, useRef, type ReactElement } from 'react'
import type { TFunction } from 'i18next'
import { CHAT_FILE_TREE_INDENT } from './chat-file-tree-rows'

export type FileTreeCreateKind = 'file' | 'directory'
export type FileTreeCreateTarget = { path: string; root: string }

export function fileTreeCreateNameError(name: string): 'fileTreeCreateNameRequired' | 'fileTreeCreateInvalidName' | null {
  if (!name.trim()) return 'fileTreeCreateNameRequired'
  // Accept one portable filename, not a path; dotfiles and extensionless names are valid.
  if (name !== name.trim() || /^(['`]).*\1$/.test(name) || /[<>:"/\\|?*]/.test(name) ||
      [...name].some((char) => char.charCodeAt(0) < 32) ||
      /[. ]$/.test(name) || /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(name)) {
    return 'fileTreeCreateInvalidName'
  }
  return null
}

export function ChatFileTreeCreateRow({ kind, depth, destination, name, error, busy, onChange, onSubmit, onCancel, t }: {
  kind: FileTreeCreateKind
  depth: number
  destination: string
  name: string
  error?: string
  busy: boolean
  onChange: (name: string) => void
  onSubmit: () => void
  onCancel: () => void
  t: TFunction
}): ReactElement {
  const inputRef = useRef<HTMLInputElement>(null)
  const id = useId()
  const Icon = kind === 'file' ? FilePlus : FolderPlus
  const label = t(kind === 'file' ? 'fileTreeCreateFileName' : 'fileTreeCreateDirectoryName')
  useLayoutEffect(() => {
    inputRef.current?.focus()
    inputRef.current?.scrollIntoView?.({ block: 'nearest' })
  }, [error])
  return (
    <form
      className="ds-file-tree-create"
      style={{ marginInlineStart: `min(${depth * CHAT_FILE_TREE_INDENT + 6}px, 35%)` }}
      aria-busy={busy}
      onSubmit={(event) => { event.preventDefault(); onSubmit() }}
      onKeyDown={(event) => {
        event.stopPropagation()
        if (event.key === 'Escape' && !busy && !event.nativeEvent.isComposing) {
          event.preventDefault()
          onCancel()
        }
        if (event.key === 'Enter' && event.nativeEvent.isComposing) event.preventDefault()
      }}
    >
      <div className="ds-file-tree-create-controls">
        <Icon className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
        <input ref={inputRef} value={name} placeholder={label} aria-label={label}
          aria-describedby={error ? `${id}-path ${id}-error` : `${id}-path`}
          aria-invalid={error ? true : undefined}
          readOnly={busy} autoComplete="off" spellCheck={false}
          onChange={(event) => onChange(event.target.value)} />
        <button type="submit" disabled={busy} title={t('fileTreeCreateConfirm')} aria-label={t('fileTreeCreateConfirm')}>
          <Check size={14} aria-hidden="true" />
        </button>
        <button type="button" disabled={busy} title={t('fileTreeCreateCancel')} aria-label={t('fileTreeCreateCancel')} onClick={onCancel}>
          <X size={14} aria-hidden="true" />
        </button>
      </div>
      <div className="ds-file-tree-create-meta">
        <span id={`${id}-path`}>{t('fileTreeCreateDestination')} <code>{destination}</code></span>
        <span>{busy ? t('fileTreeCreatePending') : t('fileTreeCreateKeys')}</span>
      </div>
      {error ? <div id={`${id}-error`} className="ds-file-tree-create-error" role="alert">{error}</div> : null}
    </form>
  )
}
