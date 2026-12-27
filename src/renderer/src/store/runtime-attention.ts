import { create } from 'zustand'
import type { AttentionSnapshot } from '../../../../kun/src/contracts/quota-coordination'
import { attentionChanged, coordination } from '../agent/quota-coordination'

export const useRuntimeAttention = create<{ snapshot?: AttentionSnapshot }>(() => ({}))

/** One desktop subscription supplies both the dock badge and the sidebar. Never probes credentials. */
export function watchRuntimeAttention() {
  let disposed = false, pending = false, repeat = false
  let previous = ''
  const sync = async () => {
    if (disposed) return
    if (pending) { repeat = true; return }
    pending = true
    try {
      const snapshot = await coordination.attention()
      const value = JSON.stringify(snapshot)
      if (!disposed && value !== previous) {
        previous = value
        useRuntimeAttention.setState({ snapshot })
      }
    } catch {
      // Do not show an earlier runtime's actions when the current runtime cannot verify them.
      if (!disposed && previous) {
        previous = ''
        useRuntimeAttention.setState({ snapshot: undefined })
      }
    } finally {
      pending = false
      if (repeat) { repeat = false; void sync() }
    }
  }
  const poll = window.setInterval(() => { if (!document.hidden) void sync() }, 15_000)
  window.addEventListener('focus', sync)
  window.addEventListener(attentionChanged, sync)
  void sync()
  return () => {
    disposed = true
    window.clearInterval(poll)
    window.removeEventListener('focus', sync)
    window.removeEventListener(attentionChanged, sync)
    useRuntimeAttention.setState({ snapshot: undefined })
  }
}
