import type {
  ClawImChannelV1,
  ClawImConversationV1,
  ClawImRemoteSessionV1
} from '../shared/app-settings'
import { clawGrantMatches, type AppSettingsV1 } from '../shared/app-settings'
import { parseAllowedChatIds } from './telegram-runtime-support'

export type ClawConversationSession = Pick<
  ClawImRemoteSessionV1,
  'chatId' | 'messageId' | 'threadId' | 'senderId' | 'senderName'
>

export function findClawConversation(
  channel: ClawImChannelV1,
  session: Pick<ClawConversationSession, 'chatId' | 'threadId' | 'senderId'>
): ClawImConversationV1 | undefined {
  if (!session.chatId?.trim() || !session.senderId?.trim()) return undefined
  return channel.conversations.find((conversation) => conversation.chatId === session.chatId &&
    conversation.remoteThreadId === session.threadId && conversation.senderId === session.senderId)
}

export function currentClawThreadId(input: {
  channel?: ClawImChannelV1
  conversation?: ClawImConversationV1
  remoteSession?: ClawConversationSession
}): string {
  const { channel, conversation, remoteSession } = input
  if (!channel || !remoteSession || !conversation || conversation.homeThreadId !== undefined) return ''
  return findClawConversation(channel, remoteSession) === conversation ? conversation.localThreadId.trim() : ''
}

export type ClawAccess = {
  channel: ClawImChannelV1
  session: ClawConversationSession
  conversation?: ClawImConversationV1
  current: string
  home: string
  threads: Map<string, string>
}

/** Only called for private transport events. A channel pointer or last recipient is never ownership. */
export function resolveClawAccess(
  settings: AppSettingsV1,
  source?: ClawImChannelV1,
  session?: ClawConversationSession
): ClawAccess | undefined {
  if (!settings.claw.enabled || !source?.id || !session?.chatId?.trim() || !session.senderId?.trim() ||
      !session.messageId?.trim() || typeof session.threadId !== 'string') return
  const matches = settings.claw.channels.filter((item) => item.id === source.id)
  const channel = matches[0]
  if (matches.length !== 1 || !channel.enabled || channel.provider !== source.provider) return
  if (channel.provider !== 'feishu' && session.senderId !== session.chatId) return
  if (channel.provider === 'weixin' && !settings.claw.im.secret.trim()) return
  if (channel.provider === 'telegram') {
    const credential = channel.platformCredential
    if (credential?.kind !== 'telegram' || !/^[1-9]\d*$/.test(session.chatId)) return
    if (credential.allowedChatIds.trim() && !parseAllowedChatIds(credential.allowedChatIds).has(Number(session.chatId))) return
  }
  const conversation = findClawConversation(channel, session)
  // A private chat cannot change owner. Do not attach a second identity to its workspace.
  if (channel.conversations.some((item) => item !== conversation && (
    (item.chatId === session.chatId && (item.remoteThreadId === session.threadId || item.senderId !== session.senderId)) ||
    item.id === conversation?.id
  ))) return
  const threads = new Map<string, string>()
  const home = conversation?.homeThreadId ?? currentClawThreadId({ channel, conversation, remoteSession: session })
  const current = conversation?.localThreadId ?? ''
  if (conversation) {
    const heldElsewhere = (id: string): boolean => settings.claw.channels.some((other) =>
      other.conversations.some((entry) => entry !== conversation &&
        (entry.localThreadId === id || entry.homeThreadId === id)))
    if (home && /^[a-zA-Z0-9_-]{1,128}$/.test(home) && !heldElsewhere(home)) threads.set(home, 'home')
    for (const grant of settings.claw.im.desktopThreadGrants ?? []) {
      if (clawGrantMatches(grant, channel, conversation) && grant.threadId !== home && !heldElsewhere(grant.threadId)) {
        threads.set(grant.threadId, grant.id)
      }
    }
  }
  return { channel, session, conversation, current, home, threads }
}

export function recheckClawAccess(settings: AppSettingsV1, original: ClawAccess, threadId = original.current): ClawAccess {
  const latest = resolveClawAccess(settings, original.channel, original.session)
  if (!latest || latest.conversation?.id !== original.conversation?.id || latest.current !== original.current ||
      (threadId && (!original.threads.has(threadId) || latest.threads.get(threadId) !== original.threads.get(threadId)))) {
    throw new Error('IM access changed. Check permissions on the desktop.')
  }
  return latest
}

export function resolveClawConversation(
  channel: ClawImChannelV1,
  input: {
    conversationId?: string
    remoteSession?: ClawConversationSession
  }
): ClawImConversationV1 | undefined {
  if (input.remoteSession) return findClawConversation(channel, input.remoteSession)
  const conversationId = input.conversationId?.trim()
  return conversationId
    ? channel.conversations.find((conversation) => conversation.id === conversationId)
    : undefined
}

