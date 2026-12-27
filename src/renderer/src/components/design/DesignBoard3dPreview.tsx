import { lazy, Suspense, useEffect, useRef, useState, type CSSProperties, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import type { Design3dScene } from '@shared/design-3d'
import { WorkbenchSurfaceErrorBoundary } from '../WorkbenchSurfaceErrorBoundary'

// A document can contain ordinary pages alongside many model boards. Do not load
// Three for a 2D document, or keep one live GL context per passive thumbnail.
const DesignModelViewer = lazy(() => import('./model-3d/DesignModelViewer'))

type Props = {
  scene: Design3dScene | 'invalid'
  workspaceRoot: string
  interactive?: boolean
  className?: string
  style?: CSSProperties
  title?: string
  onThumbnail?: (url: string | null) => void
}

export function DesignBoard3dPreview({ scene, workspaceRoot, interactive = true, className, style, title, onThumbnail }: Props): ReactElement {
  const { t } = useTranslation('common')
  const [snapshot, setSnapshot] = useState<{ source: Design3dScene; url: string | null }>()
  const image = snapshot?.source === scene ? snapshot.url : undefined
  const capture = useRef(onThumbnail)
  capture.current = onThumbnail
  const requested = !!onThumbnail
  useEffect(() => {
    if (scene === 'invalid') capture.current?.(null)
    else if (image !== undefined) capture.current?.(image)
  }, [image, requested, scene])
  const message = (text: string): ReactElement => (
    <div className={className} style={style} role="status">
      <div className="flex h-full w-full items-center justify-center bg-ds-card p-4 text-center text-sm text-ds-muted">{text}</div>
    </div>
  )
  if (scene === 'invalid') return message(t('designModelInvalidBoard'))
  if (!interactive && image) {
    return <img className={className} style={style}
      alt={title ?? '3D'} src={image} draggable={false} />
  }
  return (
    <WorkbenchSurfaceErrorBoundary surface="design-3d" resetKey={workspaceRoot}>
      <Suspense fallback={message(t('designCanvasLoading'))}>
        <DesignModelViewer
          scene={scene} workspaceRoot={workspaceRoot} interactive={interactive}
          className={className} style={style} title={title}
          onThumbnail={!interactive || requested ? (url) => setSnapshot({ source: scene, url }) : undefined}
        />
      </Suspense>
    </WorkbenchSurfaceErrorBoundary>
  )
}
