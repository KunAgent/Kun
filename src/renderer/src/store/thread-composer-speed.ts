import { readBrowserStorageItem, removeBrowserStorageItem, writeBrowserStorageItem } from '../lib/browser-storage'
import type { ChatState } from './chat-store-types'

type SpeedTier = ChatState['composerSpeedTier']

// The old global Fast preference has no owner. Never apply it to a conversation.
const THREAD_SPEED_PREFIX = 'kun.threadComposerSpeed.v1:'

export function composerSpeedState(composerSpeedTier: SpeedTier = 'standard') {
  return { composerSpeedTier, composerFastMode: composerSpeedTier === 'priority' }
}

export function readThreadComposerSpeed(threadId: string | null | undefined) {
  const id = threadId?.trim()
  const tier = id && readBrowserStorageItem(THREAD_SPEED_PREFIX + id)
  return composerSpeedState(tier === 'priority' || tier === 'ultrafast' ? tier : 'standard')
}

export function forgetThreadComposerSpeed(threadId: string): void {
  if (threadId.trim()) removeBrowserStorageItem(THREAD_SPEED_PREFIX + threadId.trim())
}

/** A draft is local to the current composer until it gets a thread id. */
export function rememberThreadComposerSpeed(threadId: string | null, tier: SpeedTier) {
  const id = threadId?.trim()
  if (id) {
    if (tier === 'standard') forgetThreadComposerSpeed(id)
    else writeBrowserStorageItem(THREAD_SPEED_PREFIX + id, tier)
  }
  return composerSpeedState(tier)
}

/** Only a blank composer can contribute a speed choice to a new or reused session. */
export function bindDraftComposerSpeed(threadId: string, state: Pick<ChatState, 'activeThreadId' | 'composerSpeedTier'>) {
  const tier = state.activeThreadId ? 'standard' : state.composerSpeedTier ?? 'standard'
  return rememberThreadComposerSpeed(threadId, tier)
}
