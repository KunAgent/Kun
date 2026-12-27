import { GEMINI_LIVE_MODEL, type KundiveLiveRequest, type KundiveLiveStatus } from '../shared/kundive'

import { ResponseClock } from '../shared/kundive-timing'

type Failure = 'live-codec' | 'microphone' | 'live-timeout' | 'live-failed'
/** Private to the sandbox. Page code cannot submit offers or obtain media. */
export type LiveTransport = {
  open(request: KundiveLiveRequest): Promise<void>
  answer(sdp: string): Promise<string>
  frame(): Promise<string>
  mention?(text: string): void
  status(status: KundiveLiveStatus): void
  end(code?: Failure): void
}

// GPT Live has a continuous output track, not per-turn audio buffers. Mute the
// player immediately and keep draining it. After barge-in, a new audio onset
// or a fresh transcript can precede the normal two-track silence boundary.
// An instructions.appended acknowledgement is not a playback fence.
export class PlaybackGate {
  private loud = 0
  private readonly response = new ResponseClock()
  private reply = ''
  private lastVoice = -Infinity
  private outputUntil = 0
  private blockedUntil = 0
  private lastSample = 0
  private quietSince?: number
  private bargeIn = false
  private correction = false
  private earlyReply = ''
  private through = -1
  private cutoff = -1
  private readonly status: KundiveLiveStatus = {
    ready: false, speaking: false, interrupted: false, input: '', output: '', frames: 0
  }

  constructor(private readonly publish: LiveTransport['status'], private readonly mute: (value: boolean) => void,
    private readonly redirect: () => void, private readonly mention?: LiveTransport['mention']) {}

  private update(change: Partial<KundiveLiveStatus>) {
    Object.assign(this.status, change)
    this.publish({ ...this.status })
  }

  started() { this.update({ ready: true }) }
  frameCount(frames: number) {
    if (frames > this.status.frames) this.update({ frames })
  }

  interrupt(now: number, serverCut = false) {
    if (!this.status.ready) return
    if (this.status.interrupted) {
      if (serverCut) this.correction = true
      return
    }
    this.response.cancel()
    this.reply = ''
    this.mute(true)
    this.blockedUntil = now + 450
    this.bargeIn = this.status.speaking
    this.correction = serverCut
    this.earlyReply = ''
    this.quietSince = undefined
    this.cutoff = this.through
    this.update({ interrupted: true, output: '' })
    this.redirect()
  }

  // The normal 240 ms mic hangover is for VAD stability, not proof that the
  // caller is still talking. Only shorten it for a detected new reply.
  private canRecover() {
    return this.bargeIn && !this.loud && this.lastSample - this.lastVoice >= 100
  }

  private recover() {
    if (this.status.speaking) {
      this.response.begin(this.lastVoice)
      this.lastVoice = -Infinity
    }
    this.mute(false)
    this.update({ interrupted: false, speaking: false, output: this.earlyReply })
    this.earlyReply = ''
  }

  sample(now: number, input: number, output: number) {
    if (!this.status.ready) return
    this.lastSample = now
    const audible = output > 0.009
    if (audible) this.outputUntil = now + 230
    // Echo cancellation is enabled on the mic. Require sustained energy, not
    // a single click; a quiet speaker can also use the interrupt button.
    this.loud = input >= 0.027 ? this.loud + 1 : 0
    if (this.loud >= 3) this.lastVoice = now
    if (this.status.interrupted) {
      if (this.loud >= 3) this.bargeIn = true
      if (this.loud) this.earlyReply = ''
      // Require an observed gap in the remote stream or a new turn caption.
      const onset = audible && this.quietSince !== undefined && now - this.quietSince >= 50
      this.quietSince = audible ? undefined : this.quietSince ?? now
      if ((onset || this.earlyReply) && this.canRecover()) this.recover()
    }
    // The first reply can also arrive inside the mic hangover. Do not send
    // a stop request for audio that started *after* the user fell silent.
    const fastReply = !this.status.interrupted && audible && !this.loud && now - this.lastVoice < 240
    const speaking = !fastReply && now - this.lastVoice < 240
    if (speaking !== this.status.speaking) {
      if (speaking) {
        this.reply = ''
        this.response.cancel()
      } else {
        this.response.begin(fastReply ? this.lastVoice : now)
        this.lastVoice = -Infinity
      }
      this.update({ speaking })
    }
    if (!speaking && !this.status.interrupted && audible) {
      const latency = this.response.finish(now)
      if (latency) this.update({ latency })
    }
    if (this.loud >= 3 && now < this.outputUntil) this.interrupt(now)
    if (this.status.interrupted && !speaking && now >= Math.max(this.outputUntil, this.blockedUntil)) {
      this.recover()
    }
  }

