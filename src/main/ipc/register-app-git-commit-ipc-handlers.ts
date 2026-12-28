import { ipcMain, shell, type IpcMainInvokeEvent } from 'electron'
import {
  writingVersionSchema,
  gitCommitMessagePayloadSchema,
  gitCommitPayloadSchema,
  gitDiscardPayloadSchema,
  gitFileDiffPayloadSchema,
  gitPathsPayloadSchema,
  gitPushPayloadSchema,
  gitWorkspacePayloadSchema
} from './app-ipc-schemas'
import { getGitBranchComparison, getGitFileDiff } from '../services/git-branch-comparison'
import {
  commitGitChanges,
  discardGitPaths,
  pushGitBranch,
  stageGitPaths,
  unstageGitPaths
} from '../services/git-commit-operations'
import { generateGitCommitMessage } from '../services/git-commit-message-service'
import { writingVersion } from '../services/writing-version'
import { getGitWorkingState } from '../services/git-working-state'
import type { RegisterAppIpcHandlersOptions } from './app-ipc-handler-options'
import { assertTrustedWorkbenchSender, parseIpcPayload } from './app-ipc-handler-utils'

/** Changes panel commit flow: working state, stage / unstage / discard, commit, push, message generation. */
export function registerAppGitCommitIpcHandlers(options: RegisterAppIpcHandlersOptions): void {
  const { getMainWindow } = options
  const withRegistryCredentials = options.withRegistryCredentials ?? (async (settings) => settings)
  const handleTrusted = <TArgs extends unknown[], TResult>(
    channel: string,
    listener: (event: IpcMainInvokeEvent, ...args: TArgs) => Promise<TResult> | TResult
  ): void => {
    ipcMain.handle(channel, async (event, ...args) => {
      assertTrustedWorkbenchSender(event, getMainWindow)
      return listener(event, ...(args as TArgs))
    })
  }

  handleTrusted('git:writing-version', async (_, payload: unknown) =>
    writingVersion(parseIpcPayload('git:writing-version', writingVersionSchema, payload))
  )
  handleTrusted('git:working-state', async (_, payload: unknown) =>
    getGitWorkingState(parseIpcPayload('git:working-state', gitWorkspacePayloadSchema, payload))
  )
  handleTrusted('git:branch-comparison', async (_, payload: unknown) =>
    getGitBranchComparison(parseIpcPayload('git:branch-comparison', gitWorkspacePayloadSchema, payload))
  )
  handleTrusted('git:file-diff', async (_, payload: unknown) =>
    getGitFileDiff(parseIpcPayload('git:file-diff', gitFileDiffPayloadSchema, payload))
  )
  handleTrusted('git:stage', async (_, payload: unknown) =>
    stageGitPaths(parseIpcPayload('git:stage', gitPathsPayloadSchema, payload))
  )
  handleTrusted('git:unstage', async (_, payload: unknown) =>
    unstageGitPaths(parseIpcPayload('git:unstage', gitPathsPayloadSchema, payload))
  )
  handleTrusted('git:discard', async (_, payload: unknown) => {
    const request = parseIpcPayload('git:discard', gitDiscardPayloadSchema, payload)
    return discardGitPaths(request, (path) => shell.trashItem(path))
  })
  handleTrusted('git:commit', async (_, payload: unknown) =>
    commitGitChanges(parseIpcPayload('git:commit', gitCommitPayloadSchema, payload))
  )
  handleTrusted('git:push', async (_, payload: unknown) =>
    pushGitBranch(parseIpcPayload('git:push', gitPushPayloadSchema, payload))
  )
  handleTrusted('git:commit-message', async (_, payload: unknown) => {
    const request = parseIpcPayload('git:commit-message', gitCommitMessagePayloadSchema, payload)
    return generateGitCommitMessage(await withRegistryCredentials(await options.store.load()), request)
  })
}
