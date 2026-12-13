import { expect, it } from 'vitest'
import { allowWorkflowTool } from './im-workflow-policy.js'
it.each(['list_workflows', 'run_workflow', 'mcp_gui_schedule_run_workflow'])('restricts %s for IM only', name => {
  expect(allowWorkflowTool(name, { clientSurface: 'im' })).toBe(false)
  expect(allowWorkflowTool(name, { clientSurface: 'gui' })).toBe(true)
})