  caption(input: boolean, delta: unknown, start: unknown, end: unknown) {
    if (!this.status.ready || typeof delta !== 'string' || !delta || typeof start !== 'number' ||
        typeof end !== 'number' || !(start >= 0 && end >= start && Number.isFinite(end))) return
    // OpenAI timestamps must follow the correction. Gemini uses receipt time,
    // so only a new model transcript after the user or a server cut qualifies.
    if (this.status.interrupted) {
      if (input && end > this.cutoff) {
        this.correction = true
        this.earlyReply = ''
      }
      if (!input && start >= this.cutoff && this.correction && this.bargeIn && !this.loud) {
        if (this.canRecover()) {
          this.cutoff = start
          this.recover()
        } else {
          // A caption can precede playback. Retain it for display only, not
          // for target matching, and discard it if speech resumes.
          this.earlyReply = (this.earlyReply + delta).slice(-320)
        }
      }
    }
    this.through = Math.max(this.through, end)
    if (this.status.interrupted) this.cutoff = this.through
    if (!input && (this.status.interrupted || start < this.cutoff)) return
    if (!input && this.mention && !this.status.speaking) {
      this.reply = (this.reply + delta).slice(-320)
      this.mention(this.reply)
    }
    const field = input ? 'input' : 'output'
    this.update({ [field]: (this.status[field] + delta).slice(-320) })
  }
}

function meter(ctx: AudioContext, track: MediaStreamTrack) {
  const analyser = ctx.createAnalyser()
  analyser.fftSize = 1024
  ctx.createMediaStreamSource(new MediaStream([track])).connect(analyser)
  const buffer = new Float32Array(analyser.fftSize)
  return () => {
    analyser.getFloatTimeDomainData(buffer)
    let energy = 0
    for (const sample of buffer) energy += sample * sample
    return Math.sqrt(energy / buffer.length)
  }
}

function gather(peer: RTCPeerConnection, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const check = () => {
      if (!signal.aborted && peer.iceGatheringState !== 'complete') return
      signal.removeEventListener('abort', check)
      peer.removeEventListener('icegatheringstatechange', check)
      if (signal.aborted) reject(signal.reason)
      else resolve()
    }
    signal.addEventListener('abort', check)
    peer.addEventListener('icegatheringstatechange', check)
    check()
  })
}

