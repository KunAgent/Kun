import { lazy, Suspense, useEffect, useRef, useState, type CSSProperties, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import type { Design3dScene } from '@shared/design-3d'
import { BLENDER_RECHECK_EVENT } from '@shared/design-blender'
import { WorkbenchSurfaceErrorBoundary } from '../WorkbenchSurfaceErrorBoundary'

// A document can contain ordinary pages alongside many model boards. Do not load
// Three for a 2D document, or keep one live GL context per passive thumbnail.
const DesignModelViewer = lazy(() => import('./model-3d/DesignModelViewer'))
const ScultaViewer = lazy(() => import('./model-3d/ScultaViewer'))
const BlenderViewer = lazy(() => import('./model-3d/BlenderViewer'))

export type ModelEditorTarget = {
  relativePath: string
  canLeave: { current: (() => Promise<boolean>) | null }
  onEditPending?: (pending: boolean) => void
  onSaved?: (relativePath: string) => void
}

type Props = {
  modelPending?: boolean
  editor?: ModelEditorTarget
  scene: Design3dScene | 'invalid'
  workspaceRoot: string
  interactive?: boolean
  className?: string
  style?: CSSProperties
  title?: string
  onThumbnail?: (url: string | null) => void
}

export function DesignBoard3dPreview({ scene, workspaceRoot, modelPending, editor, interactive = true, className, style, title, onThumbnail }: Props): ReactElement {
  const { t } = useTranslation('common')
  const [blenderRevision, setBlenderRevision] = useState(0)
  const blenderKey = scene !== 'invalid' && scene.blender
    ? JSON.stringify([workspaceRoot, editor?.relativePath, scene, blenderRevision]) : undefined
  const source = blenderKey ?? scene
  const [snapshot, setSnapshot] = useState<{ source: Design3dScene | string; url: string | null }>()
  const image = snapshot?.source === source ? snapshot.url : undefined
  const capture = useRef(onThumbnail)
  capture.current = onThumbnail
  const requested = !!onThumbnail
  useEffect(() => {
    if (scene === 'invalid' || !scene.blender) return
    // Passive boards unmount their viewer once the first snapshot arrives.
    // A positive installation check must also release a cached WebGL fallback.
    const clear = () => setBlenderRevision(revision => revision + 1)
    window.addEventListener(BLENDER_RECHECK_EVENT, clear)
    return () => window.removeEventListener(BLENDER_RECHECK_EVENT, clear)
  }, [scene])
  useEffect(() => {
    if (scene === 'invalid') capture.current?.(null)
    else if (image !== undefined) capture.current?.(image)
  }, [image, requested, scene])
  const message = (text: string): ReactElement => (
    <div className={className} style={style} role="status">
      <div className="flex h-full w-full items-center justify-center bg-ds-card p-4 text-center text-sm text-ds-muted">{text}</div>
    </div>
  )
  if (modelPending) return message(t('designCanvasLoading'))
  if (scene === 'invalid') return message(t('designModelInvalidBoard'))
  if (!interactive && image) {
    return <img className={className} style={scene.blender ? { ...style, objectFit: 'contain', background: scene.background } : style}
      alt={title ?? '3D'} src={image} draggable={false} />
  }
  const Viewer = scene.blender ? BlenderViewer : scene.sculta ? ScultaViewer : DesignModelViewer
  return (
    <WorkbenchSurfaceErrorBoundary surface="design-3d" resetKey={workspaceRoot}>
      <Suspense fallback={message(t('designCanvasLoading'))}>
        <Viewer
          key={scene.sculta ? JSON.stringify([workspaceRoot, editor?.relativePath, scene]) : blenderKey}
          scene={scene} workspaceRoot={workspaceRoot} editor={editor} interactive={interactive}
          className={className} style={style} title={title}
          onThumbnail={!interactive || requested || scene.blender ? (url) => setSnapshot({ source, url }) : undefined}
        />
      </Suspense>
    </WorkbenchSurfaceErrorBoundary>
  )
}
