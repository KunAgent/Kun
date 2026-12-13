import type { ToolHostContext } from '../../ports/tool-host.js'

export function allowWorkflowTool(name: string, context: Pick<ToolHostContext, 'clientSurface' | 'imContext'>): boolean {
  return (context.clientSurface !== 'im' && !context.imContext) || !/(?:^|[._:-])(?:list_workflows|run_workflow)$/i.test(name)
}
