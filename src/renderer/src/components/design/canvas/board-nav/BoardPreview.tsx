import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactElement } from 'react'
import { PanelsTopLeft } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { isHtmlFrame, isSvgFrame, shapeGeometry } from '../../../../design/canvas/canvas-types'
import { useSvgArtifactPreview } from '../../../../design/svg/use-svg-artifact-preview'
import { useDesignHtmlPreview } from '../../DesignHtmlPreviewHost'
import { thumbnailQueue } from './thumbnail-queue'
import { useHtmlFrameThumbnailCapture } from '../html-frame/use-html-frame-thumbnail-capture'
import { getHtmlFrameThumbnail, shareHtmlFrameThumbnail, subscribeToHtmlFrameThumbnails, thumbnailKey } from '../html-frame/shared-html-frame-thumbnails'
import type { Board } from './board-navigation'

type Size = { width: number; height: number }
type Props = { workspaceRoot: string; board: Board; mode: 'list' | 'peek' | 'before' | 'after' }

function SvgPreview({ workspaceRoot, path, title }: { workspaceRoot: string; path: string; title: string }) {
  const preview = useSvgArtifactPreview(workspaceRoot, path, 'light')
  return preview.srcDoc ? <iframe sandbox="" tabIndex={-1} title={title} srcDoc={preview.srcDoc} /> : <Fallback />
}

function Fallback() {
  const { t } = useTranslation('common')
  return <span className="bn-fallback" title={t('canvasNavNoPreview')}><PanelsTopLeft size={19} /></span>
}

function variant({ shape, version, artifact }: Board) {
  return { width: shape.width, height: shape.height, versionId: version?.id, updatedAt: version?.createdAt ?? artifact?.updatedAt }
}

/** Keep authored breakpoints. List and adjacent-board warmups only mount with
 * a queue ticket and unmount immediately after capture, timeout or scrolling. */
function HtmlPreview({ workspaceRoot, board, mode, size, image, finish, previous }: Props & {
  size: Size; image?: string; finish: () => void; previous?: string
}) {
  const { t } = useTranslation('common')
  const { width, height } = board.shape
  const scale = Math.min(size.width / width, size.height / height)
  const { state, renderWebview, webview } = useDesignHtmlPreview({
    workspaceRoot, relativePath: board.path, partition: `kun-proto-compare-${mode}`,
    zoom: 1, retryMissingFile: false, mountWhileSkeleton: false, allow3d: true
  })
  const { versionId, updatedAt } = variant(board)
  const path = board.path!
  const capture = useCallback((_id: string, _key: string, data: string | null) => {
    if (data) shareHtmlFrameThumbnail(workspaceRoot, path, data, { width, height, versionId, updatedAt })
    finish()
  }, [finish, height, path, updatedAt, versionId, width, workspaceRoot])
  const unavailable = !!state.error || state.renderState === 'skeleton' || (mode === 'list' && state.is3d)
  useEffect(() => { if (unavailable) finish() }, [unavailable, finish])
  useHtmlFrameThumbnailCapture({
    shapeId: board.shape.id, webview, webviewUrl: state.webviewUrl, ready: state.ready && state.renderState === 'renderable',
    captureKey: `${path}:${state.revision}`, enabled: !unavailable && !state.is3d && !image, onCapture: capture
  })
  if (unavailable) return <span className="bn-message">{t('canvasNavNoPreview')}</span>
  return <span className="bn-guest" style={{ width: width * scale, height: height * scale }}>
    {renderWebview({
      title: board.title, extraProps: { tabIndex: -1 }, interactive3d: false,
      style: { display: 'flex', width, height, transform: `scale(${scale})`, transformOrigin: 'top left', pointerEvents: 'none' }
    })}
    {!state.ready && !state.is3d && <span className="bn-message">{image
      ? <img src={image} alt="" draggable={false} /> : previous
        ? <TransitionFrame image={previous} /> : t('designCanvasLoading')}</span>}
  </span>
}

// Show the last capture as an obscured loading surface only. It is never
// presented as the new artwork, stored under the new key or used for capture.
function TransitionFrame({ image }: { image: string }) {
  const { t } = useTranslation('common')
  return <span className="bn-message bn-transition">
    <img src={image} draggable={false} alt="" />
    <span>{t('designCanvasLoading')}</span>
  </span>
}

