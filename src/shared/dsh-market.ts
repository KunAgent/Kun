export type DshRelease = {
  name: string
  version: string
  title: string
  description: string
  engine?: string
  source: { type: 'npm'; registry?: string } | { type: 'git'; url: string; commit: string; path?: string }
}
export type DshResource =
  | { kind: 'skill'; id: string; content: string; path: string }
  | { kind: 'mcp'; id: string; path: string; server: { command: 'npx'; args: string[] } | { url: string } }
export type DshReport = {
  origin: string
  integrity: string
  requirements: string[]
  dependencies: string[]
  plugins: string[]
  issues: string[]
  resources: DshResource[]
  baseline: string
}
export type DshRequest =
  | { op: 'search'; query: string; index?: string; offset: number; locale: 'zh' | 'en' }
  | { op: 'inspect'; release: DshRelease }
export type DshResult = { items: DshRelease[]; total: number; skipped: number } | { report: DshReport }
