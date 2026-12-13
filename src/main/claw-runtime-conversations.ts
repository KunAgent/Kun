import { randomUUID } from 'node:crypto'
import type {
  AppSettingsV1,
  ClawImConversationV1
} from '../shared/app-settings'
import {
  asString,
  isRunningStatus,
  runtimeErrorMessage,
  type ThreadDetailJson,
  type ThreadRecordJson
} from './claw-runtime-helpers'
import {
  bindClawConversationToThread,
  clearClawThreadBinding,
  type ClawAccess,
  recheckClawAccess,
  setClawConversationModelSelection
} from './claw-conversation-registry'
import {
  parseGoalResponse,
  parseMcpResponse,
  parseSkillsResponse,
  parseThreadUsageResponse,
  imThreadTimestamp,
  type ImGoalSummary,
  type ImMcpServerSummary,
  type ImSkillSummary,
  type ImThreadUsageSummary
} from './claw-im-command-support'
import { currentImModelResolution } from './claw-im-model-support'
import { ClawRuntimePrompt } from './claw-runtime-prompt'

export abstract class ClawRuntimeConversations extends ClawRuntimePrompt {
  protected async resetIncomingImThread(access: ClawAccess): Promise<void> {
    const currentSettings = await this.deps.store.load()
    const { channel: currentChannel, conversation: currentConversation, session } =
      recheckClawAccess(currentSettings, access, '')
    if (!currentConversation) return
    const now = new Date().toISOString()
    await this.deps.store.patch({
      claw: {
        channels: currentSettings.claw.channels.map((item) => {
          if (item.id !== currentChannel.id) return item
          return clearClawThreadBinding({
            channel: item,
            conversation: currentConversation,
            remoteSession: session,
            now
          })
        })
      }
    })
  }

  protected async setIncomingImProvider(access: ClawAccess, providerId: string, model: string): Promise<void> {
    const currentSettings = await this.deps.store.load()
    const { channel, conversation: currentConversation, session: remoteSession } = recheckClawAccess(currentSettings, access)
    const now = new Date().toISOString()
    await this.deps.store.patch({
      claw: {
        channels: currentSettings.claw.channels.map((item) => {
          if (item.id !== channel.id) return item
          return setClawConversationModelSelection({
            channel: item,
            conversation: currentConversation,
            remoteSession,
            providerId,
            model,
            workspaceRoot: remoteSession
              ? this.resolveConversationWorkspaceRoot(currentSettings, item, remoteSession)
              : '',
            now,
            createId: randomUUID
          })
        })
      }
    })
  }

  protected async listIncomingImThreads(
    settings: AppSettingsV1,
    access: ClawAccess,
    target?: string
  ): Promise<ThreadRecordJson[]> {
    const ids = target ? (access.threads.has(target) ? [target] : []) : [...access.threads.keys()]
    const threads: ThreadRecordJson[] = []
    for (const id of ids) {
      recheckClawAccess(await this.deps.store.load(), access, id)
      const detail = await this.getIncomingImThreadDetail(settings, id)
      const record = detail.thread ?? detail
      if (record.id !== id) throw new Error('Cannot verify conversation identity.')
      threads.push(record as ThreadRecordJson)
    }
    const latest = await this.deps.store.load()
    for (const id of ids) recheckClawAccess(latest, access, id)
    return threads.sort((a, b) => imThreadTimestamp(b) - imThreadTimestamp(a))
      .slice(0, settings.claw.im.recentThreadListLimit)
  }

  protected async listIncomingImSkills(settings: AppSettingsV1): Promise<{ enabled: boolean; skills: ImSkillSummary[] }> {
    const response = await this.requestRuntime(
      settings,
      '/v1/skills',
      { method: 'GET' }
    )
    if (!response.ok) {
      throw new Error(runtimeErrorMessage(response, 'Failed to list skills.'))
    }
    return parseSkillsResponse(response.body)
  }

  protected async listIncomingImMcpServers(settings: AppSettingsV1): Promise<ImMcpServerSummary[]> {
    const response = await this.requestRuntime(
      settings,
      '/v1/runtime/tools',
      { method: 'GET' }
    )
    if (!response.ok) {
      throw new Error(runtimeErrorMessage(response, 'Failed to list MCP servers.'))
    }
    return parseMcpResponse(response.body)
  }

  protected async getIncomingImGoal(settings: AppSettingsV1, threadId: string): Promise<ImGoalSummary | null> {
    const response = await this.requestRuntime(
      settings,
      `/v1/threads/${encodeURIComponent(threadId)}/goal`,
      { method: 'GET' }
    )
    if (!response.ok) {
      throw new Error(runtimeErrorMessage(response, 'Failed to read goal.'))
    }
    return parseGoalResponse(response.body)
  }

