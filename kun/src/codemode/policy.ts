import type { ModelToolSpec } from '../ports/model-client.js'
import type { ToolHostContext } from '../ports/tool-host.js'
import type { ToolStormBreaker } from '../loop/tool-storm-breaker.js'
import { names, type Method } from './runtime.js'

export type Grant = { methods: readonly Method[]; remaining: number; breaker: Pick<ToolStormBreaker, 'inspect' | 'recordResult'> }
export function eligible(c: ToolHostContext): boolean {
  return c.clientSurface === 'gui' && c.threadMode === 'agent' && c.agentSurface === 'code' &&
    (!c.harnessId || c.harnessId === 'kun') && c.workspaceMode !== 'ade' && c.orchestration !== 'graph' &&
    !c.executionUnitKind && !c.fastContext && !c.guiPlan && !c.guiDesignMode && !c.messageSource &&
    !c.roomAgent && !c.roomStepKind && !c.imContext && !c.subagentResume && !c.canvasBrowserRequestId &&
    !c.attachmentAliases?.length && c.allowedReadPaths === undefined &&
    ['auto', 'on-request', 'suggest'].includes(c.approvalPolicy)
}
export function available(...catalogs: (readonly ModelToolSpec[])[]): Method[] {
  function allowed(name: string, id: string) {
    return catalogs.every(tools => tools.some(t => t.name === name && t.providerId === id &&
      t.providerKind === 'built-in' && (t.toolKind ?? 'tool_call') === 'tool_call' && t.sideEffect === 'read-only'))
  }
  return allowed('code_mode', 'code-mode') ? names.filter(name => allowed(name, 'builtin')) : []
}
const descriptions = {
  read: 'read({path})→{content} (small UTF-8)',
  glob: 'glob({path,pattern,limit?})→{matches:[{relative_path}]} * ? **',
  grep: 'grep({path,pattern,glob?,ignoreCase?,limit?})→{matches:[{relative_path,line,text}]} literal',
  ls: 'ls({path,limit?})→{entries:[{name,kind,relative_path}]}'
}
export function presentCodeMode(tools: ModelToolSpec[], live: readonly ModelToolSpec[], enabled: boolean) {
  if (!tools.some(t => t.name === 'code_mode')) return tools
  const methods = enabled ? available(tools, live) : []
  if (!methods.length) return tools.filter(t => t.name !== 'code_mode')
  return tools.map(t => t.name === 'code_mode' ? { ...t,
    description: `${t.description} ${methods.map(m => 'await kun.' + descriptions[m]).join('; ')}.` } : t)
}
