export const DESIGN_MODEL_MAX_BYTES = 64 * 1024 * 1024

export type DesignModelExportPayload = { filename: string; bytes: ArrayBuffer }
export type DesignModelExportResult =
  | { ok: true; path: string }
  | { ok: false; canceled?: boolean; message?: string }

export type DesignModelPickResult =
  | { ok: true; path: string; name: string; importToken: string }
  | { ok: true; name: string; sculta: string }
  | { ok: false; cancelled?: boolean; message: string }

export type DesignModelStagePayload = {
  workspaceRoot: string
  relativePath: string
  nextVersion: number
  title: string
} & ({ bytes: ArrayBuffer; sculta?: never } | { sculta: string; bytes?: never })
export type DesignModelStageResult =
  | { ok: true; version: number; importToken: string }
  | { ok: false; message: string }

export type DesignModelImportFinish = { importToken: string; committed: boolean }

export const DESIGN_MODEL_BOARD_PATTERN = /^\.kun-design\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\/v\d+\.html$/

export type DesignModelReadResult =
  | { ok: true; bytes: ArrayBuffer }
  | { ok: false; message: string }

export const DESIGN_MODEL_PATH_PATTERN = /^\.kun\/design-models\/[0-9a-f]{32}\.(glb|gltf|obj|stl)$/