  protected async setIncomingImGoal(
    settings: AppSettingsV1,
    threadId: string,
    objective: string
  ): Promise<ImGoalSummary | null> {
    const response = await this.requestRuntime(
      settings,
      `/v1/threads/${encodeURIComponent(threadId)}/goal`,
      {
        method: 'POST',
        body: JSON.stringify({ objective })
      }
    )
    if (!response.ok) {
      throw new Error(runtimeErrorMessage(response, 'Failed to set goal.'))
    }
    return parseGoalResponse(response.body)
  }

  protected async getIncomingImThreadDetail(settings: AppSettingsV1, threadId: string): Promise<ThreadDetailJson> {
    const response = await this.requestRuntime(
      settings,
      `/v1/threads/${encodeURIComponent(threadId)}`,
      { method: 'GET' }
    )
    if (!response.ok) {
      throw new Error(runtimeErrorMessage(response, 'Failed to read thread.'))
    }
    const detail = JSON.parse(response.body) as ThreadDetailJson
    if ((detail.thread?.id ?? detail.id) !== threadId) throw new Error('Cannot verify conversation identity.')
    return detail
  }

  protected async getIncomingImThreadUsage(settings: AppSettingsV1, threadId: string): Promise<ImThreadUsageSummary> {
    const response = await this.requestRuntime(
      settings,
      `/v1/usage?group_by=thread&thread_id=${encodeURIComponent(threadId)}`,
      { method: 'GET' }
    )
    if (!response.ok) {
      throw new Error(runtimeErrorMessage(response, 'Failed to read usage.'))
    }
    return parseThreadUsageResponse(response.body, threadId)
  }

  protected incomingImThreadWorkspace(
    detail: ThreadDetailJson,
    conversation: ClawImConversationV1 | undefined
  ): string {
    const record = detail as ThreadDetailJson & { workspace?: unknown }
    return asString(record.workspace) ||
      asString(record.thread?.workspace) ||
      conversation?.workspaceRoot.trim() ||
      ''
  }

  protected runningTurnId(detail: ThreadDetailJson): string {
    const turns = Array.isArray(detail.turns) ? detail.turns : []
    for (let index = turns.length - 1; index >= 0; index -= 1) {
      const turn = turns[index]
      if (turn.id.trim() && isRunningStatus(turn.status)) return turn.id.trim()
    }
    return ''
  }

  protected async stopIncomingImTurn(settings: AppSettingsV1, access: ClawAccess): Promise<string | null> {
    const threadId = access.current
    const detail = await this.getIncomingImThreadDetail(settings, threadId)
    const turnId = this.runningTurnId(detail)
    if (!turnId) return null
    recheckClawAccess(await this.deps.store.load(), access)
    const response = await this.requestRuntime(
      settings,
      `/v1/threads/${encodeURIComponent(threadId)}/turns/${encodeURIComponent(turnId)}/interrupt`,
      {
        method: 'POST',
        body: JSON.stringify({ discard: false })
      }
    )
    if (!response.ok) {
      throw new Error(runtimeErrorMessage(response, 'Failed to stop turn.'))
    }
    return turnId
  }

  protected async switchIncomingImThread(
    access: ClawAccess,
    threadId: string
  ): Promise<boolean> {
    if (!access?.threads?.has(threadId)) return false
    const currentSettings = await this.deps.store.load()
    const { channel: currentChannel, conversation: currentConversation, session, home } =
      recheckClawAccess(currentSettings, access, threadId)
    if (!currentConversation) return false
    const now = new Date().toISOString()
    const modelResolution = currentImModelResolution(currentSettings, currentChannel, currentConversation)
    await this.deps.store.patch({
      claw: {
        channels: currentSettings.claw.channels.map((item) => {
          if (item.id !== currentChannel.id) return item
          return bindClawConversationToThread({
            channel: item,
            conversation: currentConversation,
            remoteSession: session,
            threadId,
            homeThreadId: threadId === home ? undefined : home,
            workspaceRoot: currentConversation.workspaceRoot,
            providerId: modelResolution.provider.id,
            model: modelResolution.model,
            now,
            createId: randomUUID
          })
        })
      }
    })
    recheckClawAccess(await this.deps.store.load(), { ...access, current: threadId })
    this.deps.notifyChannelActivity?.({ channelId: currentChannel.id, threadId })
    return true
  }

}
