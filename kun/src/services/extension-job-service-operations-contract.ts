import { ExtensionJobSubscription } from './extension-job-subscription.js'
import {
  type ExtensionJobCaller,
  type ExtensionJobCheckpoint,
  type ExtensionJobErrorData,
  type ExtensionJobFilter,
  type ExtensionJobPage,
  type ExtensionJobProgress,
  type ExtensionJobResult,
  type ExtensionJobSnapshot
} from './extension-job-types.js'
import type { ExtensionJobCreateInput, ExtensionJobCreateResult, ExtensionJobCancelResult, ExtensionJobCoreExecutor, ExtensionJobRecoverySummary, ExtensionJobLifecycleSummary } from './extension-job-service-core.js'

export interface ExtensionJobServiceOperations {
  registerCoreExecutor(executor: ExtensionJobCoreExecutor): () => void;
  initialize(): Promise<ExtensionJobRecoverySummary>;
  createJob(input: ExtensionJobCreateInput): Promise<ExtensionJobCreateResult>;
  createAndDispatch(input: ExtensionJobCreateInput): Promise<ExtensionJobCreateResult>;
  dispatch(jobId: string): Promise<ExtensionJobSnapshot>;
  getOwned(caller: ExtensionJobCaller, jobId: string): Promise<ExtensionJobSnapshot>;
  listOwned(
    caller: ExtensionJobCaller,
    options?: { filter?: ExtensionJobFilter; cursor?: string; limit?: number }
  ): Promise<ExtensionJobPage>;
  listAll(limit?: number): Promise<ExtensionJobSnapshot[]>;
  cancelAdmin(jobId: string, reason?: string): Promise<ExtensionJobCancelResult>;
  cancel(
    caller: ExtensionJobCaller,
    jobId: string,
    reason?: string
  ): Promise<ExtensionJobCancelResult>;
  subscribe(
    caller: ExtensionJobCaller,
    jobId: string,
    cursor?: string
  ): Promise<ExtensionJobSubscription>;
  unsubscribe(caller: ExtensionJobCaller, subscriptionId: string): boolean;
  reportProgress(
    jobId: string,
    attempt: number,
    input: Omit<ExtensionJobProgress, 'updatedAt'>
  ): Promise<void>;
  saveCheckpoint(
    jobId: string,
    attempt: number,
    checkpoint: ExtensionJobCheckpoint
  ): Promise<void>;
  complete(
    jobId: string,
    attempt: number,
    result?: ExtensionJobResult
  ): Promise<ExtensionJobSnapshot>;
  fail(jobId: string, attempt: number, error: unknown): Promise<ExtensionJobSnapshot>;
  interrupt(
    jobId: string,
    error: ExtensionJobErrorData
  ): Promise<ExtensionJobSnapshot>;
  waitForIdle(jobId: string): Promise<void>;
  handleExtensionDisabled(extensionId: string): Promise<ExtensionJobLifecycleSummary>;
  handleExtensionRollback(extensionId: string): Promise<ExtensionJobLifecycleSummary>;
  handleExtensionUninstalled(extensionId: string): Promise<ExtensionJobLifecycleSummary>;
  handleWorkspaceRevoked(
    extensionId: string,
    workspaceId: string
  ): Promise<ExtensionJobLifecycleSummary>;
  handleExtensionHostCrash(
    extensionId: string,
    workspaceIds?: readonly string[]
  ): Promise<ExtensionJobLifecycleSummary>;
  handleRuntimeShutdown(): Promise<ExtensionJobLifecycleSummary>;
  clearExtensionFence(extensionId: string): void;
  clearWorkspaceFence(extensionId: string, workspaceId: string): void;
}
