import { useEffect, useRef, useState, type ReactElement } from 'react'
import './player.css'
import { exportToSvg } from '@excalidraw/excalidraw'
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types'
import type { CanvasAnimation } from '../shared/canvas-animation'
import { animateSvg, tagScene, timeline, type PlaybackMode } from './animation'
import { exportMotion, ExportLimitError, UnsupportedCodecError, type MotionFormat } from './animation-export'

const words = {
  zh: {
    auto: '逐步展开', links: '连线绘制', sequence: 'AI 编排', exit: '退出演示', download: '导出', format: '导出格式', compact: '紧凑',
    error: '无法生成演示，请检查画布元素', failed: '导出未完成', play: '播放', pause: '暂停', restart: '重播', speed: '倍速', time: '进度',
    mode: '演示方式', loading: '准备演示…', focus: '自动聚焦', particles: '数据粒子', cancel: '取消', saving: '正在保存…',
    unsupported: '设备不支持 MP4 编码，请改用 GIF 或 SVG', size: '超出导出限制，请选紧凑模式、缩短演示或改用其他格式', svg: '动态 SVG'
  },
  en: {
    auto: 'Reveal', links: 'Draw links', sequence: 'AI sequence', exit: 'Exit', download: 'Export', format: 'Export format', compact: 'Compact',
    error: 'No playable elements', failed: 'Export not completed', play: 'Play', pause: 'Pause', restart: 'Replay', speed: 'Speed', time: 'Position',
    mode: 'Presentation mode', loading: 'Preparing…', focus: 'Auto focus', particles: 'Data particles', cancel: 'Cancel', saving: 'Saving…',
    unsupported: 'MP4 encoding unavailable. Try GIF or SVG.', size: 'Export limit reached. Try compact mode, a shorter sequence or a different format.', svg: 'Animated SVG'
  }
}