export function createLivePeer(port: LiveTransport) {
  const life = new AbortController()
  const { signal } = life
  const player = new Audio()
  let peer: RTCPeerConnection | undefined
  let events: RTCDataChannel | undefined
  let mic: MediaStream | undefined
  let video: MediaStreamTrack | undefined
  let context: AudioContext | undefined
  let ticks: ReturnType<typeof setInterval> | undefined
  let next: ReturnType<typeof setTimeout> | undefined
  let ready = false
  let gemini = false
  let transcriptId: string | undefined
  const timeout = setTimeout(() => finish('live-timeout'), 38_000)

  function dispose() {
    if (signal.aborted) return
    life.abort()
    clearTimeout(timeout)
    clearTimeout(next)
    clearInterval(ticks)
    mic?.getTracks().forEach(track => track.stop())
    video?.stop()
    player.pause()
    player.srcObject = null
    void context?.close().catch(() => {})
    const channel = events
    const connection = peer
    if (ready && channel?.readyState === 'open' && connection) {
      // Stop all capture now. Leave only a bounded drain for session.closed.
      const close = () => { clearTimeout(timer); channel.close(); connection.close() }
      const timer = setTimeout(close, 800)
      channel.onmessage = ({ data }) => {
        try {
          const event = JSON.parse(data)
          if (gemini ? event.event_type === 'interaction.cancelled' : event.type === 'session.closed') close()
        } catch { close() }
      }
      try { channel.send(JSON.stringify(gemini ? { event_type: 'interaction.cancel' } : { type: 'session.close' })) } catch { close() }
    } else connection?.close()
  }
  function finish(code?: Failure) {
    if (signal.aborted) return
    dispose()
    port.end(code)
  }
  const fail = () => finish('live-failed')
  const gate = new PlaybackGate(port.status, muted => { player.muted = muted }, () => {
    try {
      if (events?.readyState !== 'open') return fail()
      // Gemini uses automatic VAD. interaction.cancel would end the entire call.
      if (gemini) {
        transcriptId = undefined
        return
      }
      events.send(JSON.stringify({ type: 'session.instructions.append', delegation_id: null,
        event_id: crypto.randomUUID(), content: 'Stop the current reply now. Listen for the correction and answer only the latest request.' }))
    } catch { fail() }
  }, port.mention)

  // Pull one checked frame at a time. No desktop/camera capture, unbounded
  // queue, DOM element or URL containing pixels. Report RTP frames, not polls.
  async function share(sender: RTCRtpSender) {
    const canvas = document.createElement('canvas')
    const draw = canvas.getContext('2d', { alpha: false })
    if (!draw) return fail()
    let lastSent = 0
    let changed = performance.now()
    async function pump() {
      const jpeg = await port.frame()
      signal.throwIfAborted()
      const bytes = Uint8Array.from(atob(jpeg), c => c.charCodeAt(0))
      const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }))
      try {
        signal.throwIfAborted()
        if (!video) {
          const scale = Math.min(1, 1280 / Math.max(bitmap.width, bitmap.height))
          canvas.width = Math.max(2, 2 * Math.round(bitmap.width * scale / 2))
          canvas.height = Math.max(2, 2 * Math.round(bitmap.height * scale / 2))
          video = canvas.captureStream(0).getVideoTracks()[0]
          video.onended = fail
          video.contentHint = 'detail'
          await sender.replaceTrack(video)
          signal.throwIfAborted()
        }
        ;(video as CanvasCaptureMediaStreamTrack).requestFrame()
        draw!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
      } finally { bitmap.close() }
      const stats = await sender.getStats()
      signal.throwIfAborted()
      stats.forEach(report => {
        if (report.type === 'outbound-rtp' && report.kind === 'video' && report.framesSent > lastSent) {
          changed = performance.now()
          lastSent = report.framesSent
          gate.frameCount(lastSent)
        }
      })
      if (performance.now() - changed > 12_000) return fail()
      next = setTimeout(() => { void pump().catch(fail) }, 1000)
    }
    await pump()
  }

  async function start(request: KundiveLiveRequest) {
    try {
      gemini = request.selection.model === GEMINI_LIVE_MODEL
      await port.open(request)
      signal.throwIfAborted()
      const connection = peer = new RTCPeerConnection({ iceServers: [] })
      const codecs = RTCRtpSender.getCapabilities('video')?.codecs.filter(codec =>
        codec.mimeType.toLowerCase() === 'video/h264' || (gemini && codec.mimeType.toLowerCase() === 'video/vp8'))
      if (!codecs?.length) return finish('live-codec')
      const stream = await navigator.mediaDevices.getUserMedia({ video: false,
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 }
      }).catch(() => undefined)
      if (!stream) return finish('microphone')
      if (signal.aborted) { stream.getTracks().forEach(track => track.stop()); return }
      mic = stream
      const [input] = mic.getAudioTracks()
      if (!input || input.readyState !== 'live') return finish('microphone')
      input.onended = () => finish('microphone')
      input.enabled = false
      connection.addTrack(input, mic)
      const screen = connection.addTransceiver('video', { direction: 'sendonly' })
      screen.setCodecPreferences(codecs)
      const audio = context = new AudioContext()
      await audio.resume()
      signal.throwIfAborted()
      const level = meter(audio, input)
      let output = () => 0
      connection.ontrack = ({ track }) => {
        if (signal.aborted) return
        if (track.kind !== 'audio' || player.srcObject) return fail()
        track.onended = fail
        output = meter(audio, track)
        player.srcObject = new MediaStream([track])
        void player.play().catch(fail)
      }
      connection.onconnectionstatechange = () => {
        if (['failed', 'closed', 'disconnected'].includes(connection.connectionState)) fail()
      }
      const channel = events = connection.createDataChannel(gemini ? 'events' : 'oai-events')
      channel.onclose = channel.onerror = fail
      channel.onmessage = ({ data }) => {
        if (signal.aborted) return
        try {
          if (typeof data !== 'string' || data.length > 262144) return fail()
          const event = JSON.parse(data)
          const type = gemini ? event.event_type : event.type
          if (gemini) {
            switch (type) {
              case 'output.interrupted':
                transcriptId = undefined
                gate.interrupt(performance.now(), true)
                return
              case 'output.transcript.start':
                if (event.source === 'model') transcriptId = event.transcript_id
                return
              case 'output.transcript.delta': {
                const user = event.source === 'user'
                if (event.transcription_type !== 'interim' && (user ||
                    (event.source === 'model' && transcriptId && event.transcript_id === transcriptId))) {
                  const now = performance.now()
                  gate.caption(user, event.text, now, now)
                }
                return
              }
              case 'interaction.cancelled':
              case 'interaction.completed': ready = false; finish(); return
              case 'error':
              case 'interaction.failed':
              case 'interaction.requires_reconnection': fail(); return
              case 'interaction.connected': break
              default: return
            }
          }
          switch (type) {
            case 'interaction.connected':
            case 'session.started':
              if ((!gemini && type === 'interaction.connected') || ready || !player.srcObject || screen.currentDirection !== 'sendonly') return fail()
              ready = true
              clearTimeout(timeout)
              input.enabled = true
              gate.started()
              ticks = setInterval(() => gate.sample(performance.now(), level(), output()), 25)
              void share(screen.sender).catch(fail)
              break
            case 'session.input_transcript.delta':
            case 'session.output_transcript.delta':
              gate.caption(event.type === 'session.input_transcript.delta', event.delta, event.start_ms, event.end_ms)
              break
            case 'session.closed': ready = false; finish(); break
            case 'error': fail(); break
          }
        } catch { fail() }
      }
      await connection.setLocalDescription(await connection.createOffer())
      await gather(connection, signal)
      signal.throwIfAborted()
      const sdp = connection.localDescription?.sdp
      if (!sdp) return fail()
      const answer = await port.answer(sdp)
      signal.throwIfAborted()
      await connection.setRemoteDescription({ type: 'answer', sdp: answer })
    } catch { fail() }
  }
  return { start, dispose, interrupt: () => { if (!signal.aborted) gate.interrupt(performance.now()) } }
}
