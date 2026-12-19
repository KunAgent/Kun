import type { KundiveStepRequest } from '../../../kun/src/contracts/kundive-step'
import type { KundiveState, KundiveTask } from '../../shared/kundive'
import type { KundiveNative, NativeEvent } from './protocol'

export type KundivePorts = {
  native: KundiveNative
  /** Check the same local panel, enabled flag, model + account, catalog revision,
   * image capability, window selection and execution policy before each sensitive step. */
  validate(task: KundiveTask, signal: AbortSignal): Promise<void>
  inspectImage?(jpeg: string, signal: AbortSignal): Promise<void>
  plan(request: KundiveStepRequest, signal: AbortSignal): Promise<string>
  publish(state: KundiveState): void
}
export interface KundiveSessionApi {
  readonly state: KundiveState
  start(task: KundiveTask, options?: { drive: true }): Promise<void>
  pauseDrive(): void
  steer(instruction: string): Promise<void>
  approve(approvalId: string): Promise<void>
  resume(): Promise<void>
  stop(code?: string): void
  onNativeEvent(event: NativeEvent): void
}