function ComparisonPreview(props: Props) {
  const { board, workspaceRoot } = props
  const id = thumbnailKey(workspaceRoot, board.path!, variant(board))
  const [last, setLast] = useState<{ id: string; image: string }>()
  const remember = useCallback((image: string) => setLast({ id, image }), [id])
  return <HtmlThumbnail key={id} {...props} previous={last?.id !== id ? last?.image : undefined} remember={remember} />
}

function HtmlThumbnail(props: Props & { previous?: string; remember?: (image: string) => void }) {
  const { board, workspaceRoot, mode } = props
  const holder = useRef<HTMLSpanElement>(null)
  const [size, setSize] = useState<Size>()
  const [finished, setFinished] = useState(false)
  const finish = useCallback(() => setFinished(true), [])
  const image = useSyncExternalStore(subscribeToHtmlFrameThumbnails,
    () => getHtmlFrameThumbnail(workspaceRoot, board.path!, variant(board)), () => undefined)
  const { remember, previous } = props
  useLayoutEffect(() => { if (image) remember?.(image) }, [image, remember])
  const list = mode === 'list'
  const pending = board.artifact?.previewStatus === 'pending' && board.artifact.relativePath === board.path
  const useGuest = !list || (!image && !finished && !pending)
  const id = thumbnailKey(workspaceRoot, board.path!, variant(board))
  useLayoutEffect(() => {
    const host = holder.current
    if (!useGuest || !host || typeof ResizeObserver === 'undefined') return
    let cancel: (() => void) | undefined
    const measure = (): void => setSize({ width: host.clientWidth, height: host.clientHeight })
    const observer = new ResizeObserver(measure)
    const start = (): void => { measure(); observer.observe(host) }
    const timer = window.setTimeout(() => {
      if (list) cancel = thumbnailQueue.add(id, start)
      else start()
    }, mode === 'peek' ? 220 : list ? 100 : 65)
    return () => { window.clearTimeout(timer); observer.disconnect(); cancel?.() }
  }, [id, list, mode, useGuest])
  return <span ref={holder} className="bn-html">
    {useGuest && size && size.width > 0 && size.height > 0
      ? <HtmlPreview {...props} size={size} image={image} finish={finish} />
      : image ? <img src={image} alt="" draggable={false} decoding="async" /> : previous ? <TransitionFrame image={previous} /> : <Fallback />}
  </span>
}

/** At rest warm the nearest neighbors with the same bounded scheduler. */
export function BoardNeighbors({ boards, index, workspaceRoot }: { boards: Board[]; index: number; workspaceRoot: string }) {
  const [settled, setSettled] = useState(-1)
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(index), 360)
    return () => window.clearTimeout(timer)
  }, [index])
  if (index < 0 || settled !== index) return null
  return <span className="bn-neighbors" inert aria-hidden="true">
    {[-1, 1, -2, 2].map(delta => {
      const b = boards[index + delta]
      return b?.path && isHtmlFrame(b.shape) && !b.missing
        ? <HtmlThumbnail key={thumbnailKey(workspaceRoot, b.path, variant(b)) + delta} board={b} mode="list" workspaceRoot={workspaceRoot} />
        : null
    })}
  </span>
}

export function BoardPreview(props: Props): ReactElement {
  const { workspaceRoot, board: { shape, path, title }, mode } = props
  const host = useRef<HTMLSpanElement>(null)
  const [visible, setVisible] = useState(mode !== 'list' || typeof IntersectionObserver === 'undefined')
  useEffect(() => {
    if (mode !== 'list' || !host.current || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting))
    observer.observe(host.current)
    return () => observer.disconnect()
  }, [mode])
  const { x, y, width, height } = shapeGeometry(shape).selrect
  // Reuse the rendered subtree, including nested frames, paint defs and
  // workspace images. No second set of DOM IDs or motion targets.
  function content(): ReactElement {
    if (props.board.missing) return <Fallback />
    if (isHtmlFrame(shape)) {
      if (!path) return <Fallback />
      if (mode === 'before' || mode === 'after') return <ComparisonPreview key={workspaceRoot} {...props} />
      return <HtmlThumbnail key={thumbnailKey(workspaceRoot, path, variant(props.board))} {...props} />
    }
    if (isSvgFrame(shape)) return path ? <SvgPreview key={path} workspaceRoot={workspaceRoot} path={path} title={title} /> : <Fallback />
    return <svg viewBox={`${x} ${y} ${width} ${height}`}><use href={`#shape-${shape.id}`} /></svg>
  }
  return <span className="bn-thumb" ref={host} inert aria-hidden="true">{visible && content()}</span>
}
