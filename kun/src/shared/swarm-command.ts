/** One-turn Code command. Never look for commands inside examples or attached file bodies. */
export const SWARM_PREFIX = '/swarm '

/** null: ordinary text; empty string: the command still needs an objective. */
export function parseSwarmCommand(input: string): string | null {
  const text = input.trim()
  return /^\/swarm(?:\s|$)/iu.test(text) ? text.slice(SWARM_PREFIX.length - 1).trim() : null
}

// The runtime persists the wrapped Code prompt as the Graph draft/plan goal.
export const CODE_MANAGED_INSTRUCTIONS_HEADING = '[Code managed instructions]'
export const CODE_CURRENT_USER_REQUEST_HEADING = '[Current user request]'
const REQUEST_BOUNDARY = `\n\n---\n${CODE_CURRENT_USER_REQUEST_HEADING}\n`

export function codeGoalRequest(goal: string): string {
  if (!goal.startsWith(`${CODE_MANAGED_INSTRUCTIONS_HEADING}\n\n`)) return goal.trim()
  const boundary = goal.indexOf(REQUEST_BOUNDARY)
  return boundary < 0 ? '' : goal.slice(boundary + REQUEST_BOUNDARY.length).trim()
}

export function isSwarmGoal(goal: string): boolean {
  return Boolean(parseSwarmCommand(codeGoalRequest(goal)))
}
