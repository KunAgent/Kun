import { randomUUID } from 'node:crypto'
import type {
  AppSettingsV1,
  ClawGeneratedFileV1,
  ClawImChannelV1,
  ClawImConversationV1,
  ClawImProvider,
  ClawImRemoteSessionV1,
  ClawRunResult
} from '../shared/app-settings'
import { parseClawCommand } from '../shared/claw-commands'
import {
  latestGeneratedFiles,
  runtimeErrorMessage,
  type ThreadDetailJson
} from './claw-runtime-helpers'
import {
  bindClawConversationToThread,
  recheckClawAccess,
  resolveClawAccess
} from './claw-conversation-registry'
import { authorizeImGeneratedFiles } from './im-attachment-pipeline'
import type { ImIncomingRemoteSession as IncomingRemoteSession } from './telegram-inbound-coordinator'
import {
  imCurrentThreadText,
  imGoalAlreadyExistsText,
  imGoalChangedText,
  imGoalMissingObjectiveText,
  imGoalText,
  imMcpListText,
  imNoCurrentThreadText,
  imSkillListText,
  imStopNoRunningTurnText,
  imStopSucceededText,
  imThreadListText,
  imThreadSwitchNotFoundText,
  imThreadSwitchedText,
  imUsageText,
  imWorkspaceMissingText,
  imWorkspaceText,
  resolveImThreadSwitchTarget
} from './claw-im-command-support'
import {
  currentImModelResolution,
  errorMessage,
  imCommandHelpText,
  imKunErrorText,
  imKunSystemText,
  imModelChangedText,
  imModelCommandHint,
  imModelListText,
  imNewTopicText,
  resolveImModelByIndex,
  isChineseLocale
} from './claw-im-model-support'
import { ClawRuntimeConversations } from './claw-runtime-conversations'

export abstract class ClawRuntimeInbound extends ClawRuntimeConversations {
  protected async handleIncomingImCommand(
    settings: AppSettingsV1,
    input: {
      text: string
      channel?: ClawImChannelV1
      conversation?: ClawImConversationV1
      remoteSession?: Pick<ClawImRemoteSessionV1, 'chatId' | 'messageId' | 'threadId' | 'senderId' | 'senderName'>
    }
  ): Promise<string | null> {
    const command = parseClawCommand(input.text)
    if (!command) return null
    if (command.kind === 'help') return imCommandHelpText(settings)
    settings = await this.deps.store.load()
    const access = resolveClawAccess(settings, input.channel, input.remoteSession)
    if (!access || (access.current && !access.threads.has(access.current) && command.kind !== 'clear')) {
      return command.kind === 'switchThread'
        ? imThreadSwitchNotFoundText(settings, command.target)
        : imKunErrorText(settings, isChineseLocale(settings)
          ? '请在桌面检查私聊身份和会话授权。'
          : 'Check private chat identity and conversation permissions on the desktop.')
    }
    const { channel, conversation, current: currentThreadId } = access
    const checked = async (text: string): Promise<string> => {
      recheckClawAccess(await this.deps.store.load(), access)
      return text
    }
    if (command.kind === 'stop') {
      if (!currentThreadId) return imNoCurrentThreadText(settings)
      const stoppedTurnId = await this.stopIncomingImTurn(settings, access)
      return checked(stoppedTurnId
        ? imStopSucceededText(settings, stoppedTurnId)
        : imStopNoRunningTurnText(settings))
    }
    if (command.kind === 'showSkills') {
      const result = await this.listIncomingImSkills(settings)
      return imSkillListText(settings, result.enabled, result.skills)
    }
    if (command.kind === 'showMcp') {
      return imMcpListText(settings, await this.listIncomingImMcpServers(settings))
    }
    if (command.kind === 'showGoal') {
      if (!currentThreadId) return imNoCurrentThreadText(settings)
      return checked(imGoalText(settings, await this.getIncomingImGoal(settings, currentThreadId)))
    }
    if (command.kind === 'showWorkspace') {
      if (!currentThreadId) return imNoCurrentThreadText(settings)
      const detail = await this.getIncomingImThreadDetail(settings, currentThreadId)
      const workspace = this.incomingImThreadWorkspace(detail, conversation)
      return checked(workspace
        ? imWorkspaceText(settings, currentThreadId, workspace)
        : imWorkspaceMissingText(settings, currentThreadId))
    }
    if (command.kind === 'showUsage') {
      if (!currentThreadId) return imNoCurrentThreadText(settings)
      return checked(imUsageText(
        settings,
        currentThreadId,
        await this.getIncomingImThreadUsage(settings, currentThreadId),
        currentImModelResolution(settings, channel, conversation)
      ))
    }
    if (command.kind === 'invalidGoal') return imGoalMissingObjectiveText(settings)
    if (command.kind === 'setGoal') {
      if (!currentThreadId) return imNoCurrentThreadText(settings)
      const existingGoal = await this.getIncomingImGoal(settings, currentThreadId)
      recheckClawAccess(await this.deps.store.load(), access)
      if (existingGoal) return imGoalAlreadyExistsText(settings, existingGoal)
      return checked(imGoalChangedText(
        settings,
        await this.setIncomingImGoal(settings, currentThreadId, command.objective)
      ))
    }
    if (command.kind === 'showThreads') {
      const threads = await this.listIncomingImThreads(settings, access)
      return imThreadListText(settings, threads, currentThreadId)
    }
    if (command.kind === 'showCurrentThread') {
      if (!currentThreadId) return imCurrentThreadText(settings, undefined, currentThreadId)
      const threads = await this.listIncomingImThreads(settings, access, currentThreadId)
      return imCurrentThreadText(
        settings,
        threads.find((thread) => thread.id === currentThreadId),
        currentThreadId,
        false
      )
    }
    if (command.kind === 'switchThread') {
      const switchTarget = command.target.trim()
      const threads = await this.listIncomingImThreads(
        settings,
        access,
        /^\d+$/.test(switchTarget) ? undefined : switchTarget
      )
      const target = resolveImThreadSwitchTarget(threads, command.target)
      if (!target) return imThreadSwitchNotFoundText(settings, command.target)
      const switched = await this.switchIncomingImThread(access, target.id)
      if (!switched) {
        return imKunErrorText(settings, isChineseLocale(settings)
          ? '当前消息没有匹配到可保存切换状态的 IM 通道，无法切换会话。'
          : 'This message did not match an IM channel that can persist thread switching.')
      }
      return imThreadSwitchedText(settings, target, false)
    }
    if (command.kind === 'showModel') return imModelListText(settings, channel, conversation)
    if (command.kind === 'model') {
      const resolved = resolveImModelByIndex(settings, command.model)
      if (!resolved) return imModelCommandHint(settings, command.model)
      await this.setIncomingImProvider(access, resolved.provider.id, resolved.model)
      return imModelChangedText(settings, resolved.provider.id, resolved.model)
    }
    if (command.kind === 'clear') {
      await this.resetIncomingImThread(access)
      return imNewTopicText(settings)
    }
    return null
  }

