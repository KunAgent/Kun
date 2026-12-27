import { useEffect, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, FileAudio, Loader2 } from 'lucide-react'
import { ExportMenuItem, ExportMenuSeparator } from '../export-menu'
import { KubaiDownload as Download } from '../icons/kubai-main-icons'
import { localSanottsTrackFileName } from '@shared/local-sanotts-tracks'
import { speakTrackStored, useSpeakTrackStore } from '../../stores/speak-track-store'
import { useSpeakStore } from '../../stores/speak-store'
import { useSpeakEnabled } from './use-speak-enabled'
import { speakTrackKeyFor } from './speak-controller'

/** Resolve only on opening the menu/sheet, not on each render of every answer. */
export function storedTrackFor(text: string): string | null {
  const settings = useSpeakStore.getState().settings
  const { keys } = useSpeakTrackStore.getState()
  if (!settings?.enabled || !keys?.size || typeof window.kunGui?.exportLocalSanottsTrack !== 'function') return null
  const key = speakTrackKeyFor(text, settings)
  return speakTrackStored(keys, key) ? key : null
}

/** This path never starts synthesis, even if the recording disappeared. */
export function saveSpeakTrack(key: string, createdAt?: string) {
  return window.kunGui.exportLocalSanottsTrack({ key, fileName: localSanottsTrackFileName(createdAt) })
}

/** Mounted per menu opening. Never insert a new row under an open pointer.
 * A removed recording or changed voice invalidates the snapshot immediately. */
export function AudioExportItem({ text, busy, saving, savedKey, onSave }: {
  text: string
  busy: boolean
  saving: boolean
  savedKey: string | null
  onSave: (key: string) => void
}) {
  const { t } = useTranslation('common')
  const [key] = useState(() => storedTrackFor(text))
  const settings = useSpeakStore((s) => s.settings)
  const stored = useSpeakTrackStore((s) => speakTrackStored(s.keys, key))
  if (!key || !stored || !settings?.enabled || key !== speakTrackKeyFor(text, settings)) return null
  const saved = key === savedKey
  const Icon = saving ? Loader2 : saved ? Check : FileAudio
  return <>
    <ExportMenuSeparator />
    <ExportMenuItem aria-disabled={busy} aria-busy={saving} onClick={() => onSave(key)}
      data-speak-track-state={saving ? 'saving' : saved ? 'saved' : 'ready'}
      icon={<Icon aria-hidden size={18} className={saving ? 'motion-safe:animate-spin' : undefined} />}>
      {t(saved ? 'speakTrackSaved' : 'speakTrackDownload')}
    </ExportMenuItem>
  </>
}

/** Standalone action for the mobile sheet. Desktop uses the export menu. */
export function AssistantSpeakTrackButton({ text, createdAt }: {
  text: string
  createdAt?: string
}): ReactElement | null {
  const { t } = useTranslation('common')
  useSpeakEnabled()
  const settings = useSpeakStore((s) => s.settings)
  const keys = useSpeakTrackStore((s) => s.keys)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!saved) return
    const timer = window.setTimeout(() => setSaved(false), 2_000)
    return () => window.clearTimeout(timer)
  }, [saved])

  const trackKey = settings && keys && storedTrackFor(text)
  if (!trackKey) return null

  const onClick = async (): Promise<void> => {
    if (saving) return
    setSaving(true)
    setSaved(false)
    setError('')
    try {
      const result = await saveSpeakTrack(trackKey, createdAt)
      if (result.ok) setSaved(true)
      else if (!result.canceled) setError(result.message || t('writeExportUnavailable'))
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : String(saveError))
    } finally {
      setSaving(false)
    }
  }
  const label = saved ? t('speakTrackSaved') : t('speakTrackDownload')
  return (
    <button type="button" onClick={() => void onClick()} aria-busy={saving} aria-disabled={saving}
      title={error ? t('speakTrackSaveFailed', { message: error }) : label}
      aria-label={label}
      data-speak-track-state={error ? 'error' : saved ? 'saved' : saving ? 'saving' : 'ready'}
      data-assistant-action="speak-track"
      className={`flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 transition hover:bg-ds-hover ${
        error ? 'text-rose-400 hover:text-rose-300' : 'text-ds-faint hover:text-ds-muted'
      }`}
    >
      {saving ? <Loader2 className="size-3.5 motion-safe:animate-spin" strokeWidth={1.8} />
        : saved ? <Check className="size-3.5" strokeWidth={2} />
          : <Download className="size-3.5" strokeWidth={1.8} />}
      <span>{label}</span>
    </button>
  )
}