export function CanvasPlayer({ api, animation, locale, title, close, download }: {
  api: ExcalidrawImperativeAPI
  animation?: CanvasAnimation
  locale: keyof typeof words
  title: string
  close: () => void
  download: (blob: Blob, format: string) => Promise<void>
}): ReactElement {
  const text = words[locale]
  const [elements] = useState(() => api.getSceneElements())
  const [mode, setMode] = useState<PlaybackMode>(animation?.steps.length ? 'sequence' : 'auto')
  const [duration, setDuration] = useState(0)
  const [time, setTime] = useState(0)
  const [reduced] = useState(() => Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches))
  const [playing, setPlaying] = useState(!reduced)
  const [speed, setSpeed] = useState(1)
  const [error, setError] = useState('')
  const [autoFocus, setAutoFocus] = useState(!reduced && (animation?.autoFocus ?? false))
  const [particles, setParticles] = useState(!reduced && (animation?.particles ?? true))
  const [format, setFormat] = useState<MotionFormat>('svg')
  const [compact, setCompact] = useState(false)
  const [progress, setProgress] = useState<number | null>(null)
  const exporting = progress !== null
  const job = useRef<AbortController | null>(null)
  const stage = useRef<HTMLDivElement>(null)
  const root = useRef<HTMLDivElement>(null)
  const svg = useRef<SVGSVGElement | null>(null)
  const position = useRef(0)
  const hasLinks = elements.some(e => e.type === 'arrow' || e.type === 'line')

  function seek(ms: number): void {
    position.current = ms
    svg.current?.setCurrentTime(ms / 1000)
    setTime(ms)
  }

  useEffect(() => {
    root.current?.focus()
    return () => { job.current?.abort() }
  }, [])

  useEffect(() => {
    let active = true
    const container = stage.current!
    setDuration(0)
    setError('')
    async function prepare(): Promise<void> {
      const cues = timeline(elements, mode, animation)
      const frame = await exportToSvg({
        elements: tagScene(elements), files: api.getFiles(), exportPadding: 32,
        appState: { ...api.getAppState(), exportBackground: true, exportEmbedScene: false }
      })
      if (!active) return
      // Group bounds and transforms are only reliable in a connected SVG.
      container.replaceChildren(frame)
      frame.pauseAnimations()
      const end = animateSvg(frame, elements, cues, { particles, autoFocus })
      svg.current = frame
      seek(Math.min(position.current, end))
      setDuration(end)
    }
    void prepare().catch(() => { if (active) setError(text.error) })
    return () => {
      active = false
      svg.current = null
      container.replaceChildren()
    }
  }, [api, elements, mode, animation, text, particles, autoFocus])

  useEffect(() => {
    if (!duration || !playing || exporting) return
    let previous = performance.now()
    let raf = requestAnimationFrame(tick)
    function tick(now: number): void {
      if (job.current) return
      seek(Math.min(duration, position.current + Math.max(0, now - previous) * speed))
      previous = now
      if (position.current >= duration) setPlaying(false)
      else raf = requestAnimationFrame(tick)
    }
    return () => cancelAnimationFrame(raf)
  }, [duration, playing, speed, exporting])

  async function save(): Promise<void> {
    if (!svg.current || job.current) return
    const controller = new AbortController()
    job.current = controller
    setError('')
    setProgress(0)
    try {
      const blob = await exportMotion({ svg: svg.current, duration, format, compact, signal: controller.signal, progress: setProgress })
      controller.signal.throwIfAborted()
      setProgress(100)
      await download(blob, format === 'svg' ? 'animated.svg' : format)
    } catch (err) {
      if (!controller.signal.aborted) {
        setError(err instanceof ExportLimitError ? text.size : err instanceof UnsupportedCodecError ? text.unsupported : text.failed)
      }
    } finally {
      job.current = null
      setProgress(null)
    }
  }

  return <div className="kc-player" ref={root} tabIndex={-1} onKeyDown={event => {
    if (event.key === 'Escape') {
      if (job.current) job.current.abort()
      else close()
    }
  }}>
    <header className="kun-canvas-toolbar">
      <span className="kun-canvas-title">{title}</span>
      <select aria-label={text.mode} disabled={exporting} value={mode} onChange={e => {
        seek(0)
        setMode(e.target.value as PlaybackMode)
        setPlaying(!reduced)
      }}>
        {animation?.steps.length ? <option value="sequence">{text.sequence}</option> : null}
        <option value="auto">{text.auto}</option>
        {hasLinks && <option value="links">{text.links}</option>}
      </select>
      {hasLinks && <button disabled={exporting} aria-pressed={particles} onClick={() => setParticles(!particles)}>{text.particles}</button>}
      <button disabled={exporting} aria-pressed={autoFocus} onClick={() => setAutoFocus(!autoFocus)}>{text.focus}</button>
      <button disabled={exporting} onClick={close}>{text.exit}</button>
    </header>
    <div className="kc-frame" ref={stage} />
    {(error || !duration) && <div role="status">{error || text.loading}</div>}
    {duration > 0 && <>
      <footer inert={exporting}>
        <button aria-label={playing ? text.pause : text.play} onClick={() => {
          if (time >= duration) seek(0)
          setPlaying(!playing)
        }}>{playing ? 'Ⅱ' : '▶'}</button>
        <button aria-label={text.restart} onClick={() => { seek(0); setPlaying(true) }}>↺</button>
        <input aria-label={text.time} type="range" min={0} max={duration} value={time} onChange={e => { setPlaying(false); seek(+e.target.value) }} />
        <span>{(time / 1000).toFixed(1)} / {(duration / 1000).toFixed(1)}s</span>
        <select aria-label={text.speed} value={speed} onChange={e => setSpeed(+e.target.value)}>
          {[0.5, 1, 1.5, 2].map(value => <option key={value} value={value}>{value}×</option>)}
        </select>
      </footer>
      <div className="kc-export kun-canvas-toolbar">
        <select aria-label={text.format} disabled={exporting} value={format} onChange={e => { setFormat(e.target.value as MotionFormat); setError('') }}>
          <option value="svg">{text.svg}</option><option value="mp4">MP4</option><option value="gif">GIF</option>
        </select>
        {format !== 'svg' && <label><input type="checkbox" disabled={exporting} checked={compact} onChange={e => setCompact(e.target.checked)} />{text.compact}</label>}
        {progress === null ? <button className="kc-present" onClick={() => void save()}>{text.download}</button>
          : progress === 100 ? <span role="status">{text.saving}</span>
            : <><progress value={progress} max={100} aria-label={text.download} /><span>{progress}%</span><button onClick={() => job.current?.abort()}>{text.cancel}</button></>}
      </div>
    </>}
  </div>
}