  protected async handleIncomingImCommandSafely(
    settings: AppSettingsV1,
    input: {
      text: string
      channel?: ClawImChannelV1
      conversation?: ClawImConversationV1
      remoteSession?: Pick<ClawImRemoteSessionV1, 'chatId' | 'messageId' | 'threadId' | 'senderId' | 'senderName'>
    }
  ): Promise<string | null> {
    try {
      const reply = await this.handleIncomingImCommand(settings, input)
      return reply === null ? null : imKunSystemText(reply)
    } catch (error) {
      const message = errorMessage(error)
      this.deps.logError('claw-im-command', 'IM command failed', {
        command: input.text.trim().slice(0, 80),
        channelId: input.channel?.id,
        message
      })
      return imKunErrorText(settings, isChineseLocale(settings) ? '命令未完成，请在桌面检查权限。' : 'Command failed. Check permissions on the desktop.')
    }
  }

  protected async processIncomingImPrompt(
    settings: AppSettingsV1,
    input: {
      prompt: string
      sender: string
      provider: ClawImProvider
      channel?: ClawImChannelV1
      conversation?: ClawImConversationV1
      remoteSession?: Pick<ClawImRemoteSessionV1, 'chatId' | 'messageId' | 'threadId' | 'senderId' | 'senderName'>
      /**
       * When `false`, the turn is started (and the conversation
       * persisted) but `waitForAssistantResult` is skipped — the caller
       * is responsible for observing the turn's outcome (e.g. via
       * `runStreamingReply`). Defaults to `true` for the legacy
       * `processIncomingImPrompt` polling path.
       */
      waitForResult?: boolean
    }
  ): Promise<ClawRunResult> {
    const { prompt, provider, sender } = input
    settings = await this.deps.store.load()
    const access = resolveClawAccess(settings, input.channel, input.remoteSession)
    if (!access || access.channel.provider !== provider || (access.current && !access.threads.has(access.current))) {
      return { ok: false, message: 'Private chat identity or conversation access could not be verified.' }
    }
    const { channel, conversation, session: remoteSession, current: initialThreadId } = access
    const modelResolution = currentImModelResolution(settings, channel, conversation)
    const result = await this.runPrompt(settings, {
      prompt,
      title: `[Claw IM:${channel.label}] ${sender}`,
      workspaceRoot: this.resolveIncomingWorkspaceRoot(settings, channel, conversation, remoteSession),
      model: modelResolution.model,
      providerId: modelResolution.provider.id,
      mode: settings.claw.im.mode,
      waitForResult: input.waitForResult !== false,
      responseTimeoutMs: settings.claw.im.responseTimeoutMs,
      source: 'im',
      threadId: initialThreadId || undefined,
      channel,
      onTurnStarted: async ({ threadId }) => {
        const now = new Date().toISOString()
        // Patch from a fresh settings snapshot: the request-scoped
        // `settings` may be stale by now (e.g. the welcome marker was
        // persisted while this turn was starting).
        const latestSettings = await this.deps.store.load()
        const latest = recheckClawAccess(latestSettings, access)
        if (conversation?.homeThreadId !== undefined && threadId !== initialThreadId) {
          throw new Error('Granted conversation changed.')
        }
        await this.deps.store.patch({
          claw: {
            channels: latestSettings.claw.channels.map((item) => item.id !== channel.id ? item :
              bindClawConversationToThread({
                channel: item,
                conversation: latest.conversation,
                remoteSession,
                threadId,
                homeThreadId: latest.conversation?.homeThreadId,
                workspaceRoot: this.resolveIncomingWorkspaceRoot(settings, item, latest.conversation, remoteSession),
                providerId: modelResolution.provider.id,
                model: modelResolution.model,
                now,
                createId: randomUUID
              }))
          }
        })
        this.deps.notifyChannelActivity?.({ channelId: channel.id, threadId })
      }
    })
    if (conversation?.homeThreadId !== undefined) recheckClawAccess(await this.deps.store.load(), access)
    return result
  }
  protected async rememberImRemoteSession(
    settings: AppSettingsV1,
    channel: ClawImChannelV1,
    remoteSession: IncomingRemoteSession
  ): Promise<void> {
    settings = await this.deps.store.load()
    const access = resolveClawAccess(settings, channel, remoteSession)
    if (!access || (access.current && !access.threads.has(access.current))) return
    const nextRemoteSession = { ...remoteSession, updatedAt: new Date().toISOString() }
    const current = access.channel.remoteSession
    if (
      current?.chatId === nextRemoteSession.chatId &&
      current?.messageId === nextRemoteSession.messageId &&
      current?.threadId === nextRemoteSession.threadId &&
      current?.senderId === nextRemoteSession.senderId &&
      current?.senderName === nextRemoteSession.senderName
    ) {
      return
    }
    await this.deps.store.patch({
      claw: {
        channels: settings.claw.channels.map((item) =>
          item.id === channel.id
            ? {
                ...item,
                remoteSession: nextRemoteSession,
                updatedAt: nextRemoteSession.updatedAt
              }
            : item
        )
      }
    })
  }
  protected async resolveImGeneratedFiles(
    files: readonly ClawGeneratedFileV1[],
    workspaceRoot: string,
    context: Record<string, unknown>
  ): Promise<ClawGeneratedFileV1[]> {
    return authorizeImGeneratedFiles({
      files,
      workspaceRoot,
      context,
      logError: this.deps.logError
    })
  }

