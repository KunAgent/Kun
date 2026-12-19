import { z } from 'zod'
import type { AppSettingsV1 } from '../../shared/app-settings'
import { resolveProviderProxyUrl } from '../../shared/app-settings-provider-core'
import { resolveKunSpeechToTextSettings } from '../../shared/app-settings-provider-media'
import { isLocalWhisperModelId } from '../../shared/local-whisper'
import { isSpeechToTextConfigured, SPEECH_TRANSCRIPTION_MAX_BASE64_CHARS, SPEECH_TRANSCRIPTION_MAX_DURATION_MS,
  type SpeechTranscriptionResult } from '../../shared/speech-to-text'
import { fetchWithOptionalProxy } from '../proxy-fetch'
import { transcribeViaGeminiCliAudio } from '../services/gemini-cli-speech-to-text-service'
import { getLocalWhisperModelStatus, transcribeViaLocalWhisper } from '../services/local-whisper-service'
import { requestSpeechTranscription } from '../services/speech-to-text-service'

// Only the canonical mono PCM format emitted by useVoiceCapture, never a renderer endpoint or credential.
export const audioSchema = z.object({
  audioBase64: z.string().min(60).max(SPEECH_TRANSCRIPTION_MAX_BASE64_CHARS),
  mimeType: z.literal('audio/wav'),
  durationMs: z.number().positive().max(SPEECH_TRANSCRIPTION_MAX_DURATION_MS).optional()
}).strict().refine(({ audioBase64 }) => {
  if (audioBase64.length > SPEECH_TRANSCRIPTION_MAX_BASE64_CHARS) return false
  const wav = Buffer.from(audioBase64, 'base64')
  return wav.length > 44 && wav.length % 2 === 0 && wav.length - 44 <= 32 * SPEECH_TRANSCRIPTION_MAX_DURATION_MS &&
    wav.toString('base64') === audioBase64 && wav.toString('latin1', 0, 4) === 'RIFF' && wav.readUInt32LE(4) === wav.length - 8 &&
    wav.toString('latin1', 8, 16) === 'WAVEfmt ' && wav.readUInt32LE(16) === 16 && wav.readUInt16LE(20) === 1 &&
    wav.readUInt16LE(22) === 1 && wav.readUInt32LE(24) === 16000 && wav.readUInt32LE(28) === 32000 &&
    wav.readUInt16LE(32) === 2 && wav.readUInt16LE(34) === 16 && wav.toString('latin1', 36, 40) === 'data' &&
    wav.readUInt32LE(40) === wav.length - 44
})

export async function speechInfo(settings: AppSettingsV1) {
  const speech = resolveKunSpeechToTextSettings(settings)
  const unavailable = { ready: false, recipient: '' }
  if (!isSpeechToTextConfigured(speech)) return unavailable
  if (speech.protocol === 'local-whisper') {
    if (!isLocalWhisperModelId(speech.model) || (await getLocalWhisperModelStatus(speech.model)).state !== 'ready') return unavailable
    return { ready: true, recipient: `Local Whisper / ${speech.model}` }
  }
  if (speech.protocol === 'gemini-cli-audio') return { ready: true, recipient: `Gemini CLI / ${speech.model}` }
  const url = new URL(speech.baseUrl)
  if (url.username || url.password || !['http:', 'https:'].includes(url.protocol)) return unavailable
  return { ready: true, recipient: [speech.providerId, url.host, speech.model].filter(Boolean).join(' / ') }
}

export async function transcribe(settings: AppSettingsV1, audio: z.infer<typeof audioSchema>, signal: AbortSignal): Promise<SpeechTranscriptionResult> {
  signal.throwIfAborted()
  const speech = resolveKunSpeechToTextSettings(settings)
  const proxy = resolveProviderProxyUrl(settings, speech.providerId)
  const options = (init?: RequestInit): RequestInit => ({
    ...init, redirect: 'error', signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal
  })
  const result = await requestSpeechTranscription(settings, audio, {
    fetchImpl: (input, init) => fetchWithOptionalProxy(typeof input === 'string' || input instanceof URL ? input : input.url, options(init), proxy),
    localWhisperTranscriber: (request, config) => transcribeViaLocalWhisper(request, config, signal),
    geminiCliTranscriber: (config, request) => transcribeViaGeminiCliAudio(config, request, {
      fetchImpl: (input, init) => fetch(input, options(init))
    })
  })
  signal.throwIfAborted()
  return result.ok ? { ok: true, text: result.text } : { ok: false, message: 'unavailable' }
}
