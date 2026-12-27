import type { DesignExportBoard, DesignExportFormat } from '@shared/design-export'
import { isHtmlFrame, type CanvasShape } from '../../../../design/canvas/canvas-types'
import { embeddedArtifactFile } from '../../../../design/canvas/embedded-artifact-file'
import type { DesignArtifact } from '../../../../design/design-types'
import { useCallback, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { useCanvasShapeStore } from '../../../../design/canvas/canvas-shape-store'
import {
  exportCanvasFromSvg,
  type CanvasExportFormat
} from '../../../../design/canvas/canvas-export'

type ExportBoards = DesignExportBoard[]

export function canvasExportBoards(frames: readonly CanvasShape[], artifacts: readonly DesignArtifact[]): ExportBoards {
  const boards: ExportBoards = []
  for (const frame of frames) {
    if (!isHtmlFrame(frame)) continue
    const file = embeddedArtifactFile(frame, artifacts)
    if (!file || file.artifact.kind !== 'html' || !/\.html?$/i.test(file.path)) continue
    if (/^(?:[a-z]+:|[/\\])/i.test(file.path) || file.path.split(/[/\\]/).includes('..')) continue
    if (file.artifact.previewStatus && file.artifact.previewStatus !== 'ready' && file.path === file.artifact.relativePath) continue
    const width = Math.round(frame.width)
    const height = Math.round(frame.height)
    if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) continue
    boards.push({ path: file.path, title: file.artifact.title || frame.name, width, height })
  }
  return boards
}

type ExportOptions = {
  workspaceRoot: string
  format: DesignExportFormat
  unavailableMessage: string
  failedMessage: string
  modelPdfMessage?: string
}

export async function exportDesignPrototypeArtifact(options: ExportOptions & {
  artifacts: readonly DesignArtifact[]
  preferredArtifactId: string | null
}): Promise<void> {
  const artifact = options.artifacts.find((candidate) => (
    candidate.kind === 'html' && candidate.id === options.preferredArtifactId
  )) ?? options.artifacts.find((candidate) => candidate.kind === 'html')
  return exportDesignBoards({
    ...options,
    boards: artifact ? [{ path: artifact.relativePath, title: artifact.title }] : []
  })
}

export async function exportDesignBoards(options: ExportOptions & { boards: ExportBoards }): Promise<void> {
  const [first] = options.boards
  if (!first) throw new Error(options.unavailableMessage)
  if (typeof window.kunGui?.exportDesignPrototype !== 'function') {
    throw new Error(options.failedMessage)
  }
  const result = await window.kunGui.exportDesignPrototype({
    workspaceRoot: options.workspaceRoot,
    path: first.path,
    format: options.format,
    filename: first.title,
    ...(options.boards.length > 1 ? { boards: options.boards } : {})
  })
  if (!result.ok && !result.canceled) {
    if (result.code === '3d_pdf_unsupported' && options.modelPdfMessage) throw new Error(options.modelPdfMessage)
    throw new Error(result.message || options.failedMessage)
  }
}

export function useCanvasViewportExports(options: {
  svgRef: RefObject<SVGSVGElement | null>
  containerRef: RefObject<HTMLDivElement | null>
  workspaceRoot: string
  boards: ExportBoards
}): {
  exportCanvas: (format: CanvasExportFormat) => Promise<void>
  exportPrototype: (format: DesignExportFormat) => Promise<void>
} {
  const { t } = useTranslation('common')
  const exportCanvas = useCallback(async (format: CanvasExportFormat): Promise<void> => {
    const sourceSvg = options.svgRef.current
    if (!sourceSvg) throw new Error(t('canvasExportUnavailable'))
    await exportCanvasFromSvg({
      sourceSvg,
      document: useCanvasShapeStore.getState().document,
      format,
      workspaceRoot: options.workspaceRoot,
      filename: 'kun-whiteboard',
      backgroundColor: options.containerRef.current
        ? getComputedStyle(options.containerRef.current).backgroundColor
        : '#ffffff'
    })
  }, [options.containerRef, options.svgRef, options.workspaceRoot, t])
  const exportPrototype = useCallback(async (format: DesignExportFormat): Promise<void> => {
    await exportDesignBoards({
      boards: options.boards,
      workspaceRoot: options.workspaceRoot,
      format,
      unavailableMessage: t('designPrototypePlayUnavailable'),
      failedMessage: t('designExportFailed'),
      modelPdfMessage: t('designModelPdfUnsupported')
    })
  }, [options.boards, options.workspaceRoot, t])
  return { exportCanvas, exportPrototype }
}
