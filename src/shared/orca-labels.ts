import type { OrcaExecution, OrcaIssue, OrcaTier } from './orca'

type Copy = (zh: string, en: string) => string

export function source(tier: OrcaTier, copy: Copy): string {
  return { official: copy('官方', 'Official'), community: copy('社区', 'Community'), local: copy('本地', 'Local') }[
    tier
  ]
}

export function executionLabel(mode: OrcaExecution, copy: Copy): string {
  return {
    data: copy('数据', 'Data'),
    declarative: copy('声明式', 'Declarative'),
    'sandboxed-ui': copy('沙箱界面', 'Sandboxed UI'),
    'trusted-worker': copy('高风险 Worker', 'High-risk Worker')
  }[mode]
}

const permissionNames = new Map<string, [string, string]>([
  ['workspace:read', ['读取工作区信息', 'Read workspace information']],
  ['agent:read', ['读取会话状态', 'Read session status']],
  ['storage:own', ['读写插件数据', 'Read and write plugin data']],
  ['settings:own', ['读写插件设置', 'Read and write plugin settings']],
  ['notifications:show', ['显示通知', 'Show notifications']]
])

/** Human-readable meaning plus the precise identifier users grant or audit. */
export function permissionLabel(cap: string, copy: Copy): string {
  const name = permissionName(cap, copy)
  return name ? `${name} · ${cap}` : cap
}

export function permissionName(cap: string, copy: Copy): string {
  const name = permissionNames.get(cap)
  return name ? copy(...name) : ''
}

export function issueLabel(issue: OrcaIssue, copy: Copy): string {
  return typeof issue === 'string' ? issue : copy(issue.zh, issue.en)
}

// Non-UI diagnostics (including failed imports) have no locale at validation time.
export function issueSummary(issues: OrcaIssue[]): string {
  return issues.map((issue) => issueLabel(issue, (zh, en) => `${en} / ${zh}`)).join('; ')
}
