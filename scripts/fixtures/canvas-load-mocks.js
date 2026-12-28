/* global BENCH_PREFILL */
import { defaultTerminalSettings } from '@shared/app-settings-terminal'
export const sinks = new Map()
export let reads = 0
const blocks = Array.from({ length: 100 }, (_, n) => ({ id: String(n), kind: n % 5 ? 'assistant' : 'user', text: `${n} · Checking modules and dependencies. 正在验证模块兼容性和回归测试。`.repeat(3) }))
const provider = {
  async getThreadDetail(id) {
    reads++
    return { latestSeq: reads, activeTurn: { id }, latestTurnId: id, blocks: structuredClone(blocks), liveProjection: { assistant: { text: `Updated ${reads} · ${id}` } } }
  },
  subscribeThreadEvents(id, seq, sink, signal) {
    sinks.set(id, sink)
    signal.addEventListener('abort', () => sinks.delete(id), { once: true })
  }
}
export const getProvider = () => provider
export const useChatStore = select => select({ runtimeConnection: 'ready' })
export const canvasThread = async (workspace, id) => ({ id, title: id, workspace, model: 'simulated' })
export const useTranslation = () => ({ i18n: { language: 'zh' }, t: key => key })
export default useTranslation()
export const canvasMode = () => 'agent'
export const useInspector = () => ({ visible: false })
export const WorkbenchSurfaceErrorBoundary = ({ children }) => children
function noop() { return null }
export { noop as CanvasTeam, noop as CanvasInspector, noop as CanvasToolRail, noop as CanvasFile, noop as RailReopenButton, noop as createCanvasThread, noop as listCanvasThreads, noop as runCanvasCommand, noop as unavailable }

// The xterm instance, fit, resize and session lifecycle are real; no PTY is spawned.
export const currentTerminalSettings = defaultTerminalSettings
export const terminals = new Set()
export let started = 0
const listeners = new Set()
export const terminalBackend = () => ({
  async create({ sessionId, rows }) {
    started++
    terminals.add(sessionId)
    if (BENCH_PREFILL) {
      // An OSC title change is delivered after xterm parses all preceding lines.
      const lines = defaultTerminalSettings().behavior.scrollback + rows
      const data = 'build · modules checked\r\n'.repeat(lines) + '\x1b]2;scrollback-ready\x07'
      for (const fn of listeners) fn({ sessionId, data })
    }
    return { ok: true }
  },
  async dispose(id) { terminals.delete(id) },
  async write() { return true },
  async resize() { return true },
  onData(fn) { listeners.add(fn); return () => listeners.delete(fn) },
  onExit() { return noop }
})
export function tick(n) {
  for (const sessionId of terminals) {
    for (const fn of listeners) fn({ sessionId, data: `\x1b[32mbuild\x1b[0m #${n} · modules checked\r\n` })
  }
}
