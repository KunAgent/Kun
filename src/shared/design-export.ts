export const DESIGN_EXPORT_FORMATS = ['html', 'pdf'] as const
export type DesignExportFormat = (typeof DESIGN_EXPORT_FORMATS)[number]

export const DESIGN_EXPORT_MAX_BOARDS = 100
export const DESIGN_EXPORT_MAX_DIMENSION = 16_384

export type DesignExportBoard = {
  path: string
  title: string
  /** Actual board dimensions in pixels, independent of canvas zoom. */
  width?: number
  height?: number
}

export type DesignExportPayload = {
  /** Workspace-relative HTML path of the first board. */
  path: string
  /** Ordered selection, including the first board. Omit for legacy single-file export. */
  boards?: DesignExportBoard[]
  workspaceRoot?: string
  format: DesignExportFormat
  /** Suggested base filename for the save dialog (e.g. the artifact title). */
  filename?: string
}

export type DesignExportResult =
  | { ok: true; path: string; format: DesignExportFormat; exportedAt: string }
  | { ok: false; canceled?: boolean; message?: string; code?: '3d_pdf_unsupported' }
