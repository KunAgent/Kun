import { useEffect, useState } from 'react'
import { pendingDesignFileOperation } from '../design-persistence-coordinator'

// File availability belongs to a workspace, not meta.json. Never persist a
// transient read failure as a decision or delete a revision from its history.
type Listener = (root: string, path: string, available: boolean) => void
const listeners = new Set<Listener>()

export async function boardFileAvailable(root: string, path: string): Promise<boolean> {
  if (!root || typeof window === 'undefined') return true
  let available = false
  try {
    await pendingDesignFileOperation(root, path)
    // Only probe existence. The edit path independently requires a complete,
    // untruncated source and checks the bytes again at admission.
    const read = await window.kunGui.readWorkspaceFile({ workspaceRoot: root, path, maxBytes: 512 })
    available = read.ok && (read.truncated || !!read.content.trim())
  } catch { /* Unreadable files cannot be relied on. */ }
  for (const notify of listeners) notify(root, path, available)
  return available
}

export async function unavailableBoardFiles(root: string, paths: Iterable<string>, cancelled?: () => boolean): Promise<Set<string>> {
  const queue = [...new Set(paths)]
  const missing = new Set<string>()
  let cursor = 0
  async function probe() {
    while (cursor < queue.length && !cancelled?.()) {
      const path = queue[cursor++]
      if (!await boardFileAvailable(root, path)) missing.add(path)
    }
  }
  await Promise.all(Array.from({ length: Math.min(queue.length, 4) }, probe))
  return missing
}

const empty = new Set<string>()

/** Limit background I/O to the currently open review surface. A click and a
 * prompt always check afresh, even if the last display check succeeded. */
export function useUnavailableBoardFiles(root: string, paths: string[]): ReadonlySet<string> {
  const key = JSON.stringify([root, [...new Set(paths)].sort()])
  const [state, setState] = useState({ root, missing: empty })
  useEffect(() => {
    const [, list]: [string, string[]] = JSON.parse(key)
    if (!root || !list.length) return
    const watched = new Set(list)
    let generation = 0
    const refresh = () => {
      const id = ++generation
      void unavailableBoardFiles(root, list, () => id !== generation)
    }
    const notify: Listener = (workspace, path, available) => {
      if (root !== workspace || !watched.has(path)) return
      setState(old => {
        const previous = old.root === root ? old.missing : empty
        if (previous.has(path) !== available) return old
        const missing = new Set(previous)
        if (available) missing.delete(path)
        else missing.add(path)
        return { root, missing }
      })
    }
    listeners.add(notify)
    refresh()
    window.addEventListener('focus', refresh)
    return () => {
      generation++
      listeners.delete(notify)
      window.removeEventListener('focus', refresh)
    }
  }, [root, key])
  return state.root === root ? state.missing : empty
}
