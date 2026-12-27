export type OrcaExecution = 'data' | 'declarative' | 'sandboxed-ui' | 'trusted-worker'
export type OrcaTier = 'official' | 'community' | 'local'

// Keep diagnostics structured until the workbench or protected dialog chooses its language.
export type OrcaIssue = string | { zh: string; en: string }

export type OrcaListing = {
  id: string
  tier: OrcaTier
  name: string
  version: string
  description: string
  execution: OrcaExecution
  kinds: string[]
  minimumOrca?: string
  capabilities?: string[]
  license?: string
  issues: OrcaIssue[]
  blocked: boolean
}

export type OrcaAction = { id: string; title: string }
export type OrcaInstalled = OrcaListing & {
  canRollback?: boolean
  updateVersion?: string
  grants?: string[]
  enabled: boolean
  panels: OrcaAction[]
  commands: OrcaAction[]
  capabilities: string[]
  error?: string
}

export type OrcaContext = { root: string; agent: string; running: boolean }
export type OrcaUpdate = {
  theme: import('./orca-theme').OrcaTheme
  status: { id: string; text: string; command?: string }[]
}
export type OrcaRequest =
  | { op: 'list' | 'catalog' | 'import' | 'importOrca' }
  | { op: 'grants'; id: string; grants: string[] }
  | { op: 'context'; context: OrcaContext }
  | { op: 'install' | 'enable' | 'update' | 'rollback' | 'disable' | 'uninstall'; id: string }
  | { op: 'panel' | 'command'; id: string; action: string }

export type OrcaImportItem =
  | { id: string; status: 'existing' | 'imported' }
  | { id: string; status: 'failed' | 'incompatible'; reason: string }

export type OrcaResult = {
  importItems?: OrcaImportItem[]
  installed: OrcaInstalled[]
  importSummary?: { imported: number; existing: number; failed: number }
  action?: string
  update?: OrcaUpdate
  catalog?: OrcaListing[]
  warnings?: string[]
  cancelled?: boolean
}