  protected async recentGeneratedFilesForThread(
    settings: AppSettingsV1,
    threadId: string,
    workspaceRoot: string,
    context: Record<string, unknown>,
    turnId?: string
  ): Promise<ClawGeneratedFileV1[]> {
    const targetThreadId = threadId.trim()
    if (!targetThreadId) return []
    try {
      const detailRes = await this.requestRuntime(
        settings,
        `/v1/threads/${encodeURIComponent(targetThreadId)}`,
        { method: 'GET' }
      )
      if (!detailRes.ok) {
        this.deps.logError('claw-feishu', 'Failed to read recent generated files from Kun thread', {
          ...context,
          threadId: targetThreadId,
          message: runtimeErrorMessage(detailRes, 'Failed to read thread result.')
        })
        return []
      }
      return latestGeneratedFiles(JSON.parse(detailRes.body) as ThreadDetailJson, {
        workspaceRoot,
        ...(turnId ? { turnId } : {}),
        maxFiles: 3
      })
    } catch (error) {
      this.deps.logError('claw-feishu', 'Failed to inspect Kun thread for recent generated files', {
        ...context,
        threadId: targetThreadId,
        message: errorMessage(error)
      })
      return []
    }
  }

  protected findImChannelForThread(
    settings: AppSettingsV1,
    threadId: string
  ): { channel: ClawImChannelV1; conversation?: ClawImConversationV1 } | null {
    const targetThreadId = threadId.trim()
    if (!targetThreadId) return null
    for (const channel of settings.claw.channels) {
      if (!channel.enabled) continue
      for (const conversation of channel.conversations) {
        if (conversation.localThreadId !== targetThreadId) continue
        const access = resolveClawAccess(settings, channel, {
          ...conversation, threadId: conversation.remoteThreadId, messageId: conversation.latestMessageId
        })
        if (access?.threads.has(targetThreadId)) return { channel, conversation }
      }
    }
    return null
  }

}
