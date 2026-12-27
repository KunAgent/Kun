import { useEffect, useMemo, useState } from 'react'
import { KUN_DEFAULT_AGENT_ID, type Room, type WorkbenchLinkEntry } from '@shared/rooms-api'
import { roomPath } from './rooms-client'
import { subscribeRoomEvents } from './useRoomEvents'
import { useRoomResource } from './useRoomResource'
import { handoffGroup } from './workbench-handoffs'

export type ProjectLink = Pick<WorkbenchLinkEntry, 'id' | 'status' | 'revision' | 'messageId' | 'acceptedAt' | 'snoozedUntil' | 'updatedAt'> & {
  title: string; workspace?: string; note?: string
}
export type ProjectGroup = {
  roomId: string; name: string; revision: number; priority?: 1 | 2 | 3; paused?: boolean; direct: number; links: ProjectLink[]
}
export type ProjectSelection = { roomId: string; linkId?: string }
export type ProjectFilter = 'all' | 'needs' | 'running' | 'planned' | 'results'

export function projectSurface(route: string, codeEntry: boolean, room: Room | null, external: boolean) {
  if (route !== 'agent-chat' || codeEntry || external || room?.conversationKind !== 'user_agent' || room.archivedAt || room.deletedAt) return
  if (room.project) return 'lead'
  if (room.members[0]?.participantAgentId === KUN_DEFAULT_AGENT_ID) return 'kun'
}

export function projectCreationGoal(text: string) {
  const match = text.trim().match(/^(?:(?:请)?帮我|请)?(?:创建|新建)(?:一个|个)?项目(?:对话)?[：:\s，,]+([\s\S]+)$|^(?:please )?(?:create|start) (?:a )?(?:new )?project[：:\s]+([\s\S]+)$/i)
  return (match?.[1] || match?.[2])?.trim()
}

export function projectRows(groups: ProjectGroup[], now: number) {
  const counts = { all: 0, needs: 0, running: 0, planned: 0, results: 0 }
  const sections = groups.map(group => {
    const rows: Array<{ link?: ProjectLink; category: Exclude<ProjectFilter, 'all'> }> = []
    if (group.direct) {
      rows.push({ category: 'needs' })
      counts.needs += group.direct
      counts.all += group.direct
    }
    for (const link of group.links) {
      const category = link.status === 'completed' ? 'results' : link.status === 'failed' ? 'needs' : handoffGroup(link, now)
      if (!category) continue
      counts[category]++
      counts.all++
      rows.push({ link, category })
    }
    const order = { needs: 0, running: 1, planned: 2, results: 3 }
    rows.sort((a, b) => order[a.category] - order[b.category])
    return { group, rows }
  })
  return { counts, sections }
}

export const projectPath = (id: string) => `${roomPath(id)}/project-inbox`

/** An empty path subscribes to nothing: Code shares the transcript, not this projection. */
export function useProjectInbox(sourceId?: string, portfolio = false) {
  const { data, error, refresh } = useRoomResource<{ groups: ProjectGroup[] }>(sourceId ?? '', sourceId ? projectPath(sourceId) : null)
  const [now, setNow] = useState(Date.now)
  const groups = !error && sourceId && data?.groups[0]?.roomId === sourceId ? data.groups : undefined
  const summary = useMemo(() => projectRows(groups ?? [], now), [groups, now])
  useEffect(() => {
    if (!groups) return
    const time = Date.now()
    setNow(time)
    let due = Infinity
    for (const group of groups) for (const link of group.links) {
      const at = Date.parse(link.snoozedUntil ?? '')
      if (at > time && at < due) due = at
    }
    if (Number.isFinite(due)) {
      const timer = setTimeout(() => setNow(Date.now()), Math.min(due - time + 50, 2147483647))
      return () => clearTimeout(timer)
    }
  }, [groups])
  useEffect(() => {
    if (!sourceId || !portfolio) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const off = subscribeRoomEvents(event => {
      if (event.roomId === sourceId || timer) return
      if (!/^(room\.|agent\.)/.test(event.kind) && (!groups?.some(g => g.roomId === event.roomId) ||
        !/^(workbench\.|request\.|room_run\.|approval\.|user_input\.)/.test(event.kind))) return
      timer = setTimeout(() => { timer = undefined; void refresh() }, 160)
    })
    return () => { off(); clearTimeout(timer) }
  }, [sourceId, portfolio, groups, refresh])
  return { ...summary, groups, error: sourceId ? error : '', refresh }
}
export type ProjectInbox = ReturnType<typeof useProjectInbox>
