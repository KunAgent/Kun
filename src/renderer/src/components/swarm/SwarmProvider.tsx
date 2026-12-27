import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useStore } from 'zustand'
import type { NormalizedThread } from '../../agent/types'
import { BUILTIN_RIGHT_PANEL_IDS } from '../../extensions/contribution-ids'
import { useGraphStore } from '../../graph/graph-store'
import type { SwarmDetail } from '../../graph/graph-store-types'
import { useChatStore } from '../../store/chat-store'
import { createSwarmMonitor } from './swarm-monitor'
import { describeSwarm, type SwarmTree } from './swarm-tree'

type Open = (parentId: string, tree: SwarmTree, nodeId?: string, detail?: SwarmDetail) => void
const empty = createSwarmMonitor().store
const Context = createContext<{ store: typeof empty; open: Open; visible: boolean }>({ store: empty, open: () => {}, visible: false })

export function useSidebarSwarm(parentId: string): SwarmTree | undefined {
  const { store } = useContext(Context)
  const source = useStore(store, map => map.get(parentId))
  const { t } = useTranslation('common')
  return useMemo(() => source && describeSwarm(source, t), [source, t])
}

export function useSwarmNavigation() {
  return useContext(Context)
}

/** Mounted above both Code sidebars; opening a node never navigates into a child transcript. */
export function SwarmProvider({ enabled, threads, inChat, graphVisible, openThread, openTab, children }: {
  enabled: boolean
  threads: readonly NormalizedThread[]
  inChat: boolean
  graphVisible: boolean
  openThread: (threadId: string) => Promise<void>
  openTab: (id: typeof BUILTIN_RIGHT_PANEL_IDS.graph) => void
  children: ReactNode
}) {
  const [monitor] = useState(createSwarmMonitor)
  const request = useRef({ serial: 0 })
  const hasThreads = threads.length > 0
  useEffect(() => {
    monitor.list(threads.filter(thread => !thread.archived && thread.relation !== 'side').map(thread => thread.id))
  }, [monitor, threads])
  useEffect(() => {
    if (!enabled || !hasThreads) return
    const stop = monitor.start()
    const pending = request.current
    return () => { pending.serial++; stop() }
  }, [enabled, hasThreads, monitor])
  const open = useCallback<Open>(async (parentId, tree, nodeId, detail) => {
    const token = ++request.current.serial
    if (!inChat || useChatStore.getState().activeThreadId !== parentId) {
      try { await openThread(parentId) } catch { return }
    }
    if (request.current.serial !== token || useChatStore.getState().activeThreadId !== parentId) return
    const source = monitor.store.getState().get(parentId)
    if (!source) return
    const graph = useGraphStore.getState()
    if ('run' in source) {
      if (source.run.threadId !== parentId || source.run.id !== tree.id || (nodeId && !source.run.nodes[nodeId])) return
      graph.bindGraphThread(parentId)
      // Paint the same snapshot as the sidebar during the first HTTP reconcile.
      const bound = useGraphStore.getState()
      if (!bound.runs.some(run => run.id === tree.id)) {
        useGraphStore.setState({ runs: [source.run, ...bound.runs], childRuns: { ...source.childRuns, ...bound.childRuns } })
      }
      graph.selectRun(tree.id)
      graph.selectNode(nodeId ?? null, detail)
    } else {
      if (source.draft.draft.threadId !== parentId || source.draft.draft.reservedRunId !== tree.id) return
      graph.bindGraphThread(parentId)
      graph.selectRun(null)
    }
    openTab(BUILTIN_RIGHT_PANEL_IDS.graph)
  }, [openThread, openTab, inChat, monitor])
  const value = useMemo(() => ({ store: enabled ? monitor.store : empty, open, visible: graphVisible }),
    [enabled, monitor, open, graphVisible])
  return <Context.Provider value={value}>{children}</Context.Provider>
}
