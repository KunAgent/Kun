export * from '../../kun/src/shared/design-sculta'

import type { ScultaFormat } from '../../kun/src/shared/design-sculta'
export type ScultaRevision = { workspaceRoot: string; relativePath: string }
export type ScultaExportRequest = { source: string; filename: string; format: ScultaFormat; revision?: ScultaRevision }
export type ScultaInstallResult = { ok: true } | { ok: false; canceled?: boolean; message?: string }

// Only the main process knows the association between a receipt and the file
// the user saved. Neither an application path nor a model path crosses back in.
export type ScultaExportResult =
  | { ok: true; path: string; printToken?: string }
  | { ok: false; canceled?: boolean; message?: string }
export type ScultaPrintRequest = { printToken: string; action: 'open' | 'choose' | 'reveal' }
export type ScultaPrintStatus = 'requested' | 'revealed' | 'missing' | 'canceled' | 'changed' | 'failed'
