// Commands are displayed and prefilled, never executed. Only the active native
// Pi binding can supply a file instead of an ID, never a transcript or ACP row.
const prefixes = new Map([
  ['cursor-cli', 'agent --resume'], ['opencode', 'opencode --session'],
  ['gemini-cli', 'gemini --resume'], ['qwen-code', 'qwen --resume'],
  ['copilot', 'copilot --resume='], ['pi', 'pi --session'], ['omp', 'omp --session']
])

export function resumeCommand(harnessId: string, sessionId: string, fork = false, nativeBinding = false): string | null {
  if (nativeBinding && harnessId === 'pi' && !fork && sessionId.length <= 2048 &&
      /^(?:\/(?!\/)|[A-Za-z]:[\\/])[\p{L}\p{N}_ .\\/-]+\.jsonl$/u.test(sessionId) &&
      !sessionId.split(/[\\/]/).includes('..')) {
    return `pi --session "${sessionId}"`
  }
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,191}$/.test(sessionId)) return null
  if (fork) {
    if ((harnessId === 'codex' || harnessId === 'claude-code') &&
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sessionId)) return null
    if (harnessId === 'codex') return `codex fork ${sessionId}`
    if (harnessId === 'claude-code') return `claude --resume ${sessionId} --fork-session`
    if (harnessId === 'opencode') return `opencode --session ${sessionId} --fork`
    return null
  }
  const prefix = prefixes.get(harnessId)
  return prefix ? `${prefix}${prefix.endsWith('=') ? '' : ' '}${sessionId}` : null
}
