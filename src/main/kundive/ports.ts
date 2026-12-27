import type { KundiveStepRequest } from '../../../kun/src/contracts/kundive-step'
import type { KundiveState, KundiveTask } from '../../shared/kundive'
import type { KundiveNative, NativeEvent } from './protocol'

export type KundivePorts = {
  native: KundiveNative
  /** Quiesce Live frame pulls before checking and arming a write. */
  reserveInput?(): Promise<() => void> | undefined
  /** Check the same local panel, enabled flag, model + account, catalog revision,
   * image capability, window selection and execution policy before each sensitive step. */
  validate(task: KundiveTask, signal: AbortSignal): Promise<void>
  inspectImage?(jpeg: string, signal: AbortSignal): Promise<void>
  rememberImage?(jpeg: string, at: number): void
  plan(request: KundiveStepRequest, signal: AbortSignal): Promise<string>
  publish(state: KundiveState): void
}
/** Internal only: never accepted from renderer IPC or planner JSON. */
export type AsrTurn = { previous?: { instruction: string; reply: string } }
export type DriveTurn = {
  directBrowser?: true; answer?: true; previewOnly?: true; asr?: AsrTurn
  verified?: string[]
  liveMention?: string
}
export interface KundiveSessionApi {
  readonly state: KundiveState
  start(task: KundiveTask, options?: { drive: true } & DriveTurn): Promise<void>
  holdSubmittedWrite(): Promise<void> | undefined
  pauseDrive(): void
  steer(instruction: string, turn?: DriveTurn): Promise<void>
  approve(approvalId: string): Promise<void>
  resume(): Promise<void>
  stop(code?: string): void
  onNativeEvent(event: NativeEvent): void
}