export function clearClawThreadBinding(input: {
  channel: ClawImChannelV1
  conversation?: ClawImConversationV1
  remoteSession?: ClawConversationSession
  now: string
}): ClawImChannelV1 {
  const currentConversation = resolveClawConversation(input.channel, {
    conversationId: input.conversation?.id,
    remoteSession: input.remoteSession
  })
  return {
    ...input.channel,
    threadId: input.channel.threadId === currentConversation?.localThreadId ? '' : input.channel.threadId,
    conversations: currentConversation
      ? input.channel.conversations.map((conversation) =>
          conversation.id === currentConversation.id
            ? {
                ...conversation,
                latestMessageId: input.remoteSession?.messageId || conversation.latestMessageId,
                senderId: input.remoteSession?.senderId || conversation.senderId,
                senderName: input.remoteSession?.senderName || conversation.senderName,
                localThreadId: '',
                homeThreadId: undefined,
                updatedAt: input.now
              }
            : conversation
        )
      : input.channel.conversations,
    updatedAt: input.now
  }
}

export function bindClawConversationToThread(input: {
  channel: ClawImChannelV1
  conversation?: ClawImConversationV1
  remoteSession?: ClawConversationSession
  threadId: string
  homeThreadId?: string
  workspaceRoot: string
  providerId: string
  model: string
  now: string
  createId: () => string
}): ClawImChannelV1 {
  const currentConversation = resolveClawConversation(input.channel, {
    conversationId: input.conversation?.id,
    remoteSession: input.remoteSession
  })
  let conversations = input.channel.conversations
  if (input.remoteSession) {
    const nextConversation: ClawImConversationV1 = currentConversation
      ? {
          ...currentConversation,
          latestMessageId: input.remoteSession.messageId || currentConversation.latestMessageId,
          senderId: input.remoteSession.senderId || currentConversation.senderId,
          senderName: input.remoteSession.senderName || currentConversation.senderName,
          localThreadId: input.threadId,
          homeThreadId: input.homeThreadId,
          workspaceRoot: input.workspaceRoot || currentConversation.workspaceRoot,
          providerId: currentConversation.providerId?.trim() || input.providerId,
          model: currentConversation.model?.trim() || input.model,
          updatedAt: input.now
        }
      : {
          id: input.createId(),
          chatId: input.remoteSession.chatId,
          remoteThreadId: input.remoteSession.threadId,
          latestMessageId: input.remoteSession.messageId,
          senderId: input.remoteSession.senderId,
          senderName: input.remoteSession.senderName,
          localThreadId: input.threadId,
          workspaceRoot: input.workspaceRoot,
          providerId: input.providerId,
          model: input.model,
          createdAt: input.now,
          updatedAt: input.now
        }
    conversations = currentConversation
      ? conversations.map((entry) => entry.id === currentConversation.id ? nextConversation : entry)
      : [...conversations, nextConversation]
  } else if (currentConversation) {
    conversations = conversations.map((entry) =>
      entry.id === currentConversation.id
        ? { ...entry, localThreadId: input.threadId, updatedAt: input.now }
        : entry
    )
  }
  return {
    ...input.channel,
    threadId: input.threadId,
    conversations,
    updatedAt: input.now
  }
}

export function setClawConversationModelSelection(input: {
  channel: ClawImChannelV1
  conversation?: ClawImConversationV1
  remoteSession?: ClawConversationSession
  providerId: string
  model: string
  workspaceRoot: string
  now: string
  createId: () => string
}): ClawImChannelV1 {
  const currentConversation = resolveClawConversation(input.channel, {
    conversationId: input.conversation?.id,
    remoteSession: input.remoteSession
  })
  const nextConversation: ClawImConversationV1 | null = input.remoteSession
    ? currentConversation
      ? {
          ...currentConversation,
          latestMessageId: input.remoteSession.messageId || currentConversation.latestMessageId,
          senderId: input.remoteSession.senderId || currentConversation.senderId,
          senderName: input.remoteSession.senderName || currentConversation.senderName,
          providerId: input.providerId,
          model: input.model,
          updatedAt: input.now
        }
      : {
          id: input.createId(),
          chatId: input.remoteSession.chatId,
          remoteThreadId: input.remoteSession.threadId,
          latestMessageId: input.remoteSession.messageId,
          senderId: input.remoteSession.senderId,
          senderName: input.remoteSession.senderName,
          localThreadId: '',
          workspaceRoot: input.workspaceRoot,
          providerId: input.providerId,
          model: input.model,
          createdAt: input.now,
          updatedAt: input.now
        }
    : null
  return {
    ...input.channel,
    providerId: input.remoteSession ? input.channel.providerId : input.providerId,
    model: input.remoteSession ? input.channel.model : input.model,
    conversations: currentConversation && nextConversation
      ? input.channel.conversations.map((entry) =>
          entry.id === currentConversation.id ? nextConversation : entry
        )
      : nextConversation
        ? [...input.channel.conversations, nextConversation]
        : input.channel.conversations,
    updatedAt: input.now
  }
}
