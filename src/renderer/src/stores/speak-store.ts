import { create } from 'zustand'
import type { LocalSanottsAssetProgress } from '@shared/local-sanotts'
import type { SpeakSettings } from '../components/chat/speak-assets'

export type SpeakPhase =
  /** Nothing is speaking. */
  | 'idle'
  /** Preparing text, checking assets. */
  | 'preparing'
  /** Runtime or voice files are downloading. */
  | 'downloading'
  /** Synthesizing the first chunk; no audio yet. */
  | 'synthesizing'
  /** Audio is playing. */
  | 'speaking'

export type SpeakDownloadState = {
  asset: LocalSanottsAssetProgress['asset']
  /** Human label for the asset being fetched. */
  label: string
  downloadedBytes: number
  totalBytes?: number
  percent?: number
  speedBytesPerSecond?: number
}

type SpeakStoreState = {
  /** Shared by the Speak action and saved recording lookup. Null until resolved. */
  settings: SpeakSettings | null
  /** Assistant block currently owning playback; only one speaks at a time. */
  activeBlockId: string | null
  phase: SpeakPhase
  /** Progress card contents while assets download; null hides the card. */
  download: SpeakDownloadState | null
  /** Last failure, surfaced next to the Speak action. */
  error: string | null
  errorBlockId: string | null
  recordingNotice: string | null
  setRecordingNotice: (notice: string | null) => void
  /** Chunks queued for playback and an estimate, not playback progress. */
  progress: { spoken: number; total: number } | null
  setSettings: (settings: SpeakSettings) => void
  start: (blockId: string) => void
  setPhase: (phase: SpeakPhase) => void
  setDownload: (download: SpeakDownloadState | null) => void
  setProgress: (progress: { spoken: number; total: number } | null) => void
  fail: (error: string, blockId?: string) => void
  clearError: () => void
  reset: () => void
}

const IDLE = {
  activeBlockId: null,
  phase: 'idle' as SpeakPhase,
  download: null,
  progress: null
}

export const useSpeakStore = create<SpeakStoreState>((set) => ({
  ...IDLE,
  settings: null,
  error: null,
  errorBlockId: null,
  recordingNotice: null,
  setRecordingNotice: (recordingNotice) => set({ recordingNotice }),
  setSettings: (settings) => set({ settings }),
  start: (blockId) =>
    set({ activeBlockId: blockId, phase: 'preparing', download: null, progress: null, error: null, recordingNotice: null }),
  setPhase: (phase) => set((state) => (state.activeBlockId ? { phase } : state)),
  setDownload: (download) => set({ download }),
  setProgress: (progress) => set({ progress }),
  fail: (error, blockId) => set({ ...IDLE, error, errorBlockId: blockId ?? null }),
  clearError: () => set({ error: null }),
  reset: () => set({ ...IDLE, recordingNotice: null })
}))

